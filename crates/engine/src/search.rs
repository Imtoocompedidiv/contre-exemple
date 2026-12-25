use crate::queue::Queue;
use crate::table::Table;
use crate::{fingerprint, Model};

/// Where an exploration must give up.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub states: usize,
    /// Memory for the table, the queue and the path log together.
    pub bytes: usize,
    /// Expand states only below this distance from the initial state.
    pub depth: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    States,
    Memory,
    Depth,
}

/// A scenario from the initial state: the rank of each step among the steps
/// enabled at that point.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Scenario {
    pub ranks: Vec<u16>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Every reachable state was visited and nothing broke.
    Holds,
    /// The property with this index broke. No shorter scenario breaks one.
    Broken { property: usize, scenario: Scenario },
    /// The search stopped early. Nothing breaks within `depth` steps.
    Unfinished { reason: Stop, depth: u32 },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Progress {
    /// Distinct states found.
    pub states: usize,
    /// States whose successors were generated.
    pub expanded: usize,
    /// Successors generated, duplicates included.
    pub transitions: u64,
    /// Distance from the initial state of the states being expanded.
    pub depth: u32,
    pub bytes: usize,
}

/// A breadth-first search that can be run in slices.
///
/// The path back to the initial state costs four bytes per state. States get
/// increasing numbers as they are found and are expanded in that same order, so
/// the parents of states 1, 2, 3… form a non-decreasing sequence. Storing how
/// many new states each expansion produced is enough to recover every parent.
pub struct Explorer<M: Model> {
    model: M,
    limits: Limits,
    table: Table,
    queue: Queue,
    /// Number of new states found by expanding each state.
    children: Vec<u16>,
    /// Rank of the step that first reached each state.
    ranks: Vec<u16>,
    transitions: u64,
    depth: u32,
    /// Number of the first state of the next level.
    level_end: usize,
    level_sizes: Vec<usize>,
    outcome: Option<Outcome>,
    words: Vec<u64>,
}

impl<M: Model> Explorer<M> {
    pub fn new(model: M, limits: Limits) -> Self {
        let mut explorer = Explorer {
            table: Table::new(),
            queue: Queue::new(),
            children: Vec::new(),
            ranks: vec![0],
            transitions: 0,
            depth: 0,
            level_end: 1,
            level_sizes: vec![1],
            outcome: None,
            words: Vec::new(),
            model,
            limits,
        };
        let initial = explorer.model.initial();
        explorer.model.identity(&initial, &mut explorer.words);
        explorer.table.insert(fingerprint(&explorer.words));
        explorer.words.clear();
        explorer.model.encode(&initial, &mut explorer.words);
        explorer.queue.push(&explorer.words);
        explorer
    }

    pub fn model(&self) -> &M {
        &self.model
    }

    pub fn outcome(&self) -> Option<&Outcome> {
        self.outcome.as_ref()
    }

    /// Distinct states at each distance from the initial state. The last level
    /// is partial while the search is running.
    pub fn level_sizes(&self) -> &[usize] {
        // Reaching the end of the last level opened an empty one.
        self.level_sizes.strip_suffix(&[0]).unwrap_or(&self.level_sizes)
    }

    pub fn progress(&self) -> Progress {
        Progress {
            states: self.table.len(),
            expanded: self.children.len(),
            transitions: self.transitions,
            depth: self.depth,
            bytes: self.bytes(),
        }
    }

    fn bytes(&self) -> usize {
        self.table.bytes() + self.queue.bytes() + (self.children.capacity() + self.ranks.capacity()) * 2
    }

    /// Runs to the end.
    pub fn finish(&mut self) -> &Outcome {
        while self.advance(1 << 20).is_none() {}
        self.outcome.as_ref().unwrap()
    }

