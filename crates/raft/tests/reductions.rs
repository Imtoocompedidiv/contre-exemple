//! The two reductions must not change any verdict. These tests compare them
//! with the plain search, state by state where that is possible.

use std::collections::{HashMap, HashSet, VecDeque};

use engine::{Explorer, Limits, Model, Outcome};
use raft::{presets, Bounds, Config, Properties, Raft, Reductions, Rule, Rules};

const LIMITS: Limits = Limits { states: 5_000_000, bytes: 1 << 30, depth: None };

const PLAIN: Reductions = Reductions::NONE;
const SWEEP: Reductions = Reductions { sweep: true, symmetry: false };
const SYMMETRY: Reductions = Reductions { sweep: false, symmetry: true };

fn small(
    servers: u8,
    terms: u8,
    commands: u8,
    changes: u8,
    appends: u8,
    restarts: u8,
    duplicates: u8,
) -> Bounds {
    Bounds { servers, terms, commands, changes, appends, restarts, duplicates }
}

fn search(
    bounds: Bounds,
    struck: Rules,
    goals: Properties,
    reductions: Reductions,
) -> (Option<usize>, usize) {
    let config = Config { bounds, struck, goals, reductions };
    let mut explorer = Explorer::new(Raft::new(config).unwrap(), LIMITS);
    let length = match explorer.finish() {
        Outcome::Holds => None,
        Outcome::Broken { scenario, .. } => Some(scenario.ranks.len()),
        other => panic!("{other:?}"),
    };
    (length, explorer.progress().states)
}

#[test]
fn verdicts_and_lengths_do_not_depend_on_the_reductions() {
    let cases = [
        (None, small(3, 2, 1, 0, 1, 0, 1)),
        (Some(Rule::OneVote), small(3, 1, 2, 0, 2, 0, 0)),
        (Some(Rule::UpToDate), small(3, 2, 1, 0, 1, 0, 1)),
        (Some(Rule::ElectionMajority), small(3, 2, 1, 0, 1, 0, 0)),
        (Some(Rule::StepDown), small(3, 3, 1, 0, 1, 0, 0)),
        (Some(Rule::CandidateYields), small(3, 2, 1, 0, 1, 0, 0)),
        (Some(Rule::PersistVote), small(3, 2, 1, 0, 1, 1, 0)),
        (Some(Rule::PersistLog), small(3, 2, 1, 0, 1, 1, 0)),
        (Some(Rule::RefuseStale), small(3, 2, 2, 0, 1, 0, 0)),
        (Some(Rule::CheckPrevious), small(3, 2, 1, 0, 1, 0, 1)),
        (Some(Rule::KeepMatching), small(3, 2, 1, 0, 2, 0, 0)),
        (Some(Rule::CommitMajority), small(3, 2, 1, 0, 1, 1, 0)),
        (Some(Rule::CommitOwnTerm), small(3, 2, 1, 0, 1, 0, 0)),
        (Some(Rule::CommitVerified), small(3, 2, 2, 0, 2, 0, 0)),
        (Some(Rule::OneChange), small(3, 2, 1, 2, 1, 0, 0)),
        (Some(Rule::ChangeOwnTerm), small(3, 2, 0, 2, 1, 0, 0)),
    ];
    for (rule, bounds) in cases {
        let struck = rule.map_or(Rules::default(), |rule| Rules::default().with(rule));
        for goals in [Properties::DATA, Properties::ALL] {
            let (expected, _) = search(bounds, struck, goals, PLAIN);
            for reductions in [SWEEP, SYMMETRY, Reductions::FULL] {
                let (length, _) = search(bounds, struck, goals, reductions);
                assert_eq!(length, expected, "{rule:?} {goals:?} {reductions:?}");
            }
        }
    }
}

/// The longest scenarios are out of reach of the plain search. Here symmetry
/// alone is put to the test.
#[test]
fn symmetry_finds_the_longest_scenarios_at_the_same_length() {
    for rule in [Rule::CommitOwnTerm, Rule::ChangeOwnTerm] {
        let struck = Rules::default().with(rule);
        let bounds = presets::bounds_for(rule);
        let (length, _) = search(bounds, struck, Properties::DATA, SWEEP);
        assert_eq!(length, Some(19), "{rule:?}");
        assert_eq!(search(bounds, struck, Properties::DATA, Reductions::FULL).0, length);
    }
}

/// Every reachable state, in plain encoding.
fn reachable(model: &Raft) -> Vec<raft::state::State> {
    let mut seen = HashSet::new();
    let mut waiting = VecDeque::from([model.initial()]);
    let mut all = Vec::new();
    let mut words = Vec::new();
    model.encode(&model.initial(), &mut words);
    seen.insert(words);
    while let Some(state) = waiting.pop_front() {
        model.successors(&state, |_, next| {
            let mut words = Vec::new();
            model.encode(next, &mut words);
            if seen.insert(words) {
                waiting.push_back(next.clone());
            }
        });
        all.push(state);
    }
    all
}

#[test]
fn decoding_gives_back_every_reachable_state() {
    let bounds = small(3, 2, 1, 1, 1, 0, 0);
    let struck = Rules::default().with(Rule::ChangeOwnTerm);
    let config = Config { bounds, struck, goals: Properties::NONE, reductions: SWEEP };
    let model = Raft::new(config).unwrap();
    for state in reachable(&model) {
        let (mut words, mut again) = (Vec::new(), Vec::new());
        model.encode(&state, &mut words);
        let (decoded, used) = model.decode(&words);
        model.encode(&decoded, &mut again);
        assert_eq!(used, words.len());
        assert_eq!(words, again);
        assert_eq!(state.servers, decoded.servers);
        assert_eq!(state.network.messages(), decoded.network.messages());
    }
}

/// The identity of a state must be shared by its renamed copies and by them
/// alone. A search that keeps one state per identity then visits as many
/// states as there are identities among all the reachable states.
#[test]
fn symmetry_keeps_exactly_one_state_per_orbit() {
    let cases = [
        (small(3, 2, 1, 0, 1, 0, 0), Rules::default()),
        (small(3, 2, 0, 2, 1, 0, 0), Rules::default().with(Rule::ChangeOwnTerm).with(Rule::OneChange)),
    ];
    for (bounds, struck) in cases {
        let plain = Raft::new(Config { bounds, struck, goals: Properties::NONE, reductions: SWEEP }).unwrap();
        let reduced =
            Raft::new(Config { bounds, struck, goals: Properties::NONE, reductions: Reductions::FULL })
                .unwrap();
        let mut orbits: HashMap<Vec<u64>, usize> = HashMap::new();
        for state in reachable(&plain) {
            let mut identity = Vec::new();
            reduced.identity(&state, &mut identity);
            *orbits.entry(identity).or_default() += 1;
        }
        // An orbit of three servers holds a divisor of six states.
        assert!(orbits.values().all(|size| 6 % size == 0));
        let (_, states) = search(bounds, struck, Properties::NONE, Reductions::FULL);
        assert_eq!(states, orbits.len());
    }
}
