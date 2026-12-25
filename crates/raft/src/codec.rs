//! Turns states into words and back, and picks one representative among the
//! states that differ only by the names of the servers.

use crate::bits::{Reader, Writer};
use crate::config::Config;
use crate::state::{
    Chosen, Command, Entry, Kind, Log, Message, Names, Network, Role, Server, Servers, State, MAX_MESSAGES,
    MAX_SERVERS, MAX_TERM,
};

const SAME_NAMES: Names = [0, 1, 2, 3, 4];

pub fn encode(config: &Config, state: &State, out: &mut Vec<u64>) {
    out.extend_from_slice(write(config, state, &SAME_NAMES, &SAME_NAMES).words());
}

/// Writes `state` with server `s` renamed `names[s]`. `order` is the inverse of
/// `names`: it lists the servers by increasing new name.
fn write(config: &Config, state: &State, names: &Names, order: &Names) -> Writer {
    let count = config.bounds.servers as usize;
    let renaming = *names != SAME_NAMES;
    let rename_entries = renaming && config.bounds.changes > 0;
    let log_of = |log: Log| if rename_entries { log.renamed(names) } else { log };
    let set_of = |set: Servers| if renaming { set.renamed(names) } else { set };

    let mut writer = Writer::new();
    for &s in &order[..count] {
        let server = &state.servers[s as usize];
        let vote = if server.vote == 0 { 0 } else { names[server.vote as usize - 1] + 1 };
        let head = server.role as u64
            | u64::from(server.term) << 2
            | u64::from(vote) << 5
            | u64::from(server.commit) << 8
            | u64::from(server.log.len()) << 11
            | u64::from(server.reigns >> 1) << 14;
        writer.put(head, HEAD);
        writer.put(log_of(server.log).bits(), server.log.width());
        let mut matched = 0;
        for &other in order[..count].iter().rev() {
            matched = matched << 3 | u64::from(server.matched[other as usize]);
        }
        // Zero for a follower, and the two are never in use together.
        writer.put(u64::from(set_of(server.votes).0) | matched, role_width(server.role, count));
    }
    for chosen in &state.chosen[..config.log_bound()] {
        let entry = if rename_entries { chosen.entry.renamed(names) } else { chosen.entry };
        writer.put(entry.bits() | u64::from(chosen.term) << Entry::BITS, Entry::BITS + 3);
    }

    let messages = state.network.messages();
    let tail = u64::from(state.commands)
        | u64::from(state.changes_left) << 3
        | u64::from(state.appends_left) << 6
        | u64::from(state.restarts_left) << 9
        | u64::from(state.duplicates_left) << 11
        | (messages.len() as u64) << 13;
    writer.put(tail, TAIL);
    if renaming {
        let mut renamed = [Message::from_bits(0); MAX_MESSAGES];
        let renamed = &mut renamed[..messages.len()];
        for (slot, message) in renamed.iter_mut().zip(messages) {
            *slot = message.renamed(names);
        }
        renamed.sort_unstable();
        for message in renamed {
            writer.put(message.bits(), message.width());
        }
    } else {
        for message in messages {
            writer.put(message.bits(), message.width());
        }
    }
    writer
}

/// Role, term, vote, commit index, log length and terms led.
const HEAD: u32 = 2 + 3 + 3 + 3 + 3 + MAX_TERM as u32;
/// Counters of the bounds, then the number of messages.
const TAIL: u32 = 3 + 3 + 3 + 2 + 2 + 6;

/// Space for the votes of a candidate or the progress table of a leader.
fn role_width(role: Role, servers: usize) -> u32 {
    [0, 1, 3][role as usize] * servers as u32
}

