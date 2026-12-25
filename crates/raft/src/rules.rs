/// The rules of Raft that can be struck out, in the order of the regulation
/// shown to the visitor. Article numbers start at one.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub enum Rule {
    /// A server votes for one candidate per term.
    OneVote,
    /// A server refuses its vote to a candidate whose log is behind its own.
    UpToDate,
    /// A candidate needs votes from more than half of the servers.
    ElectionMajority,
    /// A server that sees a higher term becomes a follower.
    StepDown,
    /// A candidate that hears from the leader of its term withdraws.
    CandidateYields,
    /// Term and vote reach the disk before the answer leaves.
    PersistVote,
    /// Entries reach the disk before they are acknowledged.
    PersistLog,
    /// Entries sent by the leader of an older term are refused.
    RefuseStale,
    /// Entries are accepted only if the one before them matches.
    CheckPrevious,
    /// Only entries that conflict with the leader's are deleted.
    KeepMatching,
    /// An entry is committed once more than half of the servers store it.
    CommitMajority,
    /// A leader counts replicas only for entries of its own term.
    CommitOwnTerm,
    /// A follower commits no further than the message has verified.
    CommitVerified,
    /// A leader waits for one membership change to commit before the next.
    OneChange,
    /// A leader commits an entry of its own term before changing membership.
    ChangeOwnTerm,
}

impl Rule {
    pub const ALL: [Rule; 15] = [
        Rule::OneVote,
        Rule::UpToDate,
        Rule::ElectionMajority,
        Rule::StepDown,
        Rule::CandidateYields,
        Rule::PersistVote,
        Rule::PersistLog,
        Rule::RefuseStale,
        Rule::CheckPrevious,
        Rule::KeepMatching,
        Rule::CommitMajority,
        Rule::CommitOwnTerm,
        Rule::CommitVerified,
        Rule::OneChange,
        Rule::ChangeOwnTerm,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Rule::OneVote => "one-vote",
            Rule::UpToDate => "up-to-date",
            Rule::ElectionMajority => "election-majority",
            Rule::StepDown => "step-down",
            Rule::CandidateYields => "candidate-yields",
            Rule::PersistVote => "persist-vote",
            Rule::PersistLog => "persist-log",
            Rule::RefuseStale => "refuse-stale",
            Rule::CheckPrevious => "check-previous",
            Rule::KeepMatching => "keep-matching",
            Rule::CommitMajority => "commit-majority",
            Rule::CommitOwnTerm => "commit-own-term",
            Rule::CommitVerified => "commit-verified",
            Rule::OneChange => "one-change",
            Rule::ChangeOwnTerm => "change-own-term",
        }
    }

    pub fn from_name(name: &str) -> Option<Rule> {
        Rule::ALL.into_iter().find(|rule| rule.name() == name)
    }
}

/// A set of rules, one bit per article.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Rules(pub u16);

impl Rules {
    pub fn contains(self, rule: Rule) -> bool {
        self.0 >> rule as u8 & 1 == 1
    }

    pub fn with(self, rule: Rule) -> Self {
        Rules(self.0 | 1 << rule as u8)
    }

    pub fn iter(self) -> impl Iterator<Item = Rule> {
        Rule::ALL.into_iter().filter(move |&rule| self.contains(rule))
    }
}

/// The five guarantees of figure 3 of the Raft paper.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub enum Property {
    ElectionSafety,
    LeaderAppendOnly,
    LogMatching,
    LeaderCompleteness,
    StateMachineSafety,
}

impl Property {
    pub const ALL: [Property; 5] = [
        Property::ElectionSafety,
        Property::LeaderAppendOnly,
        Property::LogMatching,
        Property::LeaderCompleteness,
        Property::StateMachineSafety,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Property::ElectionSafety => "election-safety",
            Property::LeaderAppendOnly => "leader-append-only",
            Property::LogMatching => "log-matching",
            Property::LeaderCompleteness => "leader-completeness",
            Property::StateMachineSafety => "state-machine-safety",
        }
    }

    pub fn from_name(name: &str) -> Option<Property> {
        Property::ALL.into_iter().find(|property| property.name() == name)
    }
}

/// A set of properties, one bit each.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Properties(pub u8);

impl Properties {
    pub const NONE: Properties = Properties(0);
    pub const ALL: Properties = Properties(0b11111);
    /// The two guarantees whose failure means that committed data is lost or
    /// contradicted.
    pub const DATA: Properties = Properties(0b11000);

    pub fn only(property: Property) -> Self {
        Properties(1 << property as u8)
    }

    pub fn contains(self, property: Property) -> bool {
        self.0 >> property as u8 & 1 == 1
    }
}
