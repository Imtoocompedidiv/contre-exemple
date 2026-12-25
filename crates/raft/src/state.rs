pub const MAX_SERVERS: usize = 5;
pub const MAX_LOG: usize = 4;
pub const MAX_TERM: usize = 5;
pub const MAX_MESSAGES: usize = 63;

/// What a log entry asks for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Command {
    /// The n-th request made by the clients, counted from one.
    Client(u8),
    /// The removal of a server from the cluster.
    Remove(u8),
}

/// A log entry on seven bits: the term it was created in, then its command.
/// Zero stands for "no entry".
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Entry(u8);

impl Entry {
    pub const NONE: Entry = Entry(0);
    pub const BITS: u32 = 7;
    const REMOVAL: u8 = 0b100_0000;

    pub fn new(term: u8, command: Command) -> Self {
        match command {
            Command::Client(number) => Entry(number << 3 | term),
            Command::Remove(server) => Entry(Self::REMOVAL | server << 3 | term),
        }
    }

    pub fn from_bits(bits: u64) -> Self {
        Entry(bits as u8 & 0x7f)
    }

    pub fn bits(self) -> u64 {
        self.0.into()
    }

    pub fn is_some(self) -> bool {
        self != Entry::NONE
    }

    pub fn term(self) -> u8 {
        self.0 & 7
    }

    pub fn command(self) -> Command {
        let argument = self.0 >> 3 & 7;
        if self.0 & Self::REMOVAL == 0 {
            Command::Client(argument)
        } else {
            Command::Remove(argument)
        }
    }

    pub fn renamed(self, names: &Names) -> Self {
        match self.command() {
            Command::Client(_) => self,
            Command::Remove(server) => Entry::new(self.term(), Command::Remove(names[server as usize])),
        }
    }
}

/// `names[s]` is the new name of server `s`.
pub type Names = [u8; MAX_SERVERS];

/// A sequence of entries packed in one word, first entry in the lowest bits.
/// Indices start at one, as in the paper.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Log {
    words: u32,
    len: u8,
}

impl Log {
    pub fn len(self) -> u8 {
        self.len
    }

    pub fn is_empty(self) -> bool {
        self.len == 0
    }

    pub fn at(self, index: u8) -> Entry {
        debug_assert!(index >= 1);
        Entry::from_bits(u64::from(self.words >> (u32::from(index - 1) * Entry::BITS)))
    }

    /// Term of the entry at `index`, zero at index zero and past the end.
    pub fn term_at(self, index: u8) -> u8 {
        if index == 0 || index > self.len {
            0
        } else {
            self.at(index).term()
        }
    }

    pub fn last_term(self) -> u8 {
        self.term_at(self.len)
    }

    pub fn push(&mut self, entry: Entry) {
        self.words |= (entry.bits() as u32) << (u32::from(self.len) * Entry::BITS);
        self.len += 1;
    }

    pub fn truncate(&mut self, len: u8) {
        if len < self.len {
            self.words &= (1 << (u32::from(len) * Entry::BITS)) - 1;
            self.len = len;
        }
    }

    pub fn starts_with(self, prefix: Log) -> bool {
        let mut head = self;
        head.truncate(prefix.len);
        head == prefix
    }

    /// The `count` entries that follow `index`.
    pub fn slice(self, index: u8, count: u8) -> Log {
        let mut tail = Log { words: self.words >> (u32::from(index) * Entry::BITS), len: self.len - index };
        tail.truncate(count);
        tail
    }

    pub fn iter(self) -> impl Iterator<Item = Entry> {
        (1..=self.len).map(move |index| self.at(index))
    }

    pub fn renamed(self, names: &Names) -> Log {
        let mut log = Log::default();
        for entry in self.iter() {
            log.push(entry.renamed(names));
        }
        log
    }

    pub fn bits(self) -> u64 {
        self.words.into()
    }

    pub fn width(self) -> u32 {
        u32::from(self.len) * Entry::BITS
    }

    pub fn from_bits(bits: u64, len: u8) -> Log {
        Log { words: bits as u32, len }
    }
}

/// A set of servers, one bit each.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Servers(pub u8);

impl Servers {
    pub fn first(count: u8) -> Self {
        Servers((1 << count) - 1)
    }

    pub fn contains(self, server: usize) -> bool {
        self.0 >> server & 1 == 1
    }

    pub fn add(&mut self, server: usize) {
        self.0 |= 1 << server;
    }

    pub fn remove(&mut self, server: usize) {
        self.0 &= !(1 << server);
    }

    pub fn and(self, other: Servers) -> Self {
        Servers(self.0 & other.0)
    }

    pub fn count(self) -> u32 {
        self.0.count_ones()
    }

