// Writes the tables of README.md and README.fr.md from the files in data/. Each
// table sits between two comments bearing its name. With --check, only verifies
// that they are up to date.
import { readFileSync, writeFileSync } from 'node:fs';

import { BOUNDS, PROPERTIES } from '../web/checker.js';
import { STRINGS, listed } from '../web/strings.js';

const root = new URL('../', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const rules = read('data/rules.json');
const tlc = read('data/tlc.json');
const speed = read('data/speed.json');

const WORDS = {
  en: {
    rules: ['', 'Rule struck out', 'Shortest scenario', 'States visited', 'TLC', 'Within'],
    steps: (n) => (n ? `${n} steps` : 'none'),
    without: (n) => `without article ${n}`,
    guarantees: ['', 'Election Safety', 'Leader Append-Only', 'Log Matching', 'Leader Completeness', 'State Machine Safety'],
    none: 'none',
    every: 'with every article',
    whole: ['Case', 'Distinct states', 'Transitions', 'Depth', 'TLC'],
    same: 'same',
    speed: ['Machine', 'Build', 'Time', 'Distinct states per second', 'Transitions per second', 'Memory'],
    builds: { native: 'native', wasm: 'WebAssembly in Node' },
  },
  fr: {
    rules: ['', 'Règle barrée', 'Scénario le plus court', 'États parcourus', 'TLC', 'Dans la limite de'],
    steps: (n) => (n ? `${n} étapes` : 'aucun'),
    without: (n) => `sans l’article ${n}`,
    guarantees: ['', 'Election Safety', 'Leader Append-Only', 'Log Matching', 'Leader Completeness', 'State Machine Safety'],
    none: 'aucune',
    every: 'avec tous les articles',
    whole: ['Cas', 'États distincts', 'Transitions', 'Profondeur', 'TLC'],
    same: 'identique',
    speed: ['Machine', 'Version', 'Temps', 'États distincts par seconde', 'Transitions par seconde', 'Mémoire'],
    builds: { native: 'native', wasm: 'WebAssembly dans Node' },
  },
};

const NAMES_FR = {
  'all rules, no reduction': 'toutes les règles, sans réduction',
  'all rules, a crash and a duplicate': 'toutes les règles, une panne et un doublon',
  'all rules, three terms': 'toutes les règles, trois mandats',
  'all rules, four servers': 'toutes les règles, quatre serveurs',
  'all rules, two removals': 'toutes les règles, deux retraits',
  'all rules, two commands and two sendings': 'toutes les règles, deux commandes et deux envois',
  'all rules, bounds of the page': 'toutes les règles, bornes de la page',
};

function table(head, rows, right = []) {
  const line = (cells) => `| ${cells.join(' | ')} |`;
  return [line(head), line(head.map((_, k) => (right.includes(k) ? '---:' : '---'))), ...rows.map(line)].join('\n');
}

function tables(language) {
  const words = WORDS[language];
  const texts = STRINGS[language];
  const number = (value) => value.toLocaleString(texts.locale).replace(/\u202f/g, '\u00a0');
  const order = rules.map(({ struck }) => struck).filter(Boolean);
  const article = (rule) => order.indexOf(rule) + 1;
  const limits = (bounds) =>
    listed(
      BOUNDS.filter((name) => bounds[name]).map((name) => `${bounds[name]} ${texts.boundCounts[name][bounds[name] > 1 ? 1 : 0]}`),
      texts.and,
    );
  const label = (rule) => (rule ? words.without(article(rule)) : words.every);

  const seconds = (value) => `${value.toLocaleString(texts.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}\u00a0s`;
  const rate = (count, time) => number(Math.round(count / time / 1000) * 1000);
  const verdict = ({ agree }) => {
    if (!agree) throw new Error('data/tlc.json holds a disagreement');
    return words.same;
  };
  // The case that TLC ran with the rule and the bounds of a row of the table.
  const counterpart = ({ struck, bounds, length }) =>
    tlc.results.find(
      (test) =>
        test.looksFor === (length ? 'scenario' : 'states') &&
        (test.strike[0] ?? null) === struck &&
        BOUNDS.every((name) => test.bounds[name] === bounds[name]),
    );
  const name = (test) => (test.strike.length ? label(test.strike[0]) : language === 'fr' ? NAMES_FR[test.name] : test.name);

  return {
    rules: table(
      words.rules,
      rules.map(({ struck, length, states, bounds }) => [
        struck ? article(struck) : '',
        struck ? texts.rules[struck] : words.none,
        words.steps(length),
        number(states),
        verdict(counterpart({ struck, bounds, length })),
        limits(bounds),
      ]),
      [3],
    ),
    guarantees: table(
      words.guarantees,
      rules.map(({ struck, properties }) => [label(struck), ...PROPERTIES.map((property) => properties[property] ?? '')]),
      [1, 2, 3, 4, 5],
    ),
    tlc: table(
      words.whole,
      tlc.results
        .filter(({ looksFor, goal }) => looksFor === 'states' && goal !== 'data')
        .map((test) => [name(test), number(test.ours.states), number(test.ours.transitions), test.ours.depth, verdict(test)]),
      [1, 2, 3],
    ),
    speed: table(
      words.speed,
      speed.flatMap((record) =>
        ['native', 'wasm'].map((build) => {
          const { states, transitions, bytes, seconds: time } = record[build];
          const memory = `${number(Math.round(bytes / 1048576))} ${language === 'fr' ? 'Mio' : 'MiB'}`;
          const machine = record.machine.replace(/\((R|TM)\)/g, '').replace(/\s+/g, ' ');
          return [machine, words.builds[build], seconds(time), rate(states, time), rate(transitions, time), memory];
        }),
      ),
      [2, 3, 4, 5],
    ),
  };
}

let stale = 0;
for (const [file, language] of [['README.md', 'en'], ['README.fr.md', 'fr']]) {
  const path = new URL(file, root);
  const before = readFileSync(path, 'utf8');
  let text = before;
  for (const [name, content] of Object.entries(tables(language))) {
    const section = new RegExp(`(<!-- ${name} -->\n)[^]*?(<!-- end of ${name} -->)`);
    if (!section.test(text)) throw new Error(`${file} has no place for the table "${name}"`);
    text = text.replace(section, (_, start, end) => `${start}${content}\n${end}`);
  }
  if (text === before) continue;
  stale += 1;
  if (process.argv.includes('--check')) console.error(`${file} does not match data/. Run node scripts/readme.mjs.`);
  else writeFileSync(path, text);
}
if (process.argv.includes('--check') && stale) process.exit(1);
