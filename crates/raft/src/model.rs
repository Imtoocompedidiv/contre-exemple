use engine::Model;

use crate::codec;
use crate::config::Config;
use crate::properties;
use crate::rules::Rule;
use crate::state::{
    Chosen, Command, Entry, Kind, Message, Network, Role, Server, Servers, State, MAX_LOG, MAX_SERVERS,
};

/// One event of a scenario. Everything it causes on the server concerned, down
/// to the messages it sends, belongs to the same event.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Step {
    /// The server hears nothing for too long and stands for election.
    Timeout { server: usize },
    /// A client hands a command to a leader.
    Command { server: usize },
    /// A leader removes a server from the cluster.
    Change { server: usize, removed: usize },
    /// A leader sends `count` entries that follow the index `previous`.
    Append { server: usize, to: usize, previous: u8, count: u8 },
    /// A message arrives. With `again`, the network keeps a copy for later.
    Deliver { message: Message, again: bool },
    /// A candidate or leader contacts a server, which refuses and answers with
    /// a higher term. The round trip counts as one event.
    Refusal { server: usize, by: usize },
    /// The server crashes and restarts with what its disk holds.
    Restart { server: usize },
}

/// Raft within bounds, minus the rules that were struck out.
pub struct Raft {
    config: Config,
}

impl Raft {
    pub fn new(config: Config) -> Result<Self, &'static str> {
        config.bounds.check()?;
        Ok(Raft { config })
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    fn applies(&self, rule: Rule) -> bool {
        !self.config.struck.contains(rule)
    }

    fn servers(&self) -> usize {
        self.config.bounds.servers.into()
    }

    /// The cluster as `server` sees it. A membership entry counts as soon as it
    /// is in the log, committed or not.
    fn members(&self, server: &Server) -> Servers {
        let mut members = Servers::first(self.config.bounds.servers);
        if self.config.bounds.changes > 0 {
            for entry in server.log.iter() {
                if let Command::Remove(removed) = entry.command() {
                    members.remove(removed.into());
                }
            }
        }
        members
    }

    /// More than half of the cluster, or exactly half once `rule` is struck.
    fn quorum(&self, members: Servers, rule: Rule) -> u32 {
        members.count() / 2 + u32::from(self.applies(rule))
    }

    fn see_higher_term(&self, server: &mut Server, term: u8) {
        server.term = term;
        server.vote = 0;
        if self.applies(Rule::StepDown) {
            server.become_role(Role::Follower);
        }
    }

    fn count_votes(&self, server: &mut Server) {
        let members = self.members(server);
        if server.votes.and(members).count() >= self.quorum(members, Rule::ElectionMajority) {
            server.become_role(Role::Leader);
        }
    }

    /// Commits what the leader `s` finds on enough servers.
    fn count_replicas(&self, state: &mut State, s: usize) {
        let leader = &state.servers[s];
        let members = self.members(leader);
        let quorum = self.quorum(members, Rule::CommitMajority);
        let mut commit = leader.commit;
        for index in leader.commit + 1..=leader.log.len() {
            let mut holders = Servers::default();
            for (o, &matched) in leader.matched.iter().enumerate() {
                if o == s || matched >= index {
                    holders.add(o);
                }
            }
            let countable = leader.log.term_at(index) == leader.term || !self.applies(Rule::CommitOwnTerm);
            if countable && holders.and(members).count() >= quorum {
                commit = index;
            }
        }
        commit_up_to(state, s, commit);
    }

    /// Delivers a message to its receiver.
    pub(crate) fn receive(&self, state: &mut State, message: Message) {
        let s = message.to();
        if message.term() > state.servers[s].term {
            self.see_higher_term(&mut state.servers[s], message.term());
        }
        match message.kind() {
            Kind::RequestVote => self.receive_request_vote(state, s, message),
            Kind::Vote => self.receive_vote(&mut state.servers[s], message),
            Kind::Append => self.receive_append(state, s, message),
            Kind::Ack => self.receive_ack(state, s, message),
        }
    }

    fn receive_request_vote(&self, state: &mut State, s: usize, request: Message) {
        let voter = &mut state.servers[s];
        let candidate = request.from() as u8 + 1;
        if request.term() < voter.term {
            return;
        }
        let free = voter.vote == 0 || voter.vote == candidate || !self.applies(Rule::OneVote);
        let up_to_date = (request.index_term(), request.index()) >= (voter.log.last_term(), voter.log.len())
            || !self.applies(Rule::UpToDate);
        if free && up_to_date {
            voter.vote = candidate;
            state.network.insert(Message::vote(request.term(), s, request.from()));
        }
    }

