//! The engine on a model that has nothing to do with Raft: measure four
//! gallons with a three-gallon jug and a five-gallon jug. This is the first
//! example of Lamport's TLA+ course, and its numbers are known: sixteen
//! reachable states, six steps to a solution.

use engine::{Explorer, Limits, Model, Outcome, Stop};

const UNLIMITED: Limits = Limits { states: usize::MAX, bytes: usize::MAX, depth: None };

struct DieHard {
    /// Amount in the big jug that counts as a broken property.
    forbidden: Option<u64>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Pour {
    FillSmall,
    FillBig,
    EmptySmall,
    EmptyBig,
    SmallToBig,
    BigToSmall,
}

impl Model for DieHard {
    type State = (u64, u64);
    type Step = Pour;

    fn initial(&self) -> (u64, u64) {
        (0, 0)
    }

    fn successors<F: FnMut(Pour, &(u64, u64))>(&self, &(small, big): &(u64, u64), mut visit: F) {
        let into_big = small.min(5 - big);
        let into_small = big.min(3 - small);
        visit(Pour::FillSmall, &(3, big));
        visit(Pour::FillBig, &(small, 5));
        visit(Pour::EmptySmall, &(0, big));
        visit(Pour::EmptyBig, &(small, 0));
        visit(Pour::SmallToBig, &(small - into_big, big + into_big));
        visit(Pour::BigToSmall, &(small + into_small, big - into_small));
    }

    fn broken(&self, _: &(u64, u64), after: &(u64, u64)) -> Option<usize> {
        (Some(after.1) == self.forbidden).then_some(0)
    }

    fn encode(&self, state: &(u64, u64), out: &mut Vec<u64>) {
        out.push(state.0 << 32 | state.1);
    }

    fn decode(&self, words: &[u64]) -> ((u64, u64), usize) {
        ((words[0] >> 32, words[0] & 0xffff_ffff), 1)
    }
}

#[test]
fn sixteen_states_are_reachable() {
    let mut explorer = Explorer::new(DieHard { forbidden: None }, UNLIMITED);
    assert_eq!(explorer.finish(), &Outcome::Holds);
    let progress = explorer.progress();
    assert_eq!(progress.states, 16);
    assert_eq!(progress.expanded, 16);
    assert_eq!(progress.transitions, 96);
    assert_eq!(explorer.level_sizes().iter().sum::<usize>(), 16);
    assert_eq!(explorer.level_sizes().len(), explorer.progress().depth as usize + 1);
}

#[test]
fn four_gallons_take_six_steps() {
    let mut explorer = Explorer::new(DieHard { forbidden: Some(4) }, UNLIMITED);
    let Outcome::Broken { property: 0, scenario } = explorer.finish().clone() else {
        panic!("the puzzle has a solution");
    };
    let mut taken = Vec::new();
    explorer.replay(&scenario, |step, &state| taken.push((step, state)));
    let expected = [
        (Pour::FillBig, (0, 5)),
        (Pour::BigToSmall, (3, 2)),
        (Pour::EmptySmall, (0, 2)),
        (Pour::BigToSmall, (2, 0)),
        (Pour::FillBig, (2, 5)),
        (Pour::BigToSmall, (3, 4)),
    ];
    assert_eq!(taken, expected);
}

#[test]
fn a_depth_limit_gives_a_partial_verdict() {
    let limits = Limits { depth: Some(5), ..UNLIMITED };
    let mut explorer = Explorer::new(DieHard { forbidden: Some(4) }, limits);
    assert_eq!(explorer.finish(), &Outcome::Unfinished { reason: Stop::Depth, depth: 5 });
}

#[test]
fn a_state_limit_gives_a_partial_verdict() {
    let limits = Limits { states: 10, ..UNLIMITED };
    let mut explorer = Explorer::new(DieHard { forbidden: Some(4) }, limits);
    let Outcome::Unfinished { reason: Stop::States, depth } = *explorer.finish() else {
        panic!("ten states are not enough");
    };
    assert!(depth < 6, "a scenario of six steps exists, {depth} steps cannot all be clear");
}

#[test]
fn slices_and_a_single_run_agree() {
    let mut whole = Explorer::new(DieHard { forbidden: Some(4) }, UNLIMITED);
    whole.finish();
    let mut sliced = Explorer::new(DieHard { forbidden: Some(4) }, UNLIMITED);
    while sliced.advance(1).is_none() {}
    assert_eq!(whole.outcome(), sliced.outcome());
    assert_eq!(whole.progress(), sliced.progress());
}
