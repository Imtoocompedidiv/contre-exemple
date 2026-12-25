// Runs the WebAssembly build on every rule, replays each scenario with the
// independent implementation and compares the reports with the native build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Checker, PROPERTIES } from '../web/checker.js';
import { replay, takeStep, initialState } from '../web/raft.js';
import { mark, tell } from '../web/story.js';
import { STRINGS } from '../web/strings.js';

const root = new URL('../', import.meta.url);
const checker = await Checker.load(readFileSync(new URL('site/checker.wasm', root)));
const suffix = process.platform === 'win32' ? '.exe' : '';
const binary = fileURLToPath(new URL(`target/release/contre-exemple${suffix}`, root));

function native(rule, goal) {
  const options = ['check', '--json', '--goal', goal, ...(rule ? ['--strike', rule] : [])];
  return JSON.parse(execFileSync(binary, options, { encoding: 'utf8', maxBuffer: 1 << 26 }));
}

// Pointers are narrower in WebAssembly, so memory figures may differ.
const withoutBytes = (report) => ({ ...report, progress: { ...report.progress, bytes: 0 } });

const { rules, intact } = checker.regulation;

test('the full protocol holds, natively and in WebAssembly', () => {
  const report = checker.check({ bounds: intact, struck: [] });
  assert.equal(report.outcome, 'holds');
  assert.deepEqual(withoutBytes(report), withoutBytes(native(null, 'data')));
});

for (const { name, bounds } of rules) {
  test(`without ${name}, both builds agree and the scenario survives a replay`, () => {
    for (const goal of ['data', 'all']) {
      const report = checker.check({ bounds, struck: [name], goal });
      assert.deepEqual(withoutBytes(report), withoutBytes(native(name, goal)));
      if (report.outcome === 'broken') {
        const frames = replay(report);
        assert.equal(frames.length, report.length);
        assert.ok(frames.some((frame) => frame.missed.includes(name)), 'the struck rule never mattered');
      } else {
        assert.equal(report.outcome, 'holds');
      }
    }
  });
}

test('each property alone gives scenarios that replay and can be told', () => {
  for (const { name, bounds } of rules) {
    for (const goal of PROPERTIES) {
      const report = checker.check({ bounds, struck: [name], goal });
      if (report.outcome !== 'broken') continue;
      const frames = replay(report);
      assert.equal(frames.length, report.length);
      for (const language of ['fr', 'en']) {
        const told = frames.map((frame) => tell(frame, report.property, language, STRINGS[language].roles));
        const words = told.flatMap(({ happened, missed, broken }) => [happened, broken ?? '', ...missed.map(({ text }) => text)]);
        words.push(mark(frames.at(-1).proof, report.property, language));
        assert.doesNotMatch(words.join(' '), /undefined|null|NaN|S0/, `${name}, ${goal}, ${language}`);
      }
    }
  }
});

test('two rules struck together also replay', () => {
  for (const struck of [['one-vote', 'persist-log'], ['check-previous', 'commit-verified'], ['step-down', 'refuse-stale']]) {
    const bounds = widest(struck.map((name) => rules.find((rule) => rule.name === name).bounds));
    const report = checker.check({ bounds, struck });
    assert.equal(report.outcome, 'broken');
    replay(report);
  }
});

function widest(all) {
  return Object.fromEntries(Object.keys(all[0]).map((key) => [key, Math.max(...all.map((bounds) => bounds[key]))]));
}

// The replayer is only worth something if it can say no.
test('the replayer rejects altered scenarios', () => {
  const { bounds } = rules.find((rule) => rule.name === 'up-to-date');
  const fresh = () => checker.check({ bounds, struck: ['up-to-date'] });

  const honest = fresh();
  honest.struck = [];
  assert.throws(() => replay(honest), /differs|not in flight/);

  const skipped = fresh();
  skipped.steps.splice(3, 1);
  assert.throws(() => replay(skipped));

  const doctored = fresh();
  doctored.steps[5].state.servers[2].log = [];
  assert.throws(() => replay(doctored), /differs/);

  const cut = fresh();
  cut.steps.pop();
  assert.throws(() => replay(cut), /does not break/);

  const mislabelled = fresh();
  mislabelled.property = 'election-safety';
  assert.throws(() => replay(mislabelled), /does not break/);
});

test('the replayer refuses steps that the bounds or the protocol forbid', () => {
  const bounds = { ...intact, terms: 1 };
  const start = initialState(bounds);
  assert.throws(() => takeStep(start, { kind: 'command', server: 0 }, [], bounds), /only a leader/);
  const { state } = takeStep(start, { kind: 'timeout', server: 0 }, [], bounds);
  assert.throws(() => takeStep(state, { kind: 'timeout', server: 0 }, [], bounds), /no term left/);
});

test('refused bounds come with an explanation', () => {
  assert.throws(() => checker.start({ bounds: { ...intact, servers: 9 }, struck: [] }), /servers must be between/);
});
