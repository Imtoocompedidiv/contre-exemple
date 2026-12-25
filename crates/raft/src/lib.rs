//! The Raft consensus algorithm as a finite model whose rules can be struck out
//! one by one.

mod bits;
mod codec;
mod config;
pub mod json;
mod model;
pub mod presets;
pub mod properties;
mod rules;
pub mod state;
#[cfg(test)]
mod tests;
mod tidy;

pub use config::{Bounds, Config, Reductions};
pub use model::{Raft, Step};
pub use rules::{Properties, Property, Rule, Rules};
pub use tidy::{tidy, Event};