    pub fn renamed(self, names: &Names) -> Self {
        Servers(names.iter().enumerate().map(|(server, &name)| (self.0 >> server & 1) << name).sum())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum Role {
    #[default]
    Follower,
    Candidate,
    Leader,
}

#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Server {
    pub role: Role,
    pub term: u8,
    /// Server that received this one's vote in `term`, counted from one; zero
    /// when the vote is still available.
    pub vote: u8,
    pub commit: u8,
    pub log: Log,
    /// Votes received. Empty unless the server is a candidate.
    pub votes: Servers,
    /// Highest index known to be stored by each server. All zero unless the
    /// server is a leader.
    pub matched: [u8; MAX_SERVERS],
    /// History: the terms in which this server has been leader, one bit each.
    pub reigns: u8,
}

impl Server {
    /// Takes a role and forgets what belonged to the previous one.
    pub fn become_role(&mut self, role: Role) {
        self.role = role;
        self.votes = Servers::default();
        self.matched = [0; MAX_SERVERS];
    }
}

/// An entry once some server has treated it as committed.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Chosen {
    pub entry: Entry,
    /// Term of the server that committed it first.
    pub term: u8,
}

#[derive(Clone)]
pub struct State {
    pub servers: [Server; MAX_SERVERS],
    pub network: Network,
    /// History: the first entry committed at each index.
    pub chosen: [Chosen; MAX_LOG],
    /// Commands and changes already submitted; the other counters go down.
    pub commands: u8,
    pub changes_left: u8,
    pub appends_left: u8,
    pub restarts_left: u8,
    pub duplicates_left: u8,
}

impl State {
    /// Copies `other` into `self`, touching only the messages in use.
    pub fn copy_from(&mut self, other: &State) {
        self.servers = other.servers;
        self.network.copy_from(&other.network);
        self.chosen = other.chosen;
        self.commands = other.commands;
        self.changes_left = other.changes_left;
        self.appends_left = other.appends_left;
        self.restarts_left = other.restarts_left;
        self.duplicates_left = other.duplicates_left;
    }
}

/// The messages in flight, as a sorted set.
#[derive(Clone)]
pub struct Network {
    len: usize,
    slots: [Message; MAX_MESSAGES],
}

impl Network {
    pub fn new() -> Self {
        Network { len: 0, slots: [Message::from_bits(0); MAX_MESSAGES] }
    }

    pub fn copy_from(&mut self, other: &Network) {
        self.len = other.len;
        self.slots[..self.len].copy_from_slice(other.messages());
    }

    pub fn messages(&self) -> &[Message] {
        &self.slots[..self.len]
    }

    /// Adds a message; one that is already in flight is left alone.
    pub fn insert(&mut self, message: Message) {
        let place = self.messages().iter().position(|&other| other >= message).unwrap_or(self.len);
        if place < self.len && self.slots[place] == message {
            return;
        }
        assert!(self.len < MAX_MESSAGES, "too many messages in flight");
        self.slots.copy_within(place..self.len, place + 1);
        self.slots[place] = message;
        self.len += 1;
    }

    /// Adds a message known to come after those already there.
    pub fn push_last(&mut self, message: Message) {
        debug_assert!(self.messages().last().is_none_or(|last| *last < message));
        self.slots[self.len] = message;
        self.len += 1;
    }

    pub fn remove(&mut self, message: Message) {
        self.retain(|other| other != message);
    }

    pub fn retain(&mut self, keep: impl Fn(Message) -> bool) {
        let mut kept = 0;
        for k in 0..self.len {
            let message = self.slots[k];
            self.slots[kept] = message;
            kept += usize::from(keep(message));
        }
        self.len = kept;
    }
}

impl Default for Network {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    RequestVote,
    Vote,
    Append,
    Ack,
}

/// A message packed in an integer, so that a sorted list of messages is a
/// canonical description of the network.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct Message(u64);

/// Bit offsets inside a [`Message`]. The kind takes two bits, the entries take
/// what they need and every other field takes three.
mod at {
    pub const COUNT: u32 = 2;
    pub const TERM: u32 = 5;
    pub const FROM: u32 = 8;
    pub const TO: u32 = 11;
    pub const INDEX: u32 = 14;
    pub const INDEX_TERM: u32 = 17;
    pub const COMMIT: u32 = 20;
    pub const ENTRIES: u32 = 23;
}

impl Message {
    fn header(kind: Kind, term: u8, from: usize, to: usize) -> u64 {
        kind as u64 | u64::from(term) << at::TERM | (from as u64) << at::FROM | (to as u64) << at::TO
    }

    /// Asks for a vote, stating the index and term of the candidate's last entry.
    pub fn request_vote(term: u8, from: usize, to: usize, log: Log) -> Self {
        Message(
            Self::header(Kind::RequestVote, term, from, to)
                | u64::from(log.len()) << at::INDEX
                | u64::from(log.last_term()) << at::INDEX_TERM,
        )
    }

    pub fn vote(term: u8, from: usize, to: usize) -> Self {
        Message(Self::header(Kind::Vote, term, from, to))
    }

    /// Carries `count` entries of the sender that follow the index `previous`.
    pub fn append(from: usize, to: usize, sender: &Server, previous: u8, count: u8) -> Self {
        Message(
            Self::header(Kind::Append, sender.term, from, to)
                | u64::from(previous) << at::INDEX
                | u64::from(sender.log.term_at(previous)) << at::INDEX_TERM
                | u64::from(sender.commit) << at::COMMIT
                | u64::from(count) << at::COUNT
                | sender.log.slice(previous, count).bits() << at::ENTRIES,
        )
    }

