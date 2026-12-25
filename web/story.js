// Turns the facts noted by the replayer into sentences.
//
// `tell` returns what happens at a step, what each missing rule would have
// changed there, and, at the last step, how the guarantee broke.

import { listed } from './strings.js';
import { members } from './raft.js';

const LETTERS = ['A', 'B', 'C', 'D'];

export const serverName = (s) => `S${s + 1}`;

// Short label of an entry, as drawn in the diagram.
export const entryLabel = (entry) => ('client' in entry ? LETTERS[entry.client - 1] : `−${serverName(entry.remove)}`);

const FR = {
  and: 'et',
  entry: (entry) => ('client' in entry ? LETTERS[entry.client - 1] : `le retrait de ${serverName(entry.remove)}`),
  lines: (first, last) => (first === last ? `la ligne ${first}` : `les lignes ${first} à ${last}`),

  stands: ({ me, term, was, others }) =>
    `${was === 'candidate' ? `${me}, toujours sans majorité,` : `${me} n’entend plus de leader. Il`} ouvre le mandat ${term}, vote pour lui-même et demande leur voix à ${others}.`,
  votesAlone: ({ votes, of }) => `Avec ${votes} voix sur ${of}, il devient aussitôt leader.`,
  receivesRequest: ({ me, from }) => `${me} reçoit la demande de voix de ${from}`,
  sees: ({ term, was, stays, role }) =>
    was === 'follower'
      ? `passe au mandat ${term}`
      : stays
        ? `prend le mandat ${term}, reste ${role}`
        : `découvre le mandat ${term}, redevient suiveur`,
  grants: 'lui donne la sienne',
  denies: {
    stale: 'l’écarte, car elle porte sur un mandat passé',
    voted: ({ vote }) => `la refuse, car il a déjà voté pour ${vote}`,
    behind: ({ from }) => `la refuse, car le journal de ${from} est en retard sur le sien`,
  },
  receivesVote: ({ me, from, term }) => `${me} reçoit la voix de ${from} pour le mandat ${term}`,
  tooLate: 'trop tard pour qu’elle compte',
  wins: ({ votes, of, term }) => `Avec ${votes} voix sur ${of}, il devient leader du mandat ${term}.`,
  waits: ({ votes, of, needed }) => `Il a ${votes} voix sur ${of} et il lui en faut ${needed}.`,
  adds: ({ me, entry, index }) => `Un client confie la commande ${entry} à ${me}, qui l’inscrit à la ligne ${index} de son journal.`,
  removes: ({ me, removed, index, remaining }) =>
    `${me} décide de retirer ${removed} et l’inscrit à la ligne ${index} de son journal. Pour lui, le groupe se réduit aussitôt à ${remaining}.`,
  sends: ({ me, to, entries, where }) => `${me} envoie ${entries} à ${to}, pour ${where}.`,
  sendsNothing: ({ me, to, previous }) =>
    `${me} envoie à ${to} un message sans entrée${previous ? `, valable après la ligne ${previous}` : ''}.`,
  announces: ({ index }) => `Il lui annonce que tout est validé jusqu’à la ligne ${index}.`,
  receivesEntries: ({ me, from, sentAt }) =>
    `${me} reçoit le message ${sentAt ? `envoyé par ${from} à l’étape ${sentAt}` : `de ${from}`}`,
  leads: ({ from }) => `se croit toujours leader et ne tient aucun compte de ${from}`,
  refusesStale: 'le refuse, car il vient d’un mandat passé',
  refusesPrevious: ({ index }) => `le refuse, car il n’a pas la ligne ${index} du leader`,
  withdraws: 'abandonne sa candidature',
  stores: ({ entries, where }) => `inscrit ${entries} à ${where}`,
  hasAlready: 'n’y trouve rien de nouveau',
  mistakes: ({ index, term, entry, found }) =>
    `Il a déjà une entrée du mandat ${term} à la ligne ${index} : il prend ${found} pour ${entry} et n’y touche pas.`,
  erases: ({ entries, where }) => `Cela efface ${entries} à ${where}.`,
  acknowledges: ({ to }) => `Il en accuse réception auprès de ${to}.`,
  receivesAck: ({ me, from, index }) =>
    `${me} reçoit l’accusé de réception de ${from}${index ? `, jusqu’à la ligne ${index}` : ''}`,
  ackTooLate: 'mais ne dirige plus ce mandat',
  // A command is feminine in French, a removal masculine.
  commits: ({ entries, plural, removal }) =>
    `${entries} ${plural ? 'sont' : 'est'} validé${removal ? '' : 'e'}${plural ? 's' : ''}.`,
  commitsAlone: 'Sa propre copie suffit.',
  accepts: ({ entries, plural, removal }) =>
    `Il tient ${entries} pour validé${removal ? '' : 'e'}${plural ? 's' : ''}.`,
  holdsBack: ({ index }) => `Une majorité possède la ligne ${index}, mais l’entrée date d’un mandat antérieur : il attend.`,
  isRefused: ({ me, by, term }) => `${me} s’adresse à ${by}, qui en est déjà au mandat ${term}.`,
  stepsDown: 'Il l’apprend et redevient suiveur.',
  carriesOn: ({ role, term }) => `Il passe au mandat ${term} et reste ${role}.`,
  restarts: ({ me }) => `${me} s’arrête brutalement, puis redémarre.`,
  keepsAll: 'Il retrouve sur son disque son mandat, sa voix et son journal.',
  losesVote: ({ term }) => `Il a oublié le mandat ${term} et la voix qu’il y a donnée.`,
  losesTerm: ({ term }) => `Il a oublié le mandat ${term}.`,
  losesLog: ({ entries }) => `Il a perdu ${entries}.`,
  copyRemains: 'Une copie de ce message reste en route.',

  missed: {
    'one-vote': ({ me, previous }) => `L’article 1 l’interdisait : ${me} avait déjà voté pour ${previous ?? 'lui-même'} dans ce mandat.`,
    'up-to-date': ({ me, from }) => `L’article 2 l’interdisait : le journal de ${from} est en retard sur celui de ${me}.`,
    'election-majority': ({ votes, of }) => `L’article 3 l’interdisait : ${votes} voix sur ${of}, ce n’est pas plus de la moitié.`,
    'step-down': ({ term }) => `L’article 4 l’aurait fait redevenir suiveur en découvrant le mandat ${term}.`,
    'candidate-yields': () => 'L’article 5 lui aurait fait retirer sa candidature.',
    'persist-vote': ({ term, vote }) =>
      vote
        ? `Avec l’article 6, il aurait retrouvé sur son disque le mandat ${term} et sa voix pour ${vote}.`
        : `Avec l’article 6, il aurait retrouvé sur son disque le mandat ${term}.`,
    'persist-log': ({ entries }) => `Avec l’article 7, il aurait retrouvé ${entries} sur son disque.`,
    'refuse-stale': ({ sent, term }) => `L’article 8 lui faisait refuser ce message du mandat ${sent}, puisqu’il en est au mandat ${term}.`,
    'check-previous': ({ index }) => `L’article 9 lui faisait refuser ce message : il n’a pas la ligne ${index} du leader.`,
    'keep-matching': ({ entries }) => `L’article 10 lui faisait garder ${entries}, que ce message ne contredit pas.`,
    'commit-majority': ({ copies, of }) =>
      `L’article 11 l’interdisait : ${copies} ${copies > 1 ? 'serveurs' : 'serveur'} sur ${of}, ce n’est pas plus de la moitié.`,
    'commit-own-term': ({ entry, written, term }) =>
      `L’article 12 l’interdisait : ${entry} date du mandat ${written}, alors que ce leader est celui du mandat ${term}.`,
    'commit-verified': ({ index }) =>
      index
        ? `L’article 13 arrêtait la validation à la ligne ${index}, la dernière que ce message ait vérifiée.`
        : 'L’article 13 l’interdisait : ce message n’a vérifié aucune ligne de son journal.',
    'one-change': ({ entry }) => `L’article 14 lui faisait attendre que ${entry} soit validé.`,
    'change-own-term': ({ term }) => `L’article 15 lui faisait d’abord valider une entrée du mandat ${term}.`,
  },

  broken: {
    'election-safety': ({ term, servers }) => `Le mandat ${term} a deux leaders, ${servers}.`,
    'leader-append-only': ({ server }) => `${server} est leader et vient d’effacer une ligne de son propre journal.`,
    'log-matching': ({ servers, index, agreed }) =>
      agreed === index
        ? `${servers} ont à la ligne ${index} deux entrées différentes du même mandat. Rien ne leur permettra de s’en apercevoir.`
        : `${servers} ont la même entrée à la ligne ${agreed}, mais leurs journaux diffèrent à la ligne ${index}. Rien ne leur permettra de s’en apercevoir.`,
    'leader-completeness': ({ server, entry, index, committedIn, found, removal }) =>
      found
        ? `${server} est leader avec ${found} à la ligne ${index}, où ${entry} avait été validé${removal ? '' : 'e'} au mandat ${committedIn}. Les autres serveurs vont s’aligner sur lui.`
        : `${server} est leader sans ${entry}, pourtant validé${removal ? '' : 'e'} à la ligne ${index} pendant le mandat ${committedIn}. Les autres serveurs vont s’aligner sur lui.`,
    'state-machine-safety': ({ server, applied, index, first, removal }) =>
      `${server} applique ${applied} à la ligne ${index}, où ${first} avait déjà été validé${removal ? '' : 'e'}. Deux serveurs donneront des réponses différentes.`,
  },
  mark: {
    missing: (entry) => `${entry} manque`,
    instead: (found, entry) => `${found} au lieu de ${entry}`,
    twoLeaders: (term) => `deux leaders au mandat ${term}`,
    erased: 'ligne effacée',
    differs: 'journaux différents',
  },
};

