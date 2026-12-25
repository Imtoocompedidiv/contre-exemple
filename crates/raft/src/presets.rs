//! Bounds chosen for each rule: tight enough for an answer within seconds in a
//! browser, wide enough that widening them further yields no shorter scenario.
//! The `widen` command of the command line checks the second half of that
//! claim.

use crate::config::Bounds;
use crate::rules::{Rule, Rules};

const fn bounds(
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

/// Used when every rule applies.
pub const INTACT: Bounds = bounds(3, 3, 2, 0, 2, 1, 1);

pub fn bounds_for(rule: Rule) -> Bounds {
    match rule {
        Rule::OneVote => bounds(3, 1, 2, 0, 2, 0, 0),
        Rule::UpToDate => bounds(3, 2, 1, 0, 1, 0, 0),
        Rule::ElectionMajority => bounds(3, 2, 1, 0, 1, 0, 0),
        Rule::StepDown => bounds(3, 3, 1, 0, 1, 0, 0),
        Rule::CandidateYields => bounds(3, 3, 2, 0, 2, 1, 0),
        Rule::PersistVote => bounds(3, 2, 1, 0, 1, 1, 0),
        Rule::PersistLog => bounds(3, 2, 1, 0, 1, 1, 0),
        Rule::RefuseStale => bounds(3, 3, 2, 0, 2, 0, 0),
        Rule::CheckPrevious => bounds(3, 2, 2, 0, 1, 0, 0),
        Rule::KeepMatching => bounds(3, 2, 2, 0, 2, 0, 0),
        Rule::CommitMajority => bounds(3, 2, 1, 0, 1, 0, 0),
        Rule::CommitOwnTerm => bounds(3, 4, 2, 0, 1, 0, 0),
        Rule::CommitVerified => bounds(3, 2, 2, 0, 2, 0, 0),
        Rule::OneChange => bounds(3, 2, 1, 2, 1, 0, 0),
        Rule::ChangeOwnTerm => bounds(4, 3, 0, 2, 1, 0, 0),
    }
}

/// Bounds for any set of struck rules: the widest of each rule's.
pub fn bounds_for_all(struck: Rules) -> Bounds {
    struck.iter().map(bounds_for).reduce(widest).unwrap_or(INTACT)
}

fn widest(a: Bounds, b: Bounds) -> Bounds {
    bounds(
        a.servers.max(b.servers),
        a.terms.max(b.terms),
        a.commands.max(b.commands),
        a.changes.max(b.changes),
        a.appends.max(b.appends),
        a.restarts.max(b.restarts),
        a.duplicates.max(b.duplicates),
    )
}