    pub fn ack(term: u8, from: usize, to: usize, matched: u8) -> Self {
        Message(Self::header(Kind::Ack, term, from, to) | u64::from(matched) << at::INDEX)
    }

    fn field(self, offset: u32) -> u8 {
        (self.0 >> offset & 7) as u8
    }

    pub fn kind(self) -> Kind {
        match self.0 & 3 {
            0 => Kind::RequestVote,
            1 => Kind::Vote,
            2 => Kind::Append,
            _ => Kind::Ack,
        }
    }

    pub fn term(self) -> u8 {
        self.field(at::TERM)
    }

    pub fn from(self) -> usize {
        self.field(at::FROM).into()
    }

    pub fn to(self) -> usize {
        self.field(at::TO).into()
    }

    /// Last log index of a candidate, index preceding the entries of an append,
    /// or index reached by an acknowledgement.
    pub fn index(self) -> u8 {
        self.field(at::INDEX)
    }

    pub fn index_term(self) -> u8 {
        self.field(at::INDEX_TERM)
    }

    /// Commit index of the sender of an append.
    pub fn commit(self) -> u8 {
        self.field(at::COMMIT)
    }

    pub fn entries(self) -> Log {
        Log::from_bits(self.0 >> at::ENTRIES, self.field(at::COUNT))
    }

    /// The leading bits that tell how long the whole message is.
    pub const PREFIX: u32 = at::TERM;

    /// Number of meaningful bits, readable from the prefix alone.
    pub fn width(self) -> u32 {
        const WIDTHS: [u32; 4] = [at::COMMIT, at::INDEX, at::ENTRIES, at::INDEX_TERM];
        WIDTHS[(self.0 & 3) as usize] + Entry::BITS * u32::from(self.field(at::COUNT))
    }

    /// The content of the message without its sender and receiver.
    pub fn anonymous(self) -> u64 {
        self.0 & !(7 << at::FROM | 7 << at::TO)
    }

    pub fn bits(self) -> u64 {
        self.0
    }

    pub fn from_bits(bits: u64) -> Self {
        Message(bits)
    }

    pub fn renamed(self, names: &Names) -> Self {
        let mut bits = self.anonymous();
        bits |= u64::from(names[self.from()]) << at::FROM | u64::from(names[self.to()]) << at::TO;
        if self.kind() == Kind::Append {
            bits &= (1 << at::ENTRIES) - 1;
            bits |= self.entries().renamed(names).bits() << at::ENTRIES;
        }
        Message(bits)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn log(entries: &[(u8, Command)]) -> Log {
        let mut log = Log::default();
        for &(term, command) in entries {
            log.push(Entry::new(term, command));
        }
        log
    }

    #[test]
    fn a_log_behaves_like_a_sequence() {
        let full = log(&[
            (1, Command::Client(1)),
            (1, Command::Remove(4)),
            (3, Command::Client(2)),
            (5, Command::Client(3)),
        ]);
        assert_eq!(full.len(), 4);
        assert_eq!(full.at(2), Entry::new(1, Command::Remove(4)));
        assert_eq!(full.term_at(0), 0);
        assert_eq!(full.last_term(), 5);
        let mut head = full;
        head.truncate(2);
        assert_eq!(head, log(&[(1, Command::Client(1)), (1, Command::Remove(4))]));
        assert!(full.starts_with(head) && !head.starts_with(full));
        assert_eq!(full.slice(2, 2), log(&[(3, Command::Client(2)), (5, Command::Client(3))]));
        assert_eq!(full.slice(1, 0), Log::default());
    }

    #[test]
    fn a_message_keeps_every_field() {
        let sender = Server {
            term: 5,
            commit: 1,
            log: log(&[(2, Command::Client(1)), (4, Command::Remove(3)), (5, Command::Client(2))]),
            ..Server::default()
        };
        let message = Message::append(4, 1, &sender, 1, 2);
        assert_eq!(message.kind(), Kind::Append);
        assert_eq!((message.term(), message.from(), message.to()), (5, 4, 1));
        assert_eq!((message.index(), message.index_term(), message.commit()), (1, 2, 1));
        assert_eq!(message.entries(), sender.log.slice(1, 2));
        let renamed = message.renamed(&[1, 2, 3, 4, 0]);
        assert_eq!((renamed.from(), renamed.to()), (0, 2));
        assert_eq!(renamed.entries().at(1), Entry::new(4, Command::Remove(4)));
    }

    #[test]
    fn the_network_is_a_sorted_set() {
        let mut network = Network::new();
        let messages = [Message::vote(2, 1, 0), Message::ack(1, 2, 0, 1), Message::vote(1, 1, 0)];
        for message in messages.into_iter().chain(messages) {
            network.insert(message);
        }
        assert_eq!(network.messages().len(), 3);
        assert!(network.messages().is_sorted());
        network.remove(messages[1]);
        assert_eq!(network.messages().len(), 2);
    }
}