const EN = {
  and: 'and',
  entry: (entry) => ('client' in entry ? LETTERS[entry.client - 1] : `the removal of ${serverName(entry.remove)}`),
  lines: (first, last) => (first === last ? `line ${first}` : `lines ${first} to ${last}`),

  stands: ({ me, term, was, others }) =>
    `${was === 'candidate' ? `${me}, still without a majority,` : `${me} no longer hears from a leader. It`} opens term ${term}, votes for itself and asks ${others} for their votes.`,
  votesAlone: ({ votes, of }) => `With ${votes} of ${of} votes, it becomes leader at once.`,
  receivesRequest: ({ me, from }) => `${me} receives ${from}’s request for a vote`,
  sees: ({ term, was, stays, role }) =>
    was === 'follower'
      ? `moves to term ${term}`
      : stays
        ? `takes term ${term}, remains ${role}`
        : `discovers term ${term}, becomes a follower again`,
  grants: 'gives it its own',
  denies: {
    stale: 'discards it, because it belongs to a past term',
    voted: ({ vote }) => `refuses, because it has already voted for ${vote}`,
    behind: ({ from }) => `refuses, because the log of ${from} is behind its own`,
  },
  receivesVote: ({ me, from, term }) => `${me} receives ${from}’s vote for term ${term}`,
  tooLate: 'too late for it to count',
  wins: ({ votes, of, term }) => `With ${votes} of ${of} votes, it becomes leader of term ${term}.`,
  waits: ({ votes, of, needed }) => `It has ${votes} of ${of} votes and needs ${needed}.`,
  adds: ({ me, entry, index }) => `A client hands command ${entry} to ${me}, which writes it at line ${index} of its log.`,
  removes: ({ me, removed, index, remaining }) =>
    `${me} decides to remove ${removed} and writes this at line ${index} of its log. In its eyes, the group shrinks at once to ${remaining}.`,
  sends: ({ me, to, entries, where }) => `${me} sends ${entries} to ${to}, for ${where}.`,
  sendsNothing: ({ me, to, previous }) =>
    `${me} sends ${to} a message with no entry${previous ? `, meant to follow line ${previous}` : ''}.`,
  announces: ({ index }) => `It announces that everything is committed up to line ${index}.`,
  receivesEntries: ({ me, from, sentAt }) =>
    `${me} receives ${sentAt ? `the message sent by ${from} at step ${sentAt}` : `${from}’s message`}`,
  leads: ({ from }) => `still believes it is the leader and takes no notice of ${from}`,
  refusesStale: 'refuses it, because it comes from a past term',
  refusesPrevious: ({ index }) => `refuses it, because it does not hold line ${index} of the leader`,
  withdraws: 'gives up its candidacy',
  stores: ({ entries, where }) => `writes ${entries} at ${where}`,
  hasAlready: 'finds nothing new in it',
  mistakes: ({ index, term, entry, found }) =>
    `It already has an entry of term ${term} at line ${index}, so it takes ${found} for ${entry} and leaves it alone.`,
  erases: ({ entries, where }) => `This deletes ${entries} at ${where}.`,
  acknowledges: ({ to }) => `It sends an acknowledgement to ${to}.`,
  receivesAck: ({ me, from, index }) =>
    `${me} receives the acknowledgement of ${from}${index ? `, up to line ${index}` : ''}`,
  ackTooLate: 'but no longer leads that term',
  commits: ({ entries, plural }) => `${entries} ${plural ? 'are' : 'is'} committed.`,
  commitsAlone: 'Its own copy is enough.',
  accepts: ({ entries }) => `It takes ${entries} as committed.`,
  holdsBack: ({ index }) => `A majority holds line ${index}, but the entry comes from an earlier term, so it waits.`,
  isRefused: ({ me, by, term }) => `${me} contacts ${by}, which is already in term ${term}.`,
  stepsDown: 'It learns of it and becomes a follower again.',
  carriesOn: ({ role, term }) => `It moves to term ${term} and remains ${role}.`,
  restarts: ({ me }) => `${me} crashes, then restarts.`,
  keepsAll: 'It finds its term, its vote and its log on disk.',
  losesVote: ({ term }) => `It has forgotten term ${term} and the vote it gave there.`,
  losesTerm: ({ term }) => `It has forgotten term ${term}.`,
  losesLog: ({ entries }) => `It has lost ${entries}.`,
  copyRemains: 'A copy of this message is still on its way.',

  missed: {
    'one-vote': ({ me, previous }) => `Article 1 forbade it: ${me} had already voted for ${previous ?? 'itself'} in this term.`,
    'up-to-date': ({ me, from }) => `Article 2 forbade it: the log of ${from} is behind that of ${me}.`,
    'election-majority': ({ votes, of }) => `Article 3 forbade it: ${votes} of ${of} votes is not more than half.`,
    'step-down': ({ term }) => `Article 4 would have made it a follower again when it discovered term ${term}.`,
    'candidate-yields': () => 'Article 5 would have made it withdraw.',
    'persist-vote': ({ term, vote }) =>
      vote
        ? `With article 6, it would have found term ${term} and its vote for ${vote} on disk.`
        : `With article 6, it would have found term ${term} on disk.`,
    'persist-log': ({ entries }) => `With article 7, it would have found ${entries} on disk.`,
    'refuse-stale': ({ sent, term }) => `Article 8 made it refuse this message from term ${sent}, since it is in term ${term}.`,
    'check-previous': ({ index }) => `Article 9 made it refuse this message: it does not hold line ${index} of the leader.`,
    'keep-matching': ({ entries }) => `Article 10 made it keep ${entries}, which this message does not contradict.`,
    'commit-majority': ({ copies, of }) => `Article 11 forbade it: ${copies} of ${of} servers is not more than half.`,
    'commit-own-term': ({ entry, written, term }) =>
      `Article 12 forbade it: ${entry} dates from term ${written}, while this leader is that of term ${term}.`,
    'commit-verified': ({ index }) =>
      index
        ? `Article 13 stopped the commit at line ${index}, the last one this message verified.`
        : 'Article 13 forbade it: this message verified no line of its log.',
    'one-change': ({ entry }) => `Article 14 made it wait for ${entry} to be committed.`,
    'change-own-term': ({ term }) => `Article 15 made it first commit an entry of term ${term}.`,
  },

  broken: {
    'election-safety': ({ term, servers }) => `Term ${term} has two leaders, ${servers}.`,
    'leader-append-only': ({ server }) => `${server} is a leader and has just deleted a line of its own log.`,
    'log-matching': ({ servers, index, agreed }) =>
      agreed === index
        ? `${servers} hold two different entries of the same term at line ${index}. Nothing will let them notice.`
        : `${servers} hold the same entry at line ${agreed}, but their logs differ at line ${index}. Nothing will let them notice.`,
    'leader-completeness': ({ server, entry, index, committedIn, found }) =>
      found
        ? `${server} is a leader with ${found} at line ${index}, where ${entry} had been committed in term ${committedIn}. The other servers will follow it.`
        : `${server} is a leader without ${entry}, even though it was committed at line ${index} during term ${committedIn}. The other servers will follow it.`,
    'state-machine-safety': ({ server, applied, index, first }) =>
      `${server} applies ${applied} at line ${index}, where ${first} had already been committed. Two servers will give different answers.`,
  },
  mark: {
    missing: (entry) => `${entry} is missing`,
    instead: (found, entry) => `${found} instead of ${entry}`,
    twoLeaders: (term) => `two leaders in term ${term}`,
    erased: 'line deleted',
    differs: 'logs differ',
  },
};

