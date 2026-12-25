// A second implementation of Raft, written from figure 2 of the paper and
// independent of the checker: another language, plain objects instead of packed
// bits, no reductions. It replays a scenario from the initial state, step by
// step, and refuses it if a step is not allowed, if a state differs from the
// checker's or if the announced property does not break at the last step.
//
// Along the way it notes what happens and why. The page draws and narrates from
// these notes.

const clone = (value) => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function initialState(bounds) {
  const blank = () => ({
    role: 'follower',
    term: 0,
    vote: null,
    commit: 0,
    log: [],
    votes: [],
    matched: Array(bounds.servers).fill(0),
  });
  return {
    servers: Array.from({ length: bounds.servers }, blank),
    network: [],
    chosen: Array(bounds.commands + bounds.changes).fill(null),
    used: { commands: 0, changes: 0, appends: 0, restarts: 0, duplicates: 0 },
    reigns: [],
    messages: 0,
    clock: 0,
  };
}

const lastTerm = (log) => (log.length ? log[log.length - 1].term : 0);
const termAt = (log, index) => (index >= 1 && index <= log.length ? log[index - 1].term : 0);

// The latest membership entry in the log counts, committed or not.
export function members(server) {
  const removed = new Set(server.log.filter((entry) => 'remove' in entry).map((entry) => entry.remove));
  return server.matched.map((_, s) => s).filter((s) => !removed.has(s));
}

// One step of the protocol, minus the rules in `struck`. Throws when the step
// is not possible.
class Turn {
  constructor(state, step, struck, bounds) {
    this.state = clone(state);
    this.step = step;
    this.struck = struck;
    this.bounds = bounds;
    this.sent = [];
    this.received = null;
    this.facts = [];
    this.server = this.state.servers[step.server];
  }

  applies(rule) {
    return !this.struck.includes(rule);
  }

  require(condition, reason) {
    if (!condition) throw new Error(`${this.step.kind} on S${this.step.server + 1}: ${reason}`);
  }

  note(fact, details = {}) {
    this.facts.push({ fact, ...details });
  }

  spend(budget) {
    this.require(this.state.used[budget] < this.bounds[budget], `no ${budget} left`);
    this.state.used[budget] += 1;
  }

  take() {
    this.require(this.server, 'no such server');
    this.state.clock += 1;
    this[this.step.kind]();
    this.state.servers.forEach((server, s) => {
      if (server.role === 'leader' && !this.state.reigns.some((r) => r.term === server.term && r.server === s)) {
        this.state.reigns.push({ term: server.term, server: s });
      }
    });
    return this;
  }

  // Network. Two copies of the same message in flight are one message.

  send(message) {
    let flight = this.state.network.find((other) => same(other.message, message));
    if (!flight) {
      flight = { id: this.state.messages++, sentAt: this.state.clock, message };
      this.state.network.push(flight);
    }
    this.sent.push(flight);
  }

  // Changes of role.

  become(role) {
    Object.assign(this.server, { role, votes: [], matched: this.server.matched.map(() => 0) });
  }

  seeTerm(term) {
    if (term <= this.server.term) return;
    const was = this.server.role;
    Object.assign(this.server, { term, vote: null });
    if (this.applies('step-down')) {
      this.become('follower');
      this.note('sees-term', { term, was });
    } else {
      this.note('sees-term', { term, was, stays: was !== 'follower' });
    }
  }

  quorum(size, rule) {
    return Math.floor(size / 2) + (this.applies(rule) ? 1 : 0);
  }

  countVotes() {
    const electors = members(this.server);
    const votes = this.server.votes.filter((s) => electors.includes(s)).length;
    const needed = this.quorum(electors.length, 'election-majority');
    const won = votes >= needed;
    this.note('counts-votes', { votes, needed, of: electors.length, won });
    if (won) this.become('leader');
  }

  // Commit.

  commitUpTo(commit) {
    const { server } = this;
    if (commit <= server.commit) return;
    const entries = [];
    for (let index = server.commit + 1; index <= commit; index++) {
      const entry = server.log[index - 1];
      entries.push({ index, entry });
      this.state.chosen[index - 1] ??= { entry, term: server.term };
    }
    server.commit = commit;
    this.note('commits', { entries });
  }

