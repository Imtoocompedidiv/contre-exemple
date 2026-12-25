// Runs the checker away from the page, in short slices so that a stop or a new
// search is heard at once.

import { Checker } from './checker.js';

const SLICE = 40; // milliseconds between two looks at the messages
const STATES = 1024; // states expanded between two looks at the clock
const NEWS = 120; // milliseconds between two progress reports

let checker = null;
let current = null;
const turns = new MessageChannel();
turns.port1.onmessage = work;

async function load() {
  const response = await fetch(new URL('checker.wasm', import.meta.url));
  if (!response.ok) throw new Error(`checker.wasm: ${response.status}`);
  return Checker.load(await response.arrayBuffer());
}

self.onmessage = async ({ data }) => {
  if (data.type === 'stop') {
    if (current) current.paused = true;
    return;
  }
  if (data.type === 'resume') {
    if (current?.paused) {
      current.paused = false;
      turns.port2.postMessage(null);
    }
    return;
  }

  const search = { run: data.run, paused: false, time: 0, news: 0, last: null };
  current = search;
  try {
    checker ??= await load();
    if (current !== search) return;
    checker.start(data.config);
    turns.port2.postMessage(null);
  } catch (error) {
    if (current === search) fail(error);
  }
};

function work() {
  const search = current;
  if (!search) return;
  const start = performance.now();
  try {
    let outcome = 'running';
    while (outcome === 'running' && !search.paused && performance.now() - start < SLICE) {
      outcome = checker.advance(STATES);
    }
    search.time += performance.now() - start;
    if (outcome !== 'running' || search.paused) {
      tell(outcome === 'running' ? 'paused' : 'done');
      if (outcome !== 'running') current = null;
      return;
    }
    if (search.time - search.news > NEWS) {
      search.news = search.time;
      tell('progress');
    }
    turns.port2.postMessage(null);
  } catch (error) {
    fail(error);
  }
}

function tell(type) {
  current.last = checker.report();
  self.postMessage({ type, run: current.run, time: current.time, report: current.last });
}

// The module is unusable after a trap, for instance when the browser refuses
// more memory. The last report is still true, so the page can use it.
function fail(error) {
  const { run, time, last } = current;
  self.postMessage({ type: 'failed', run, time, report: last, reason: error.message });
  checker = null;
  current = null;
}
