use std::collections::HashSet;

use engine::{fingerprint, Model};

use crate::model::Raft;
use crate::state::State;
use crate::{Bounds, Config, Properties, Reductions, Rule, Rules};

fn plain_words(model: &Raft, state: &State) -> Vec<u64> {
    let mut words = Vec::new();
    model.encode(state, &mut words);
    words
}

fn identity(model: &Raft, state: &State) -> u64 {
    let mut words = Vec::new();
    model.identity(state, &mut words);
    fingerprint(&words)
}

/// Sweeping rests on the claim that an inert message never matters again. In
/// every reachable state (up to the names of servers), this delivers each inert message and compares the
/// result with a network that had lost it.
#[test]
fn delivering_an_inert_message_changes_nothing() {
    let everything = [None].into_iter().chain(Rule::ALL.map(Some));
    let mut delivered = 0;
    for struck in everything {
        // Struck out, this rule switches sweeping off while restarts remain.
        if struck == Some(Rule::PersistVote) {
            continue;
        }
        // Restarts multiply the states by five; one set of rules is enough.
        let restarts = u8::from(struck.is_none());
        // Servers that vote for everyone fill millions of states in two terms.
        let terms = if struck == Some(Rule::OneVote) { 1 } else { 2 };
        let bounds =
            Bounds { servers: 3, terms, commands: 1, changes: 0, appends: 1, restarts, duplicates: 0 };
        let struck = struck.map_or(Rules::default(), |rule| Rules::default().with(rule));
        let config = Config {
            bounds,
            struck,
            goals: Properties::NONE,
            reductions: Reductions { sweep: false, symmetry: true },
        };
        let plain = Raft::new(config).unwrap();
        let sweeping = Raft::new(Config { reductions: Reductions::FULL, ..config }).unwrap();

        let mut seen = HashSet::from([identity(&plain, &plain.initial())]);
        let mut waiting = vec![plain.initial()];
        while let Some(state) = waiting.pop() {
            for &message in state.network.messages() {
                if sweeping.is_inert(&state.servers[message.to()], message) {
                    delivered += 1;
                    let mut lost = state.clone();
                    lost.network.remove(message);
                    let mut received = lost.clone();
                    sweeping.receive(&mut received, message);
                    sweeping.settle(&mut received);
                    sweeping.settle(&mut lost);
                    assert_eq!(
                        plain_words(&plain, &received),
                        plain_words(&plain, &lost),
                        "{message:?} {struck:?}"
                    );
                }
            }
            plain.successors(&state, |_, next| {
                if seen.insert(identity(&plain, next)) {
                    waiting.push(next.clone());
                }
            });
        }
    }
    assert!(delivered > 10_000);
}