    fn receive_vote(&self, server: &mut Server, vote: Message) {
        if server.role == Role::Candidate && server.term == vote.term() {
            server.votes.add(vote.from());
            self.count_votes(server);
        }
    }

    fn receive_append(&self, state: &mut State, s: usize, append: Message) {
        let server = &mut state.servers[s];
        let stale = append.term() < server.term;
        if server.role == Role::Leader || stale && self.applies(Rule::RefuseStale) {
            return;
        }
        if server.role == Role::Candidate && !stale && self.applies(Rule::CandidateYields) {
            server.become_role(Role::Follower);
        }
        let previous = append.index();
        let matches = previous <= server.log.len() && server.log.term_at(previous) == append.index_term();
        if !matches && self.applies(Rule::CheckPrevious) {
            return;
        }

        // Without the check above, the entries land wherever the log ends.
        let mut index = previous.min(server.log.len());
        if !self.applies(Rule::KeepMatching) {
            server.log.truncate(index);
        }
        for entry in append.entries().iter() {
            index += 1;
            if index <= server.log.len() {
                if server.log.term_at(index) == entry.term() {
                    continue;
                }
                server.log.truncate(index - 1);
            }
            server.log.push(entry);
        }

        let verified = previous + append.entries().len();
        let mut reach = server.log.len();
        if self.applies(Rule::CommitVerified) {
            reach = reach.min(verified);
        }
        let commit = append.commit().min(reach);
        let term = server.term;
        commit_up_to(state, s, commit);
        state.network.insert(Message::ack(term, s, append.from(), verified));
    }

    fn receive_ack(&self, state: &mut State, s: usize, ack: Message) {
        let leader = &mut state.servers[s];
        if leader.role == Role::Leader
            && leader.term == ack.term()
            && leader.matched[ack.from()] < ack.index()
        {
            leader.matched[ack.from()] = ack.index();
            self.count_replicas(state, s);
        }
    }

    /// Whether delivering `message` to `to` can no longer change anything, now
    /// or later. The argument rests on terms that never go back.
    pub(crate) fn is_inert(&self, to: &Server, message: Message) -> bool {
        if message.term() > to.term {
            return false;
        }
        let current = message.term() == to.term;
        match message.kind() {
            Kind::RequestVote => !current || to.vote != 0 && self.applies(Rule::OneVote),
            Kind::Vote => !current || to.role != Role::Candidate || to.votes.contains(message.from()),
            Kind::Append => !current && self.applies(Rule::RefuseStale),
            Kind::Ack => match to.role {
                _ if !current => true,
                Role::Follower => true,
                Role::Candidate => false,
                Role::Leader => to.matched[message.from()] >= message.index(),
            },
        }
    }

    /// Finishes a step: records who leads and forgets useless messages.
    pub(crate) fn settle(&self, state: &mut State) {
        for server in &mut state.servers[..self.servers()] {
            server.reigns |= u8::from(server.role == Role::Leader) << server.term;
        }
        if self.config.reductions.sweep {
            let State { servers, network, restarts_left, .. } = state;
            // A restart that erases a term may bring any old message back to life.
            let forgetful = *restarts_left > 0 && !self.applies(Rule::PersistVote);
            network.retain(|message| forgetful || !self.is_inert(&servers[message.to()], message));
        }
    }

    fn may_change_membership(&self, leader: &Server) -> bool {
        let settled = (leader.commit + 1..=leader.log.len())
            .all(|index| matches!(leader.log.at(index).command(), Command::Client(_)));
        let established = (1..=leader.commit).any(|index| leader.log.term_at(index) == leader.term);
        (settled || !self.applies(Rule::OneChange)) && (established || !self.applies(Rule::ChangeOwnTerm))
    }
}

/// Moves the commit index forward and applies the entries it passes.
fn commit_up_to(state: &mut State, s: usize, commit: u8) {
    let server = &mut state.servers[s];
    for index in server.commit + 1..=commit {
        let chosen = &mut state.chosen[index as usize - 1];
        if !chosen.entry.is_some() {
            *chosen = Chosen { entry: server.log.at(index), term: server.term };
        }
    }
    server.commit = server.commit.max(commit);
}

impl Model for Raft {
    type State = State;
    type Step = Step;