  countReplicas() {
    const { server, step } = this;
    const voters = members(server);
    const needed = this.quorum(voters.length, 'commit-majority');
    let commit = server.commit;
    for (let index = server.commit + 1; index <= server.log.length; index++) {
      const holders = voters.filter((s) => s === step.server || server.matched[s] >= index);
      const own = termAt(server.log, index) === server.term;
      if (holders.length >= needed && (own || !this.applies('commit-own-term'))) {
        commit = index;
      } else if (holders.length >= needed) {
        this.note('waits-for-own-term', { index });
      }
    }
    this.commitUpTo(commit);
  }

  // Steps.

  timeout() {
    const { server, step } = this;
    this.require(server.role !== 'leader', 'a leader does not time out');
    this.require(server.term < this.bounds.terms, 'no term left');
    const was = server.role;
    this.become('candidate');
    Object.assign(server, { term: server.term + 1, vote: step.server, votes: [step.server] });
    const to = members(server).filter((s) => s !== step.server);
    this.note('stands', { term: server.term, was, to });
    for (const other of to) {
      this.send({
        type: 'request-vote',
        term: server.term,
        from: step.server,
        to: other,
        lastIndex: server.log.length,
        lastTerm: lastTerm(server.log),
      });
    }
    if (this.quorum(members(server).length, 'election-majority') <= 1) this.countVotes();
  }

  command() {
    this.require(this.server.role === 'leader', 'only a leader takes commands');
    this.spend('commands');
    this.add({ term: this.server.term, client: this.state.used.commands });
  }

  change() {
    const { server, step } = this;
    this.require(server.role === 'leader', 'only a leader changes the membership');
    this.require(step.removed !== step.server, 'a leader does not remove itself');
    this.require(members(server).includes(step.removed), 'already removed');
    const pending = server.log.slice(server.commit).some((entry) => 'remove' in entry);
    this.require(!pending || !this.applies('one-change'), 'the previous change is not committed');
    const established = server.log.slice(0, server.commit).some((entry) => entry.term === server.term);
    this.require(established || !this.applies('change-own-term'), 'nothing committed in this term');
    this.spend('changes');
    this.add({ term: server.term, remove: step.removed });
  }

  add(entry) {
    this.server.log.push(entry);
    this.note('adds', { index: this.server.log.length, entry });
    this.countReplicas();
  }

  append() {
    const { server, step } = this;
    this.require(server.role === 'leader', 'only a leader sends entries');
    this.require(step.to !== step.server && members(server).includes(step.to), 'not a member');
    this.require(step.previous + step.count <= server.log.length, 'the log is shorter than that');
    this.spend('appends');
    const entries = server.log.slice(step.previous, step.previous + step.count);
    this.note('sends', { to: step.to, previous: step.previous, entries, commit: server.commit });
    this.send({
      type: 'append',
      term: server.term,
      from: step.server,
      to: step.to,
      previous: step.previous,
      previousTerm: termAt(server.log, step.previous),
      entries,
      commit: server.commit,
    });
  }

  deliver() {
    const { message, again } = this.step;
    const flight = this.state.network.find((other) => same(other.message, message));
    this.require(flight, 'this message is not in flight');
    this.received = { ...flight, again };
    if (again) this.spend('duplicates');
    else this.state.network = this.state.network.filter((other) => other !== flight);
    this.seeTerm(message.term);
    ({
      'request-vote': () => this.receiveRequestVote(message),
      vote: () => this.receiveVote(message),
      append: () => this.receiveAppend(message),
      ack: () => this.receiveAck(message),
    })[message.type]();
  }

  receiveRequestVote(message) {
    const { server, step } = this;
    if (message.term < server.term) {
      this.note('denies', { to: message.from, reason: 'stale' });
      return;
    }
    const free = server.vote === null || server.vote === message.from;
    const mine = [lastTerm(server.log), server.log.length];
    const theirs = [message.lastTerm, message.lastIndex];
    const behind = theirs[0] < mine[0] || (theirs[0] === mine[0] && theirs[1] < mine[1]);
    if (!free && this.applies('one-vote')) {
      this.note('denies', { to: message.from, reason: 'voted', vote: server.vote });
    } else if (behind && this.applies('up-to-date')) {
      this.note('denies', { to: message.from, reason: 'behind' });
    } else {
      this.note('grants', { to: message.from, previous: free ? null : server.vote, behind });
      server.vote = message.from;
      this.send({ type: 'vote', term: message.term, from: step.server, to: message.from });
    }
  }

