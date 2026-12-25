//! The five guarantees of figure 3 of the Raft paper, stated on a step.

use crate::rules::{Properties, Property};
use crate::state::{Role, Server, State};

/// The most serious of the watched properties that this step breaks.
pub fn broken(watched: Properties, servers: usize, before: &State, after: &State) -> Option<Property> {
    Property::ALL
        .into_iter()
        .rev()
        .find(|&property| watched.contains(property) && !holds(property, servers, before, after))
}

pub fn holds(property: Property, servers: usize, before: &State, after: &State) -> bool {
    let steps = || before.servers[..servers].iter().zip(&after.servers[..servers]);
    match property {
        Property::ElectionSafety => {
            let mut terms = 0;
            after.servers[..servers].iter().all(|server| {
                let shared = terms & server.reigns;
                terms |= server.reigns;
                shared == 0
            })
        }
        Property::LeaderAppendOnly => steps().all(|(old, new)| {
            let same_reign = old.role == Role::Leader && new.role == Role::Leader && old.term == new.term;
            !same_reign || new.log.starts_with(old.log)
        }),
        Property::LogMatching => {
            let servers = &after.servers[..servers];
            servers.iter().enumerate().all(|(k, one)| servers[..k].iter().all(|other| logs_match(one, other)))
        }
        Property::LeaderCompleteness => after.servers[..servers]
            .iter()
            .all(|server| server.role != Role::Leader || has_committed_entries(server, after)),
        // A server applies the entries its commit index moves past. Each must
        // be the first entry ever applied at that index.
        Property::StateMachineSafety => steps().all(|(old, new)| {
            (old.commit + 1..=new.commit)
                .all(|index| after.chosen[index as usize - 1].entry == new.log.at(index))
        }),
    }
}

/// Entries with the same index and term are preceded by the same entries.
fn logs_match(one: &Server, other: &Server) -> bool {
    let common = one.log.len().min(other.log.len());
    let Some(last) = (1..=common).rev().find(|&index| one.log.at(index).term() == other.log.at(index).term())
    else {
        return true;
    };
    (1..=last).all(|index| one.log.at(index) == other.log.at(index))
}

/// Everything committed in earlier terms is in this leader's log.
fn has_committed_entries(leader: &Server, state: &State) -> bool {
    (1..).zip(&state.chosen).all(|(index, chosen)| {
        !chosen.entry.is_some()
            || chosen.term >= leader.term
            || index <= leader.log.len() && leader.log.at(index) == chosen.entry
    })
}
