//! What each rule protects, as lengths of shortest scenarios.

use engine::{Explorer, Limits, Outcome};
use raft::{presets, tidy, Config, Properties, Property, Raft, Reductions, Rule, Rules};

const LIMITS: Limits = Limits { states: 5_000_000, bytes: 1 << 30, depth: None };

fn explore(struck: Rules, goals: Properties) -> Explorer<Raft> {
    let bounds = presets::bounds_for_all(struck);
    let config = Config { bounds, struck, goals, reductions: Reductions::FULL };
    let mut explorer = Explorer::new(Raft::new(config).unwrap(), LIMITS);
    explorer.finish();
    explorer
}

/// The property that breaks and after how many steps, or nothing.
fn verdict(struck: Rules, goals: Properties) -> Option<(Property, usize)> {
    match explore(struck, goals).outcome() {
        Some(Outcome::Holds) => None,
        Some(Outcome::Broken { property, scenario }) => {
            Some((Property::ALL[*property], scenario.ranks.len()))
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn raft_with_all_its_rules_keeps_the_five_guarantees() {
    assert_eq!(verdict(Rules::default(), Properties::ALL), None);
}

#[test]
fn each_rule_struck_out_loses_data_in_a_known_number_of_steps() {
    use Property::{LeaderCompleteness, StateMachineSafety};
    let expected = [
        (Rule::OneVote, Some((StateMachineSafety, 14))),
        (Rule::UpToDate, Some((LeaderCompleteness, 10))),
        (Rule::ElectionMajority, Some((LeaderCompleteness, 7))),
        (Rule::StepDown, Some((LeaderCompleteness, 12))),
        (Rule::CandidateYields, None),
        (Rule::PersistVote, Some((LeaderCompleteness, 11))),
        (Rule::PersistLog, Some((LeaderCompleteness, 11))),
        (Rule::RefuseStale, Some((LeaderCompleteness, 16))),
        (Rule::CheckPrevious, Some((LeaderCompleteness, 10))),
        (Rule::KeepMatching, Some((LeaderCompleteness, 12))),
        (Rule::CommitMajority, Some((LeaderCompleteness, 7))),
        (Rule::CommitOwnTerm, Some((LeaderCompleteness, 19))),
        (Rule::CommitVerified, Some((StateMachineSafety, 13))),
        (Rule::OneChange, Some((LeaderCompleteness, 12))),
        (Rule::ChangeOwnTerm, Some((LeaderCompleteness, 19))),
    ];
    assert_eq!(expected.map(|(rule, _)| rule), Rule::ALL);
    for (rule, outcome) in expected {
        assert_eq!(verdict(Rules::default().with(rule), Properties::DATA), outcome, "{}", rule.name());
    }
}

#[test]
fn tidying_keeps_the_scenario_valid_and_names_servers_as_they_enter() {
    for rule in Rule::ALL {
        let explorer = explore(Rules::default().with(rule), Properties::DATA);
        let Some(Outcome::Broken { scenario, .. }) = explorer.outcome() else {
            continue;
        };
        let mut found = Vec::new();
        explorer.replay(scenario, |step, state| found.push((step, state.clone())));
        let before = found.clone();
        let tidied = tidy(explorer.model(), found);
        assert_eq!(tidied.len(), before.len());
        assert!(
            matches!(tidied[0].0, raft::Step::Timeout { server: 0 }),
            "{}: the scenario was left as found",
            rule.name()
        );
    }
}