const LANGUAGES = { fr: FR, en: EN };

const capital = (text) => text[0].toUpperCase() + text.slice(1);

class Narrator {
  constructor(frame, words, roles) {
    this.frame = frame;
    this.words = words;
    this.roles = roles;
    this.me = serverName(frame.server);
    this.now = frame.after.servers[frame.server];
    this.then = frame.before.servers[frame.server];
  }

  fact(name) {
    return this.frame.facts.find(({ fact }) => fact === name);
  }

  list(items) {
    return listed(items, this.words.and);
  }

  entries(numbered) {
    return this.list(numbered.map(({ entry }) => this.words.entry(entry)));
  }

  where(numbered) {
    return this.words.lines(numbered[0].index, numbered.at(-1).index);
  }

  // Joins the parts of a sentence whose subject is the server.
  sentence(...parts) {
    return `${this.list(parts.filter(Boolean))}.`;
  }

  sees() {
    const seen = this.fact('sees-term');
    return seen && this.words.sees({ ...seen, role: this.roles[seen.was] });
  }

  commits() {
    const commit = this.fact('commits');
    if (!commit) return null;
    const { entries } = commit;
    const removal = entries.some(({ entry }) => 'remove' in entry);
    const details = { entries: this.entries(entries), plural: entries.length > 1, removal };
    if (this.now.role !== 'leader') return this.words.accepts(details);
    const alone = this.frame.step.kind !== 'deliver';
    return `${alone ? `${this.words.commitsAlone} ` : ''}${capital(this.words.commits(details))}`;
  }