  receiveVote(message) {
    const { server } = this;
    if (server.role !== 'candidate' || server.term !== message.term) {
      this.note('ignores-vote', { from: message.from, term: message.term });
      return;
    }
    if (!server.votes.includes(message.from)) server.votes.push(message.from);
    server.votes.sort();
    this.countVotes();
  }

  receiveAppend(message) {
    const { server, step } = this;
    const stale = message.term < server.term;
    if (server.role === 'leader') return this.note('refuses', { reason: 'leads', from: message.from });
    if (stale && this.applies('refuse-stale')) {
      return this.note('refuses', { reason: 'stale', from: message.from, term: message.term });
    }
    if (server.role === 'candidate' && !stale && this.applies('candidate-yields')) {
      this.become('follower');
      this.note('withdraws', { from: message.from });
    }
    const { previous, entries } = message;
    const matches = previous <= server.log.length && termAt(server.log, previous) === message.previousTerm;
    if (!matches && this.applies('check-previous')) {
      return this.note('refuses', { reason: 'previous', from: message.from, previous });
    }

    const start = Math.min(previous, server.log.length);
    const old = clone(server.log);
    const mistaken = [];
    if (!this.applies('keep-matching')) server.log.length = start;
    entries.forEach((entry, k) => {
      const index = start + k + 1;
      if (termAt(server.log, index) === entry.term) {
        const found = server.log[index - 1];
        if (!same(found, entry)) mistaken.push({ index, entry, found });
        return;
      }
      server.log.length = Math.min(server.log.length, index - 1);
      server.log.push(entry);
    });
    const numbered = (log) => log.map((entry, k) => ({ index: k + 1, entry }));
    const missing = (from, other) => numbered(from).filter(({ index, entry }) => !same(other[index - 1], entry));
    this.note('stores', {
      from: message.from,
      stale,
      matches,
      previous,
      received: entries,
      erased: missing(old, server.log),
      stored: missing(server.log, old),
      mistaken,
    });

    const verified = previous + entries.length;
    const reach = this.applies('commit-verified') ? Math.min(verified, server.log.length) : server.log.length;
    this.commitUpTo(Math.min(message.commit, reach));
    this.note('acknowledges', { to: message.from, index: verified });
    this.send({ type: 'ack', term: server.term, from: step.server, to: message.from, matched: verified });
  }

  receiveAck(message) {
    const { server } = this;
    if (server.role !== 'leader' || server.term !== message.term) {
      this.note('ignores-ack', { from: message.from, term: message.term });
      return;
    }
    this.note('learns-progress', { of: message.from, index: message.matched });
    if (message.matched > server.matched[message.from]) {
      server.matched[message.from] = message.matched;
      this.countReplicas();
    }
  }

  // A stale leader or candidate reaches a server that knows a later term.
  refusal() {
    const { server, step } = this;
    const by = this.state.servers[step.by];
    this.require(server.role !== 'follower', 'a follower contacts nobody');
    this.require(members(server).includes(step.by), 'not a member');
    this.require(by.term > server.term, 'nothing to learn');
    this.note('is-refused', { by: step.by, term: by.term });
    this.seeTerm(by.term);
  }

  restart() {
    const { server } = this;
    this.spend('restarts');
    const lost = { vote: null, term: null, log: [] };
    const was = server.role;
    this.become('follower');
    server.commit = 0;
    if (!this.applies('persist-vote')) {
      Object.assign(lost, { vote: server.vote, term: server.term });
      Object.assign(server, { term: 0, vote: null });
    }
    if (!this.applies('persist-log')) {
      lost.log = server.log;
      server.log = [];
    }
    this.note('restarts', { lost, was });
  }
}