    /// Expands at most `count` states and returns the outcome once it is known.
    pub fn advance(&mut self, count: usize) -> Option<&Outcome> {
        for _ in 0..count {
            if self.outcome.is_some() {
                break;
            }
            self.expand_next();
        }
        self.outcome.as_ref()
    }

    fn expand_next(&mut self) {
        let number = self.children.len();
        if number == self.ranks.len() {
            self.outcome = Some(Outcome::Holds);
            return;
        }
        if number == self.level_end {
            self.depth += 1;
            self.level_end = self.ranks.len();
            self.level_sizes.push(0);
        }
        if self.limits.depth.is_some_and(|depth| self.depth >= depth) {
            self.stop(Stop::Depth);
            return;
        }
        if let Some(reason) = self.make_room() {
            self.stop(reason);
            return;
        }

        let Explorer { model, table, queue, ranks, words, .. } = self;
        let state = queue.pop(|front| model.decode(front)).expect("a state is waiting");
        let first_child = ranks.len();
        let mut rank = 0u16;
        let mut broken = None;
        model.successors(&state, |_, next| {
            if broken.is_some() {
                return;
            }
            if let Some(property) = model.broken(&state, next) {
                broken = Some((property, rank));
                return;
            }
            words.clear();
            model.identity(next, words);
            if table.insert(fingerprint(words)) {
                words.clear();
                model.encode(next, words);
                queue.push(words);
                ranks.push(rank);
            }
            rank += 1;
        });
        self.transitions += u64::from(rank);
        let found = self.ranks.len() - first_child;
        self.children.push(found as u16);
        if found > 0 {
            let level = self.depth as usize + 1;
            if self.level_sizes.len() == level {
                self.level_sizes.push(0);
            }
            self.level_sizes[level] += found;
        }
        if let Some((property, last)) = broken {
            let mut ranks = self.path_to(number);
            ranks.push(last);
            let scenario = Scenario { ranks };
            self.outcome = Some(Outcome::Broken { property, scenario });
        }
    }

    fn stop(&mut self, reason: Stop) {
        self.outcome = Some(Outcome::Unfinished { reason, depth: self.depth });
    }

    /// Makes sure one expansion fits, growing the table when allowed.
    fn make_room(&mut self) -> Option<Stop> {
        const MARGIN: usize = 1 << 10;
        if self.table.len() >= self.limits.states {
            return Some(Stop::States);
        }
        if self.table.is_nearly_full(MARGIN) {
            // The old slots stay alive while the new ones are filled.
            let peak = self.bytes() + self.table.bytes() * 2;
            if peak > self.limits.bytes || !self.table.grow() {
                return Some(Stop::Memory);
            }
        }
        if self.bytes() > self.limits.bytes {
            return Some(Stop::Memory);
        }
        None
    }

    /// Ranks of the steps leading to a state, found in one backward pass.
    fn path_to(&self, mut number: usize) -> Vec<u16> {
        let mut path = Vec::with_capacity(self.depth as usize + 1);
        let mut first = self.ranks.len();
        let mut parent = self.children.len();
        while number > 0 {
            while first > number {
                parent -= 1;
                first -= self.children[parent] as usize;
            }
            path.push(self.ranks[number]);
            number = parent;
        }
        path.reverse();
        path
    }

    /// Replays a scenario and hands over each step with the state it leads to.
    pub fn replay(&self, scenario: &Scenario, mut visit: impl FnMut(M::Step, &M::State)) {
        let mut state = self.model.initial();
        for &wanted in &scenario.ranks {
            let mut rank = 0;
            let mut taken = None;
            self.model.successors(&state, |step, next| {
                if rank == wanted {
                    // The encoding stands in for a copy, which states need not
                    // support.
                    let mut words = Vec::new();
                    self.model.encode(next, &mut words);
                    taken = Some((step, self.model.decode(&words).0));
                }
                rank += 1;
            });
            let (step, next) = taken.expect("the rank was recorded by the same enumeration");
            visit(step, &next);
            state = next;
        }
    }
}
