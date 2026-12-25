//! What the page calls. The functions exchange numbers, except for reports,
//! which are left in memory as UTF-8 text for the caller to read.

use std::cell::RefCell;

use engine::{Explorer, Limits, Outcome};
use raft::{json, Bounds, Config, Properties, Raft, Reductions, Rules};

#[derive(Default)]
struct Session {
    explorer: Option<Explorer<Raft>>,
    text: String,
}

thread_local! {
    static SESSION: RefCell<Session> = RefCell::default();
}

fn with_session<T>(action: impl FnOnce(&mut Session) -> T) -> T {
    SESSION.with(|session| action(&mut session.borrow_mut()))
}

/// Prepares a search with the full reductions. Returns 1, or 0 when the bounds
/// are refused; the text then says why.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn start(
    servers: u8,
    terms: u8,
    commands: u8,
    changes: u8,
    appends: u8,
    restarts: u8,
    duplicates: u8,
    struck: u16,
    goals: u8,
    max_megabytes: u32,
) -> u32 {
    let bounds = Bounds { servers, terms, commands, changes, appends, restarts, duplicates };
    let config =
        Config { bounds, struck: Rules(struck), goals: Properties(goals), reductions: Reductions::FULL };
    let limits = Limits { states: usize::MAX, bytes: (max_megabytes as usize) << 20, depth: None };
    with_session(|session| {
        // The previous search gives its memory back before the next one starts.
        session.explorer = None;
        match Raft::new(config) {
            Ok(model) => {
                session.explorer = Some(Explorer::new(model, limits));
                1
            }
            Err(message) => {
                session.text = message.into();
                0
            }
        }
    })
}

/// Expands up to `count` states. Returns 0 while the search goes on, 1 when
/// everything was visited, 2 when a property broke, 3 when memory ran out.
#[no_mangle]
pub extern "C" fn advance(count: u32) -> u32 {
    with_session(|session| {
        match session.explorer.as_mut().and_then(|explorer| explorer.advance(count as usize)) {
            None => 0,
            Some(Outcome::Holds) => 1,
            Some(Outcome::Broken { .. }) => 2,
            Some(Outcome::Unfinished { .. }) => 3,
        }
    })
}

/// Writes the report of the current search, finished or not.
#[no_mangle]
pub extern "C" fn write_report() {
    with_session(|session| {
        session.text = session.explorer.as_ref().map_or_else(String::new, json::report);
    });
}

/// Writes the list of rules, their preset bounds and the properties.
#[no_mangle]
pub extern "C" fn write_regulation() {
    with_session(|session| session.text = json::regulation());
}

#[no_mangle]
pub extern "C" fn text_pointer() -> *const u8 {
    with_session(|session| session.text.as_ptr())
}

#[no_mangle]
pub extern "C" fn text_length() -> usize {
    with_session(|session| session.text.len())
}
