//! Puts the steps of a scenario in a more readable order.
//!
//! A breadth-first search returns one interleaving among many: steps taken on
//! different servers often commute, and the first order found may leave a
//! message in flight for no reason. This module keeps the causal relations of
//! the scenario and picks, among the orders they allow, the one where messages
//! travel the least and the attention stays longest on one server. The result
//! has the same steps, hence the same length. Servers are then renamed in the
//! order in which they enter the scene, and the whole is replayed before use.

use std::collections::HashMap;

use engine::Model;

use crate::model::{Raft, Step};
use crate::state::{Message, Names, State, MAX_SERVERS};

/// A step with the state it leads to.
pub type Event = (Step, State);

pub fn tidy(model: &Raft, events: Vec<Event>) -> Vec<Event> {
    let links = Links::between(model, &events);
    let steps: Vec<Step> = best_order(&events, &links).iter().map(|&k| events[k].0).collect();
    let names = names_by_entrance(&steps);
    let steps: Vec<Step> = steps.iter().map(|&step| renamed(step, &names)).collect();
    match replay(model, &steps) {
        Some(tidied) => tidied,
        None => events,
    }
}

/// Runs steps from the initial state. Gives up if one of them is not enabled
/// or if a property breaks anywhere but at the very end.
fn replay(model: &Raft, steps: &[Step]) -> Option<Vec<Event>> {
    let mut state = model.initial();
    let mut events = Vec::with_capacity(steps.len());
    for (k, &wanted) in steps.iter().enumerate() {
        let mut reached = None;
        model.successors(&state, |step, next| {
            if step == wanted {
                reached = Some(next.clone());
            }
        });
        let next = reached?;
        let last = k + 1 == steps.len();
        if model.broken(&state, &next).is_some() != last {
            return None;
        }
        events.push((wanted, next.clone()));
        state = next;
    }
    Some(events)
}

/// The server on which a step takes place.
fn place(step: Step) -> usize {
    match step {
        Step::Timeout { server }
        | Step::Command { server }
        | Step::Change { server, .. }
        | Step::Append { server, .. }
        | Step::Refusal { server, .. }
        | Step::Restart { server } => server,
        Step::Deliver { message, .. } => message.to(),
    }
}

fn names_by_entrance(steps: &[Step]) -> Names {
    let mut order = Vec::new();
    for server in steps.iter().map(|&step| place(step)).chain(0..MAX_SERVERS) {
        if !order.contains(&server) {
            order.push(server);
        }
    }
    let mut names = Names::default();
    for (name, server) in (0..).zip(order) {
        names[server] = name;
    }
    names
}

fn renamed(step: Step, names: &Names) -> Step {
    let name = |server: usize| names[server].into();
    match step {
        Step::Timeout { server } => Step::Timeout { server: name(server) },
        Step::Command { server } => Step::Command { server: name(server) },
        Step::Change { server, removed } => Step::Change { server: name(server), removed: name(removed) },
        Step::Append { server, to, previous, count } => {
            Step::Append { server: name(server), to: name(to), previous, count }
        }
        Step::Deliver { message, again } => Step::Deliver { message: message.renamed(names), again },
        Step::Refusal { server, by } => Step::Refusal { server: name(server), by: name(by) },
        Step::Restart { server } => Step::Restart { server: name(server) },
    }
}

struct Links {
    /// Steps that must come before each step, one bit each.
    before: Vec<u32>,
    /// For each delivery, the step that sent the message.
    sender: Vec<Option<usize>>,
}

impl Links {
    fn between(model: &Raft, events: &[Event]) -> Links {
        let initial = model.initial();
        let state_before = |k: usize| if k == 0 { &initial } else { &events[k - 1].1 };
        let in_flight = |state: &State, message: Message| state.network.messages().contains(&message);

        let mut before = vec![0u32; events.len()];
        let mut sender = vec![None; events.len()];
        for (k, &(step, ref after)) in events.iter().enumerate() {
            for (j, &(earlier, ref between)) in events[..k].iter().enumerate() {
                if depends(step, earlier)
                    || commits(state_before(k), after) && commits(state_before(j), between)
                {
                    before[k] |= 1 << j;
                }
            }
            // Everything that sent, delivered or swept a message keeps its
            // place relative to the delivery of that message.
            if let Step::Deliver { message, .. } = step {
                for (j, &(earlier, ref between)) in events[..k].iter().enumerate() {
                    let sent = !in_flight(state_before(j), message) && in_flight(between, message);
                    if sent {
                        sender[k] = Some(j);
                    }
                    if sent || matches!(earlier, Step::Deliver { message: other, .. } if other == message) {
                        before[k] |= 1 << j;
                    }
                }
                for (j, &(_, ref between)) in events.iter().enumerate().skip(k + 1) {
                    if !in_flight(state_before(j), message) && in_flight(between, message) {
                        before[j] |= 1 << k;
                    }
                }
            }
        }
        Links { before, sender }
    }
}

/// Whether two steps, in this order, may influence each other directly.
fn depends(step: Step, earlier: Step) -> bool {
    let touches = |step: Step, server: usize| {
        place(step) == server || matches!(step, Step::Refusal { by, .. } if by == server)
    };
    let submits = |step: Step| matches!(step, Step::Command { .. } | Step::Change { .. });
    touches(earlier, place(step)) || touches(step, place(earlier)) || submits(step) && submits(earlier)
}

/// The record of committed entries depends on who commits first.
fn commits(before: &State, after: &State) -> bool {
    before.servers.iter().zip(&after.servers).any(|(old, new)| new.commit > old.commit)
}

/// Dynamic programming over the sets of steps already placed. Scenarios are
/// short and mostly sequential on each server, so few sets are possible.
fn best_order(events: &[Event], links: &Links) -> Vec<usize> {
    const TRAVEL: i32 = 4;
    const SWITCH: i32 = 1;

    let count = events.len();
    let mut cost_of_position = vec![0i32; count];
    for (k, sender) in links.sender.iter().enumerate() {
        if let Some(sender) = *sender {
            cost_of_position[k] += TRAVEL;
            cost_of_position[sender] -= TRAVEL;
        }
    }

    // For each set and last step: the lowest cost and the previous last step.
    type Best = HashMap<(u32, usize), (i32, usize)>;
    let mut stages: Vec<Best> = vec![Best::from([((0, count), (0, count))])];
    for position in 0..count {
        let mut next = Best::new();
        for (&(placed, last), &(cost, _)) in &stages[position] {
            for k in (0..count).filter(|&k| placed >> k & 1 == 0 && links.before[k] & !placed == 0) {
                let switches = last < count && place(events[last].0) != place(events[k].0);
                let total = cost + cost_of_position[k] * position as i32 + i32::from(switches) * SWITCH;
                let candidate = (total, last);
                next.entry((placed | 1 << k, k))
                    .and_modify(|best| *best = candidate.min(*best))
                    .or_insert(candidate);
            }
        }
        stages.push(next);
    }

    let mut order = Vec::with_capacity(count);
    let all = ((1u64 << count) - 1) as u32;
    let mut last = (0..count)
        .filter(|&k| stages[count].contains_key(&(all, k)))
        .min_by_key(|&k| stages[count][&(all, k)])
        .unwrap_or(count);
    let mut placed = all;
    for stage in stages[1..].iter().rev() {
        order.push(last);
        let previous = stage[&(placed, last)].1;
        placed &= !(1 << last);
        last = previous;
    }
    order.reverse();
    order
}
