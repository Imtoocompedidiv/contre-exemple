// Compiles the checker to WebAssembly and gathers the page in site/.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, rmSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const target = 'wasm32-unknown-unknown';

execFileSync('cargo', ['build', '--release', '--package', 'contre-exemple-wasm', '--target', target, '--jobs', '3'], {
  cwd: root,
  stdio: 'inherit',
});
rmSync(new URL('site/', root), { recursive: true, force: true });
cpSync(new URL('web/', root), new URL('site/', root), { recursive: true });
copyFileSync(new URL(`target/${target}/release/contre_exemple_wasm.wasm`, root), new URL('site/checker.wasm', root));
// The bounds that expose each rule, with the lengths known within them.
copyFileSync(new URL('data/rules.json', root), new URL('site/rules.json', root));
