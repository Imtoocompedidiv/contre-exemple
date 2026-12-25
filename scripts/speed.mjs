// Measures how fast the native and WebAssembly builds explore the full protocol
// within the bounds of the page, and prints the best of three runs. With --write,
// also records them in data/speed.json, one record per machine.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';

import { Checker } from '../web/checker.js';

const root = new URL('../', import.meta.url);
const suffix = process.platform === 'win32' ? '.exe' : '';
const binary = fileURLToPath(new URL(`target/release/contre-exemple${suffix}`, root));

function best(run) {
  const runs = Array.from({ length: 3 }, () => {
    const start = performance.now();
    const { states, transitions, bytes } = run().progress;
    return { states, transitions, bytes, seconds: (performance.now() - start) / 1000 };
  });
  return runs.reduce((a, b) => (a.seconds < b.seconds ? a : b));
}

const native = best(() => JSON.parse(execFileSync(binary, ['check', '--json'], { encoding: 'utf8', maxBuffer: 1 << 26 })));
const checker = await Checker.load(readFileSync(new URL('site/checker.wasm', root)));
const wasm = best(() => checker.check({ bounds: checker.regulation.intact, struck: [] }));

const machine = cpus()[0].model.trim();
for (const [name, { states, transitions, bytes, seconds }] of Object.entries({ native, wasm })) {
  const rate = Math.round(states / seconds / 1000);
  console.log(
    `${name.padEnd(6)} ${states} states, ${transitions} transitions, ${seconds.toFixed(2)} s, ` +
      `${rate} thousand states a second, ${Math.round(bytes / 1048576)} MiB (${machine})`,
  );
}
if (process.argv.includes('--write')) {
  const path = new URL('data/speed.json', root);
  const others = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).filter((record) => record.machine !== machine) : [];
  const records = [...others, { machine, platform: process.platform, native, wasm }];
  writeFileSync(path, `${JSON.stringify(records, null, 1)}\n`);
}