export function takeStep(state, step, struck, bounds) {
  return new Turn(state, step, struck, bounds).take();
}

// The guarantees of figure 3, each returning the evidence of its failure or
// null. They look at one step, like their counterparts in the checker.
const GUARANTEES = {
  'election-safety': (_, after) => {
    for (const { term, server } of after.reigns) {
      const other = after.reigns.find((reign) => reign.term === term && reign.server !== server);
      if (other) return { term, servers: [server, other.server] };
    }
    return null;
  },
  'leader-append-only': (before, after) => {
    const server = after.servers.findIndex((now, s) => {
      const then = before.servers[s];
      const reigning = then.role === 'leader' && now.role === 'leader' && then.term === now.term;
      return reigning && !same(now.log.slice(0, then.log.length), then.log);
    });
    return server < 0 ? null : { server };
  },
  'log-matching': (_, { servers }) => {
    for (let a = 0; a < servers.length; a++) {
      for (let b = a + 1; b < servers.length; b++) {
        const [one, two] = [servers[a].log, servers[b].log];
        for (let index = Math.min(one.length, two.length); index > 0; index--) {
          if (one[index - 1].term !== two[index - 1].term) continue;
          const first = one.slice(0, index).findIndex((entry, k) => !same(entry, two[k]));
          if (first >= 0) return { servers: [a, b], index: first + 1, agreed: index };
        }
      }
    }
    return null;
  },
  'leader-completeness': (_, { servers, chosen }) => {
    for (let s = 0; s < servers.length; s++) {
      const { role, term, log } = servers[s];
      if (role !== 'leader') continue;
      for (let k = 0; k < chosen.length; k++) {
        if (chosen[k] && chosen[k].term < term && !same(log[k], chosen[k].entry)) {
          return { server: s, index: k + 1, entry: chosen[k].entry, committedIn: chosen[k].term, found: log[k] ?? null };
        }
      }
    }
    return null;
  },
  'state-machine-safety': (before, after) => {
    for (let s = 0; s < after.servers.length; s++) {
      const now = after.servers[s];
      for (let index = before.servers[s].commit + 1; index <= now.commit; index++) {
        const first = after.chosen[index - 1].entry;
        if (!same(first, now.log[index - 1])) return { server: s, index, first, applied: now.log[index - 1] };
      }
    }
    return null;
  },
};

export function evidence(property, before, after) {
  return GUARANTEES[property](before, after);
}

// The struck rules that would have changed this step had they applied.
function missedRules(state, step, struck, bounds, outcome) {
  return struck.filter((rule) => {
    const others = struck.filter((other) => other !== rule);
    try {
      const proper = takeStep(state, step, others, bounds);
      return !same(proper.state.servers, outcome.state.servers) || !same(proper.sent, outcome.sent);
    } catch {
      return true;
    }
  });
}

function compare(ours, theirs, number) {
  if (!same(ours.servers, theirs.servers) || !same(ours.chosen, theirs.chosen)) {
    throw new Error(`step ${number}: the replayed state differs from the checker's`);
  }
  // The checker forgets useless messages, so its network may be smaller.
  for (const message of theirs.network) {
    if (!ours.network.some((flight) => same(flight.message, message))) {
      throw new Error(`step ${number}: the checker has a message that was never sent`);
    }
  }
}

// Validates a report of the checker and returns one frame per step.
export function replay(report) {
  const { bounds, struck, property, steps } = report;
  let state = initialState(bounds);
  const frames = steps.map(({ step, state: expected }, k) => {
    const turn = takeStep(state, step, struck, bounds);
    compare(turn.state, expected, k + 1);
    const proof = evidence(property, state, turn.state);
    if (Boolean(proof) !== (k === steps.length - 1)) {
      throw new Error(`step ${k + 1}: ${property} ${proof ? 'breaks too early' : 'does not break'}`);
    }
    const frame = {
      number: k + 1,
      step,
      server: step.server,
      before: state,
      after: turn.state,
      sent: turn.sent,
      received: turn.received,
      facts: turn.facts,
      missed: missedRules(state, step, struck, bounds, turn),
      proof,
    };
    state = turn.state;
    return frame;
  });
  return frames;
}