  timeout() {
    const { words, me } = this;
    const { term, was, to } = this.fact('stands');
    const count = this.fact('counts-votes');
    return [words.stands({ me, term, was, others: this.list(to.map(serverName)) }), count?.won && words.votesAlone(count)];
  }

  command() {
    const { index, entry } = this.fact('adds');
    return [this.words.adds({ me: this.me, index, entry: this.words.entry(entry) }), this.commits()];
  }

  change() {
    const { index, entry } = this.fact('adds');
    const remaining = this.list(members(this.now).map(serverName));
    const removed = serverName(entry.remove);
    return [this.words.removes({ me: this.me, index, removed, remaining }), this.commits()];
  }

  append() {
    const { words, me } = this;
    const { previous, entries, commit, to } = this.fact('sends');
    const numbered = entries.map((entry, k) => ({ index: previous + k + 1, entry }));
    const details = { me, to: serverName(to), previous };
    return [
      entries.length
        ? words.sends({ ...details, entries: this.entries(numbered), where: this.where(numbered) })
        : words.sendsNothing(details),
      commit > 0 && words.announces({ index: commit }),
    ];
  }

  deliver() {
    const { message, again } = this.frame.received;
    const said = {
      'request-vote': () => this.receivesRequest(message),
      vote: () => this.receivesVote(message),
      append: () => this.receivesEntries(message),
      ack: () => this.receivesAck(message),
    }[message.type]();
    return [...said, again && this.words.copyRemains];
  }

