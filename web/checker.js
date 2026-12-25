// Binding to the WebAssembly build of the checker, shared by the web worker
// and the Node tests.

export const BOUNDS = ['servers', 'terms', 'commands', 'changes', 'appends', 'restarts', 'duplicates'];

// Bit masks understood by the checker, in the order of Property::ALL.
export const PROPERTIES = [
  'election-safety',
  'leader-append-only',
  'log-matching',
  'leader-completeness',
  'state-machine-safety',
];

export function goalMask(goal) {
  if (goal === 'none') return 0;
  if (goal === 'all') return 0b11111;
  if (goal === 'data') return 0b11000;
  return 1 << PROPERTIES.indexOf(goal);
}

const OUTCOMES = ['running', 'holds', 'broken', 'unfinished'];

export class Checker {
  static async load(bytes) {
    const { instance } = await WebAssembly.instantiate(bytes);
    return new Checker(instance.exports);
  }

  constructor(exports) {
    this.exports = exports;
    exports.write_regulation();
    this.regulation = JSON.parse(this.#text());
    this.names = this.regulation.rules.map((rule) => rule.name);
  }

  #text() {
    const start = this.exports.text_pointer();
    const bytes = new Uint8Array(this.exports.memory.buffer, start, this.exports.text_length());
    return new TextDecoder().decode(bytes);
  }

  // `struck` lists rule names and `bounds` has one number per name in BOUNDS.
  start({ bounds, struck, goal = 'data', megabytes = 600 }) {
    const mask = struck.reduce((bits, name) => bits | (1 << this.names.indexOf(name)), 0);
    const numbers = BOUNDS.map((name) => bounds[name]);
    if (!this.exports.start(...numbers, mask, goalMask(goal), megabytes)) {
      throw new RangeError(this.#text());
    }
  }

  // Expands up to `count` states and says where the search stands.
  advance(count) {
    return OUTCOMES[this.exports.advance(count)];
  }

  report() {
    this.exports.write_report();
    return JSON.parse(this.#text());
  }

  // Runs a whole search. Only for callers that may block.
  check(config) {
    this.start(config);
    while (this.advance(1 << 16) === 'running');
    return this.report();
  }
}
