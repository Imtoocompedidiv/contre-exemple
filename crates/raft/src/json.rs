//! Describes configurations, scenarios and states in JSON for the page, the
//! command line and the replayer.

use std::fmt::{Display, Write};

use engine::{Explorer, Outcome, Progress, Stop};

use crate::config::{Bounds, Config};
use crate::model::{Raft, Step};
use crate::presets;
use crate::rules::{Property, Rule};
use crate::state::{Command, Entry, Kind, Log, Message, Role, Server, Servers, State};
use crate::tidy::tidy;

fn list<T>(items: impl IntoIterator<Item = T>, show: impl Fn(T) -> String) -> String {
    let items: Vec<String> = items.into_iter().map(show).collect();
    format!("[{}]", items.join(","))
}

fn quoted(text: impl Display) -> String {
    format!("\"{text}\"")
}

fn entry(entry: Entry) -> String {
    match entry.command() {
        Command::Client(number) => format!(r#"{{"term":{},"client":{number}}}"#, entry.term()),
        Command::Remove(server) => format!(r#"{{"term":{},"remove":{server}}}"#, entry.term()),
    }
}

fn log(log: Log) -> String {
    list(log.iter(), entry)
}

fn message(message: Message) -> String {
    let mut text = String::from("{");
    let kind = match message.kind() {
        Kind::RequestVote => "request-vote",
        Kind::Vote => "vote",
        Kind::Append => "append",
        Kind::Ack => "ack",
    };
    let _ = write!(
        text,
        r#""type":"{kind}","term":{},"from":{},"to":{}"#,
        message.term(),
        message.from(),
        message.to()
    );
    let _ = match message.kind() {
        Kind::RequestVote => {
            write!(text, r#","lastIndex":{},"lastTerm":{}"#, message.index(), message.index_term())
        }
        Kind::Vote => Ok(()),
        Kind::Append => write!(
            text,
            r#","previous":{},"previousTerm":{},"entries":{},"commit":{}"#,
            message.index(),
            message.index_term(),
            log(message.entries()),
            message.commit()
        ),
        Kind::Ack => write!(text, r#","matched":{}"#, message.index()),
    };
    text.push('}');
    text
}

fn step(step: Step) -> String {
    match step {
        Step::Timeout { server } => format!(r#"{{"kind":"timeout","server":{server}}}"#),
        Step::Command { server } => format!(r#"{{"kind":"command","server":{server}}}"#),
        Step::Change { server, removed } => {
            format!(r#"{{"kind":"change","server":{server},"removed":{removed}}}"#)
        }
        Step::Append { server, to, previous, count } => {
            format!(
                r#"{{"kind":"append","server":{server},"to":{to},"previous":{previous},"count":{count}}}"#
            )
        }
        Step::Deliver { message: m, again } => {
            format!(r#"{{"kind":"deliver","server":{},"message":{},"again":{again}}}"#, m.to(), message(m))
        }
        Step::Refusal { server, by } => format!(r#"{{"kind":"refusal","server":{server},"by":{by}}}"#),
        Step::Restart { server } => format!(r#"{{"kind":"restart","server":{server}}}"#),
    }
}

fn server(server: &Server, count: usize) -> String {
    let role = match server.role {
        Role::Follower => "follower",
        Role::Candidate => "candidate",
        Role::Leader => "leader",
    };
    let vote = server.vote.checked_sub(1).map_or("null".into(), |vote| vote.to_string());
    format!(
        r#"{{"role":"{role}","term":{},"vote":{vote},"commit":{},"log":{},"votes":{},"matched":{}}}"#,
        server.term,
        server.commit,
        log(server.log),
        set(server.votes, count),
        list(&server.matched[..count], u8::to_string),
    )
}

fn set(servers: Servers, count: usize) -> String {
    list((0..count).filter(|&s| servers.contains(s)), |s| s.to_string())
}

fn state(config: &Config, state: &State) -> String {
    let count = config.bounds.servers as usize;
    format!(
        r#"{{"servers":{},"network":{},"chosen":{}}}"#,
        list(&state.servers[..count], |one| server(one, count)),
        list(state.network.messages(), |&m| message(m)),
        list(state.chosen.iter().take(config.log_bound()), |chosen| {
            if chosen.entry.is_some() {
                format!(r#"{{"entry":{},"term":{}}}"#, entry(chosen.entry), chosen.term)
            } else {
                "null".into()
            }
        }),
    )
}

pub fn bounds(bounds: &Bounds) -> String {
    format!(
        r#"{{"servers":{},"terms":{},"commands":{},"changes":{},"appends":{},"restarts":{},"duplicates":{}}}"#,
        bounds.servers,
        bounds.terms,
        bounds.commands,
        bounds.changes,
        bounds.appends,
        bounds.restarts,
        bounds.duplicates
    )
}

/// The rules in article order, each with the bounds that expose its absence,
/// and the properties.
pub fn regulation() -> String {
    format!(
        r#"{{"rules":{},"properties":{},"intact":{}}}"#,
        list(Rule::ALL, |rule| {
            format!(r#"{{"name":"{}","bounds":{}}}"#, rule.name(), bounds(&presets::bounds_for(rule)))
        }),
        list(Property::ALL, |property| quoted(property.name())),
        bounds(&presets::INTACT),
    )
}

pub fn progress(progress: &Progress) -> String {
    format!(
        r#"{{"states":{},"expanded":{},"transitions":{},"depth":{},"bytes":{}}}"#,
        progress.states, progress.expanded, progress.transitions, progress.depth, progress.bytes
    )
}

/// The outcome of a finished search, with its scenario if it found one.
pub fn report(explorer: &Explorer<Raft>) -> String {
    let config = explorer.model().config();
    let outcome = match explorer.outcome() {
        None => r#""outcome":"running""#.into(),
        Some(Outcome::Holds) => r#""outcome":"holds""#.into(),
        Some(Outcome::Unfinished { reason, depth }) => {
            let reason = match reason {
                Stop::States => "states",
                Stop::Memory => "memory",
                Stop::Depth => "depth",
            };
            format!(r#""outcome":"unfinished","reason":"{reason}","clearDepth":{depth}"#)
        }
        Some(Outcome::Broken { property, scenario }) => {
            let mut events = Vec::new();
            explorer.replay(scenario, |taken, reached| events.push((taken, reached.clone())));
            let steps: Vec<String> = tidy(explorer.model(), events)
                .iter()
                .map(|(taken, reached)| {
                    format!(r#"{{"step":{},"state":{}}}"#, step(*taken), state(config, reached))
                })
                .collect();
            format!(
                r#""outcome":"broken","property":"{}","length":{},"steps":[{}]"#,
                Property::ALL[*property].name(),
                steps.len(),
                steps.join(",")
            )
        }
    };
    format!(
        r#"{{"bounds":{},"struck":{},{outcome},"progress":{},"levels":{}}}"#,
        bounds(&config.bounds),
        list(config.struck.iter(), |rule| quoted(rule.name())),
        progress(&explorer.progress()),
        list(explorer.level_sizes(), usize::to_string),
    )
}