  receivesRequest(message) {
    const { words, me } = this;
    const from = serverName(message.from);
    const answers = {
      stale: () => words.denies.stale,
      voted: () => words.denies.voted({ vote: serverName(this.now.vote) }),
      behind: () => words.denies.behind({ from }),
    };
    const denial = this.fact('denies');
    const answer = denial ? answers[denial.reason]() : words.grants;
    return [this.sentence(words.receivesRequest({ me, from }), this.sees(), answer)];
  }

  receivesVote({ from, term }) {
    const { words, me } = this;
    const received = words.receivesVote({ me, from: serverName(from), term });
    const count = this.fact('counts-votes');
    if (!count) return [`${received}, ${words.tooLate}.`];
    return [`${received}.`, count.won ? words.wins({ ...count, term: this.now.term }) : words.waits(count)];
  }

  receivesEntries({ from, previous }) {
    const { words, me } = this;
    // A message that took its time is easier to recognise by its departure.
    const { sentAt } = this.frame.received;
    const late = this.frame.number > sentAt + 1;
    const received = words.receivesEntries({ me, from: serverName(from), sentAt: late && sentAt });
    const refusal = this.fact('refuses');
    if (refusal) {
      const reason = {
        leads: words.leads({ from: serverName(from) }),
        stale: words.refusesStale,
        previous: words.refusesPrevious({ index: previous }),
      }[refusal.reason];
      return [this.sentence(received, this.sees(), this.fact('withdraws') && words.withdraws, reason)];
    }
    const { stored, erased, mistaken } = this.fact('stores');
    const mistakes = mistaken.map(({ index, entry, found }) =>
      words.mistakes({ index, term: entry.term, entry: words.entry(entry), found: words.entry(found) }),
    );
    const outcome = stored.length
      ? words.stores({ entries: this.entries(stored), where: this.where(stored) })
      : mistakes.length === 0 && words.hasAlready;
    return [
      this.sentence(received, this.sees(), this.fact('withdraws') && words.withdraws, outcome),
      ...mistakes,
      erased.length > 0 && words.erases({ entries: this.entries(erased), where: this.where(erased) }),
      this.commits(),
      words.acknowledges({ to: serverName(from) }),
    ];
  }

