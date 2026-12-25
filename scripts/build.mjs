// Compiles the checker to WebAssembly and gathers the page in site/.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

import { Checker } from '../web/checker.js';

const root = new URL('../', import.meta.url);
const target = 'wasm32-unknown-unknown';

execFileSync('cargo', ['build', '--release', '--package', 'contre-exemple-wasm', '--target', target, '--jobs', '3'], {
  cwd: root,
  stdio: 'inherit',
});
rmSync(new URL('site/', root), { recursive: true, force: true });
cpSync(new URL('web/', root), new URL('site/', root), { recursive: true });
copyFileSync(new URL(`target/${target}/release/contre_exemple_wasm.wasm`, root), new URL('site/checker.wasm', root));

// The page needs the preset bounds before the checker is loaded.
const checker = await Checker.load(readFileSync(new URL('site/checker.wasm', root)));
const { rules, intact } = checker.regulation;
const presets = { rules: Object.fromEntries(rules.map(({ name, bounds }) => [name, bounds])), intact };
writeFileSync(new URL('site/presets.json', root), JSON.stringify(presets));