pub fn decode(config: &Config, words: &[u64]) -> (State, usize) {
    let count = config.bounds.servers as usize;
    let mut reader = Reader::new(words);
    let mut state = State {
        servers: [Server::default(); MAX_SERVERS],
        network: Network::new(),
        chosen: Default::default(),
        commands: 0,
        changes_left: 0,
        appends_left: 0,
        restarts_left: 0,
        duplicates_left: 0,
    };
    for server in &mut state.servers[..count] {
        let head = reader.take(HEAD);
        server.role = match head & 3 {
            0 => Role::Follower,
            1 => Role::Candidate,
            _ => Role::Leader,
        };
        server.term = (head >> 2 & 7) as u8;
        server.vote = (head >> 5 & 7) as u8;
        server.commit = (head >> 8 & 7) as u8;
        let len = (head >> 11 & 7) as u8;
        server.reigns = (head >> 14 << 1) as u8;
        server.log = Log::from_bits(reader.take(u32::from(len) * Entry::BITS), len);
        let mut extra = reader.take(role_width(server.role, count));
        match server.role {
            Role::Follower => {}
            Role::Candidate => server.votes = Servers(extra as u8),
            Role::Leader => {
                for matched in &mut server.matched[..count] {
                    *matched = (extra & 7) as u8;
                    extra >>= 3;
                }
            }
        }
    }
    for chosen in &mut state.chosen[..config.log_bound()] {
        let bits = reader.take(Entry::BITS + 3);
        *chosen = Chosen { entry: Entry::from_bits(bits), term: (bits >> Entry::BITS) as u8 };
    }
    let tail = reader.take(TAIL);
    state.commands = (tail & 7) as u8;
    state.changes_left = (tail >> 3 & 7) as u8;
    state.appends_left = (tail >> 6 & 7) as u8;
    state.restarts_left = (tail >> 9 & 3) as u8;
    state.duplicates_left = (tail >> 11 & 3) as u8;
    for _ in 0..tail >> 13 {
        let prefix = reader.take(Message::PREFIX);
        let width = Message::from_bits(prefix).width();
        let rest = reader.take(width - Message::PREFIX);
        state.network.push_last(Message::from_bits(prefix | rest << Message::PREFIX));
    }
    (state, reader.words_used())
}

/// Encodes the smallest of the renamed copies of `state`.
///
/// Trying every permutation would cost up to 120 encodings. Servers are sorted
/// first by a key that does not depend on names, and only the orders left open
/// by equal keys are compared.
pub fn canonical(config: &Config, state: &State, out: &mut Vec<u64>) {
    let count = config.bounds.servers as usize;
    let keys = keys(config, state);
    let mut order = SAME_NAMES;
    order[..count].sort_unstable_by_key(|&s| keys[s as usize]);

    let mut best: Option<Writer> = None;
    for_each_order(&mut order, &keys, 0, count, &mut |order| {
        let mut names = SAME_NAMES;
        for (name, &s) in (0..).zip(&order[..count]) {
            names[s as usize] = name;
        }
        let candidate = write(config, state, &names, order);
        if best.as_ref().is_none_or(|best| candidate.words() < best.words()) {
            best = Some(candidate);
        }
    });
    out.extend_from_slice(best.expect("there is at least one order").words());
}

/// Visits every order that only exchanges servers with equal keys.
fn for_each_order(
    order: &mut Names,
    keys: &[u64; MAX_SERVERS],
    fixed: usize,
    count: usize,
    visit: &mut impl FnMut(&Names),
) {
    if fixed == count {
        return visit(order);
    }
    for k in fixed..count {
        if keys[order[k] as usize] != keys[order[fixed] as usize] {
            break;
        }
        order.swap(fixed, k);
        for_each_order(order, keys, fixed + 1, count, visit);
        order.swap(fixed, k);
    }
}

/// One number per server, built from what does not change when servers are
/// renamed.
fn keys(config: &Config, state: &State) -> [u64; MAX_SERVERS] {
    let count = config.bounds.servers as usize;
    let mut keys = [0; MAX_SERVERS];
    for (s, key) in keys[..count].iter_mut().enumerate() {
        let server = &state.servers[s];
        let vote = match server.vote as usize {
            0 => 0,
            voted if voted == s + 1 => 1,
            _ => 2,
        };
        let matched: u64 = server.matched.iter().map(|&index| 1 << (3 * index)).sum();
        let entries = nameless(config, server.log);
        *key = scramble(
            server.role as u64
                | u64::from(server.term) << 2
                | vote << 5
                | u64::from(server.commit) << 7
                | u64::from(server.votes.count()) << 10
                | u64::from(server.reigns) << 13
                | matched << 19,
        )
        .wrapping_add(scramble(entries ^ u64::from(server.log.len()) << 40));
    }
    for message in state.network.messages() {
        let content = if message.kind() == Kind::Append && config.bounds.changes > 0 {
            u64::from(message.term()) << 8
                | u64::from(message.index()) << 4
                | nameless(config, message.entries()) << 16
                | 2
        } else {
            message.anonymous()
        };
        let content = scramble(content);
        let (from, to) = (message.from(), message.to());
        keys[from] = keys[from].wrapping_add(content);
        keys[to] = keys[to].wrapping_add(content.rotate_left(32));
    }
    keys
}

/// The bits of a log, with the names of removed servers blanked out.
fn nameless(config: &Config, log: Log) -> u64 {
    if config.bounds.changes == 0 {
        return log.bits();
    }
    let mut blank = Log::default();
    for entry in log.iter() {
        blank.push(match entry.command() {
            Command::Client(_) => entry,
            Command::Remove(_) => Entry::new(entry.term(), Command::Remove(0)),
        });
    }
    blank.bits()
}

fn scramble(value: u64) -> u64 {
    let mixed = (value ^ value >> 32).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    mixed ^ mixed >> 29
}
