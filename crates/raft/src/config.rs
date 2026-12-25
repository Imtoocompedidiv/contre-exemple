use crate::rules::{Properties, Rules};
use crate::state::{MAX_LOG, MAX_SERVERS, MAX_TERM};

/// How far the exploration may go. Every bound limits the number of times
/// something may happen in one scenario.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Bounds {
    pub servers: u8,
    /// Highest term an election may open.
    pub terms: u8,
    /// Client commands handed to leaders.
    pub commands: u8,
    /// Removals of a server from the cluster.
    pub changes: u8,
    /// AppendEntries messages sent.
    pub appends: u8,
    /// Crashes followed by a restart.
    pub restarts: u8,
    /// Messages delivered twice.
    pub duplicates: u8,
}

impl Bounds {
    pub fn check(&self) -> Result<(), &'static str> {
        let fits = |value: u8, low: usize, high: usize| (low..=high).contains(&(value as usize));
        if !fits(self.servers, 2, MAX_SERVERS) {
            return Err("servers must be between 2 and 5");
        }
        if !fits(self.terms, 1, MAX_TERM) {
            return Err("terms must be between 1 and 5");
        }
        if usize::from(self.commands) + usize::from(self.changes) > MAX_LOG {
            return Err("commands and changes must not exceed 4 together");
        }
        if !fits(self.appends, 0, 7) {
            return Err("appends must be between 0 and 7");
        }
        if !fits(self.restarts, 0, 3) || !fits(self.duplicates, 0, 3) {
            return Err("restarts and duplicates must be between 0 and 3");
        }
        Ok(())
    }
}

/// Shortcuts that shrink the search without changing its verdicts.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Reductions {
    /// Forget messages whose delivery can no longer change anything.
    pub sweep: bool,
    /// Explore states that differ only by the names of the servers once.
    pub symmetry: bool,
}

impl Reductions {
    pub const FULL: Reductions = Reductions { sweep: true, symmetry: true };
    pub const NONE: Reductions = Reductions { sweep: false, symmetry: false };
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Config {
    pub bounds: Bounds,
    pub struck: Rules,
    /// Properties that stop the search when they break.
    pub goals: Properties,
    pub reductions: Reductions,
}

impl Config {
    /// No log ever grows beyond the entries that leaders were asked to add.
    pub fn log_bound(&self) -> usize {
        usize::from(self.bounds.commands) + usize::from(self.bounds.changes)
    }
}