  receivesAck({ from, matched }) {
    const { words, me } = this;
    const received = words.receivesAck({ me, from: serverName(from), index: matched });
    if (this.fact('ignores-ack')) return [`${received}, ${words.ackTooLate}.`];
    const waiting = this.fact('waits-for-own-term');
    const commit = this.commits();
    return [`${received}.`, commit ?? (waiting && words.holdsBack(waiting))];
  }

  refusal() {
    const { words, me } = this;
    const { by, term } = this.fact('is-refused');
    const { stays, was } = this.fact('sees-term');
    return [
      words.isRefused({ me, by: serverName(by), term }),
      stays ? words.carriesOn({ role: this.roles[was], term }) : words.stepsDown,
    ];
  }

  restart() {
    const { words, me } = this;
    const { lost } = this.fact('restarts');
    const { log, term, vote } = lost;
    const entries = this.list(log.map(words.entry));
    return [
      words.restarts({ me }),
      term > 0 && (vote === null ? words.losesTerm({ term }) : words.losesVote({ term })),
      log.length > 0 && words.losesLog({ entries }),
      !term && !log.length && words.keepsAll,
    ];
  }

  // What a struck rule would have changed at this step.
  missed(rule) {
    const { words, me, now, then } = this;
    const { received } = this.frame;
    const grant = this.fact('grants');
    const count = this.fact('counts-votes');
    const lost = this.fact('restarts')?.lost;
    const commit = this.fact('commits');
    const details = {
      'one-vote': () => ({ me, previous: grant.previous === this.frame.server ? null : serverName(grant.previous) }),
      'up-to-date': () => ({ me, from: serverName(grant.to) }),
      'election-majority': () => count,
      'step-down': () => ({ term: now.term }),
      'candidate-yields': () => ({}),
      'persist-vote': () => ({ term: lost.term, vote: lost.vote === null ? null : serverName(lost.vote) }),
      'persist-log': () => ({ entries: this.list(lost.log.map(words.entry)) }),
      'refuse-stale': () => ({ sent: received.message.term, term: now.term }),
      'check-previous': () => ({ index: received.message.previous }),
      'keep-matching': () => ({ entries: this.entries(this.fact('stores').erased) }),
      'commit-majority': () => {
        const { index } = commit.entries.at(-1);
        const voters = members(now);
        const copies = voters.filter((s) => s === this.frame.server || now.matched[s] >= index).length;
        return { copies, of: voters.length };
      },
      'commit-own-term': () => {
        const old = commit.entries.find(({ entry }) => entry.term < now.term);
        return { entry: words.entry(old.entry), written: old.entry.term, term: now.term };
      },
      'commit-verified': () => ({ index: received.message.previous + received.message.entries.length }),
      'one-change': () => {
        const pending = then.log.slice(then.commit).find((entry) => 'remove' in entry);
        return { entry: words.entry(pending) };
      },
      'change-own-term': () => ({ term: now.term }),
    }[rule]();
    return words.missed[rule](details);
  }