    fn initial(&self) -> State {
        let bounds = &self.config.bounds;
        State {
            servers: [Server::default(); MAX_SERVERS],
            network: Network::new(),
            chosen: [Chosen { entry: Entry::NONE, term: 0 }; MAX_LOG],
            commands: 0,
            changes_left: bounds.changes,
            appends_left: bounds.appends,
            restarts_left: bounds.restarts,
            duplicates_left: bounds.duplicates,
        }
    }

    fn successors<F: FnMut(Step, &State)>(&self, state: &State, mut visit: F) {
        let bounds = &self.config.bounds;
        let mut next = state.clone();
        let mut take = |step: Step, change: &dyn Fn(&mut State)| {
            next.copy_from(state);
            change(&mut next);
            self.settle(&mut next);
            visit(step, &next);
        };

        for s in 0..self.servers() {
            if state.servers[s].role != Role::Leader && state.servers[s].term < bounds.terms {
                take(Step::Timeout { server: s }, &|next| {
                    let server = &mut next.servers[s];
                    server.become_role(Role::Candidate);
                    server.term += 1;
                    server.vote = s as u8 + 1;
                    server.votes.add(s);
                    let members = self.members(server);
                    for o in (0..self.servers()).filter(|&o| o != s && members.contains(o)) {
                        next.network.insert(Message::request_vote(server.term, s, o, server.log));
                    }
                    self.count_votes(server);
                });
            }
        }

        for &message in state.network.messages() {
            take(Step::Deliver { message, again: false }, &|next| {
                next.network.remove(message);
                self.receive(next, message);
            });
            if state.duplicates_left > 0 {
                take(Step::Deliver { message, again: true }, &|next| {
                    next.duplicates_left -= 1;
                    self.receive(next, message);
                });
            }
        }

        for s in 0..self.servers() {
            let server = &state.servers[s];
            if server.role == Role::Leader {
                if state.commands < bounds.commands {
                    take(Step::Command { server: s }, &|next| {
                        next.commands += 1;
                        let entry = Entry::new(server.term, Command::Client(next.commands));
                        next.servers[s].log.push(entry);
                        self.count_replicas(next, s);
                    });
                }
                let members = self.members(server);
                let others = (0..self.servers()).filter(|&o| o != s && members.contains(o));
                if state.changes_left > 0 && self.may_change_membership(server) {
                    for removed in others.clone() {
                        take(Step::Change { server: s, removed }, &|next| {
                            next.changes_left -= 1;
                            let entry = Entry::new(server.term, Command::Remove(removed as u8));
                            next.servers[s].log.push(entry);
                            self.count_replicas(next, s);
                        });
                    }
                }
                if state.appends_left > 0 {
                    for to in others {
                        for previous in 0..=server.log.len() {
                            for count in 0..=server.log.len() - previous {
                                take(Step::Append { server: s, to, previous, count }, &|next| {
                                    next.appends_left -= 1;
                                    next.network.insert(Message::append(s, to, server, previous, count));
                                });
                            }
                        }
                    }
                }
            }
            if server.role != Role::Follower {
                let members = self.members(server);
                for by in (0..self.servers()).filter(|&by| members.contains(by)) {
                    let term = state.servers[by].term;
                    if term > server.term {
                        take(Step::Refusal { server: s, by }, &|next| {
                            self.see_higher_term(&mut next.servers[s], term);
                        });
                    }
                }
            }
            if state.restarts_left > 0 {
                take(Step::Restart { server: s }, &|next| {
                    next.restarts_left -= 1;
                    let server = &mut next.servers[s];
                    server.become_role(Role::Follower);
                    server.commit = 0;
                    if !self.applies(Rule::PersistVote) {
                        server.term = 0;
                        server.vote = 0;
                    }
                    if !self.applies(Rule::PersistLog) {
                        server.log.truncate(0);
                    }
                });
            }
        }
    }

    fn broken(&self, before: &State, after: &State) -> Option<usize> {
        properties::broken(self.config.goals, self.servers(), before, after).map(|property| property as usize)
    }

    fn encode(&self, state: &State, out: &mut Vec<u64>) {
        codec::encode(&self.config, state, out);
    }

    fn decode(&self, words: &[u64]) -> (State, usize) {
        codec::decode(&self.config, words)
    }

    fn identity(&self, state: &State, out: &mut Vec<u64>) {
        if self.config.reductions.symmetry {
            codec::canonical(&self.config, state, out);
        } else {
            codec::encode(&self.config, state, out);
        }
    }
}
