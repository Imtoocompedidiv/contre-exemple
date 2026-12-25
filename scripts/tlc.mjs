// Runs TLC, the model checker of the TLA+ project, on tla/Raft.tla and compares
// its counts with those of this repository's checker.
//
//   node scripts/tlc.mjs                 every case but the large ones
//   node scripts/tlc.mjs --large         every case
//   node scripts/tlc.mjs --only <text>   cases whose name contains the text
//   node scripts/tlc.mjs --write         also save the results in data/tlc.json
//
// JAVA_HEAP (default 1g) and TLC_WORKERS (default 1) tune the runs. Searches for
// a shortest scenario always use one worker: TLC only guarantees a minimal
// length in that case.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const RELEASE = {
  version: '1.7.4',
  url: 'https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar',
  sha256: '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88',
};
const suffix = process.platform === 'win32' ? '.exe' : '';
const binary = join(root, 'target', 'release', `contre-exemple${suffix}`);

const options = process.argv.slice(2);
const only = options.includes('--only') ? options[options.indexOf('--only') + 1] : null;

async function fetchJar() {
  const path = join(root, 'tla', '.cache', `tla2tools-${RELEASE.version}.jar`);
  if (!existsSync(path)) {
    const response = await fetch(RELEASE.url);
    if (!response.ok) throw new Error(`${RELEASE.url}: ${response.status}`);
    mkdirSync(join(root, 'tla', '.cache'), { recursive: true });
    writeFileSync(path, Buffer.from(await response.arrayBuffer()));
  }
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
  if (digest !== RELEASE.sha256) throw new Error(`unexpected checksum for ${path}: ${digest}`);
  return path;
}

const BOUNDS = {
  servers: null,
  terms: 'MaxTerm',
  commands: 'MaxCommands',
  changes: 'MaxChanges',
  appends: 'MaxAppends',
  restarts: 'MaxRestarts',
  duplicates: 'MaxDuplicates',
};

// Invariants and step properties under the names they have in Raft.tla.
const CHECKED = {
  none: [],
  data: ['LeaderCompleteness', 'StateMachineSafety'],
  all: ['ElectionSafety', 'LeaderAppendOnly', 'LogMatching', 'LeaderCompleteness', 'StateMachineSafety'],
};
const ON_STEPS = new Set(['LeaderAppendOnly', 'StateMachineSafety']);

function configuration({ strike, bounds, goal, sweep, symmetry }) {
  const servers = Array.from({ length: bounds.servers }, (_, s) => `s${s + 1}`);
  const constants = Object.entries(BOUNDS)
    .filter(([, constant]) => constant)
    .map(([name, constant]) => `  ${constant} = ${bounds[name]}`);
  const named = (keep) => CHECKED[goal].filter(keep);
  const section = (keyword, names) => (names.length ? [`${keyword} ${names.join(' ')}`] : []);
  return [
    'SPECIFICATION Spec',
    'CONSTANTS',
    `  Server = {${servers.join(', ')}}`,
    '  Nobody = Nobody',
    ...constants,
    `  Struck = {${strike.map((rule) => `"${rule}"`).join(', ')}}`,
    `  Sweep = ${sweep ? 'TRUE' : 'FALSE'}`,
    ...(symmetry ? ['SYMMETRY Symmetry'] : []),
    ...section('INVARIANTS', named((name) => !ON_STEPS.has(name))),
    ...section('PROPERTIES', named((name) => ON_STEPS.has(name))),
    '',
  ].join('\n');
}

function runTlc(jar, test) {
  const folder = mkdtempSync(join(tmpdir(), 'tlc-'));
  copyFileSync(join(root, 'tla', 'Raft.tla'), join(folder, 'Raft.tla'));
  writeFileSync(join(folder, 'Raft.cfg'), configuration(test));
  const workers = test.looksFor === 'scenario' ? '1' : (process.env.TLC_WORKERS ?? '1');
  const flags = [`-Xmx${process.env.JAVA_HEAP ?? '1g'}`, '-XX:+UseParallelGC', '-cp', jar, 'tlc2.TLC'];
  const { stdout } = spawnSync('java', [...flags, '-workers', workers, '-deadlock', 'Raft'], {
    cwd: folder,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  rmSync(folder, { recursive: true, force: true });

  const number = (text) => Number(text.replace(/\D/g, ''));
  const totals = [...stdout.matchAll(/^(.+) states generated, (.+) distinct states found/gm)].at(-1);
  const steps = [...stdout.matchAll(/^State (\d+): /gm)].at(-1);
  const violated = stdout.match(/(?:Invariant|Action property) (\w+) is violated/);
  const depth = stdout.match(/depth of the complete state graph search is (\d+)/);
  if (!totals || (test.looksFor === 'scenario') !== Boolean(violated)) {
    throw new Error(`TLC did not answer as expected on "${test.name}":\n${stdout.slice(-3000)}`);
  }
  return violated
    ? { length: Number(steps[1]) - 1, property: violated[1] }
    : {
        states: number(totals[2]),
        // TLC counts the initial state among the generated ones, and starts
        // counting depth at one.
        transitions: number(totals[1]) - 1,
        depth: number(depth[1]) - 1,
      };
}

function runOurs({ strike, bounds, goal, sweep, symmetry, looksFor }) {
  const flags = Object.entries(bounds).flatMap(([name, value]) => [`--${name}`, String(value)]);
  if (strike.length) flags.push('--strike', strike.join(','));
  if (!sweep) flags.push('--no-sweep');
  if (!symmetry) flags.push('--no-symmetry');
  const text = execFileSync(binary, ['check', '--json', '--goal', goal, ...flags], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  const report = JSON.parse(text);
  if (looksFor === 'scenario') return { length: report.length, property: report.property };
  const { states, transitions, depth } = report.progress;
  return { states, transitions, depth };
}

const camel = (name) => name.replace(/(?:^|-)(\w)/g, (_, letter) => letter.toUpperCase());

const jar = await fetchJar();
const { cases } = JSON.parse(readFileSync(join(root, 'tla', 'cases.json'), 'utf8'));
const results = [];
let failures = 0;

for (const test of cases) {
  if (only ? !test.name.includes(only) : test.large && !options.includes('--large')) continue;
  const start = performance.now();
  const theirs = runTlc(jar, test);
  const seconds = Math.round((performance.now() - start) / 100) / 10;
  const ours = runOurs(test);
  if (ours.property) ours.property = camel(ours.property);
  // Several properties may break at the same step; the two checkers need not
  // name the same one.
  const agree = Object.keys(ours).every((key) => key === 'property' || ours[key] === theirs[key]);
  if (!agree) failures += 1;
  results.push({ ...test, ours, tlc: theirs, agree, seconds });
  const show = (figures) => Object.values(figures).join(' / ');
  console.log(`${agree ? 'same' : 'DIFFERENT'}  ${test.name}: ${show(ours)} against ${show(theirs)} (${seconds} s)`);
}

if (options.includes('--write')) {
  mkdirSync(join(root, 'data'), { recursive: true });
  const machine = `${cpus()[0].model.trim()}, ${process.platform}`;
  writeFileSync(join(root, 'data', 'tlc.json'), `${JSON.stringify({ tlc: RELEASE, machine, results }, null, 1)}\n`);
}
console.log(`${results.length - failures} of ${results.length} cases agree`);
process.exit(failures ? 1 : 0);