  broken(property) {
    const { proof } = this.frame;
    const { words } = this;
    const name = (entry) => entry && words.entry(entry);
    return words.broken[property]({
      ...proof,
      server: serverName(proof.server ?? 0),
      servers: this.list((proof.servers ?? []).map(serverName)),
      entry: name(proof.entry),
      found: name(proof.found),
      first: name(proof.first),
      applied: name(proof.applied),
      removal: 'remove' in (proof.entry ?? proof.first ?? {}),
    });
  }
}

export function tell(frame, property, language, roles) {
  const words = LANGUAGES[language];
  const narrator = new Narrator(frame, words, roles);
  return {
    happened: narrator[frame.step.kind]().filter(Boolean).join(' '),
    missed: frame.missed.map((rule) => ({ rule, text: narrator.missed(rule) })),
    broken: frame.proof ? narrator.broken(property) : null,
  };
}

// The few words written in red next to the contradiction in the diagram.
export function mark(proof, property, language) {
  const { mark: words } = LANGUAGES[language];
  switch (property) {
    case 'election-safety':
      return words.twoLeaders(proof.term);
    case 'leader-append-only':
      return words.erased;
    case 'log-matching':
      return words.differs;
    case 'leader-completeness':
      return proof.found
        ? words.instead(entryLabel(proof.found), entryLabel(proof.entry))
        : words.missing(entryLabel(proof.entry));
    default:
      return words.instead(entryLabel(proof.applied), entryLabel(proof.first));
  }
}
