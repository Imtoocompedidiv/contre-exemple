//! An explicit-state model checker that knows nothing about the protocol it
//! explores.
//!
//! A [`Model`] describes one initial state, the steps enabled in each state and
//! the properties a step may break. [`Explorer`] walks the reachable states
//! breadth first, level by level, so the first broken property it meets is
//! reached by a scenario of minimal length.

mod fingerprint;
mod queue;
mod search;
mod table;

pub use fingerprint::fingerprint;
pub use search::{Explorer, Limits, Outcome, Progress, Scenario, Stop};

/// A finite transition system.
pub trait Model {
    type State;
    type Step: Copy;

    fn initial(&self) -> Self::State;

    /// Calls `visit` once for every step enabled in `state`.
    ///
    /// The order must depend on `state` alone: scenarios are stored as the rank
    /// of each step in this enumeration and rebuilt by running it again.
    fn successors<F>(&self, state: &Self::State, visit: F)
    where
        F: FnMut(Self::Step, &Self::State);

    /// The property broken by going from `before` to `after`, if any.
    ///
    /// It is called on every transition, including those that lead to a state
    /// already known, so properties of steps are checked as well as properties
    /// of states.
    fn broken(&self, before: &Self::State, after: &Self::State) -> Option<usize>;

    /// Appends a self-delimiting encoding of `state` to `out`.
    fn encode(&self, state: &Self::State, out: &mut Vec<u64>);

    /// Reads one state back from the front of `words` and returns how many
    /// words it used.
    fn decode(&self, words: &[u64]) -> (Self::State, usize);

    /// Writes the words that identify `state` up to the symmetries of the
    /// model. Two states with the same identity are explored once.
    fn identity(&self, state: &Self::State, out: &mut Vec<u64>) {
        self.encode(state, out);
    }
}
