// The space-time diagram. Time runs along one axis, one column per step, and
// each server has a lane across it: a rail whose stroke shows its role and, next
// to the rail, one track per line of its log. Messages are slanted strokes from
// lane to lane.
//
// Everything is placed in (along, across) coordinates. Wide screens lay time out
// horizontally and narrow ones vertically, with the same drawing code.

import { entryLabel, serverName } from './story.js';

const SVG = 'http://www.w3.org/2000/svg';

function element(name, attributes = {}, ...children) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== null && value !== undefined && value !== false) node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Consecutive instants with the same value, as { from, to, value }. Instant k
// is the state after step k.
function runs(values) {
  const found = [];
  values.forEach((value, k) => {
    const last = found.at(-1);
    if (last && same(last.value, value)) last.to = k + 1;
    else found.push({ from: k, to: k + 1, value });
  });
  return found;
}

function readFrames(frames) {
  const states = [frames[0].before, ...frames.map((frame) => frame.after)];
  const servers = states[0].servers.map((_, s) => s);
  const lines = Math.max(1, ...states.flatMap((state) => state.servers.map(({ log }) => log.length)));

  const messages = new Map();
  for (const frame of frames) {
    for (const { id, message, sentAt } of frame.sent) {
      if (!messages.has(id)) messages.set(id, { message, sentAt, arrivals: [] });
    }
    if (frame.received) messages.get(frame.received.id).arrivals.push(frame.number);
  }

  return {
    servers,
    lines,
    steps: frames.length,
    roles: servers.map((s) => runs(states.map((state) => state.servers[s].role))),
    terms: servers.map((s) => runs(states.map((state) => state.servers[s].term))),
    tracks: servers.map((s) =>
      Array.from({ length: lines }, (_, k) =>
        runs(
          states.map(({ servers: all }) => {
            const entry = all[s].log[k];
            return entry ? { entry, committed: all[s].commit > k } : null;
          }),
        ),
      ),
    ),
    messages: [...messages.values()],
    restarts: frames.filter(({ step }) => step.kind === 'restart').map(({ number, server }) => ({ at: number, server })),
    missed: frames.filter(({ missed }) => missed.length).map(({ number, missed }) => ({ at: number, rules: missed })),
  };
}

const TRACK = 16;
const BAR = 13;
// Horizontal layout: room for the names, room for the note, narrowest step.
const [EDGE, TAIL, NARROWEST] = [46, 146, 28];
// How far the rails go on after the last step.
const PAST = 24;

// Sizes along the time axis (edge, step, tail) and across it (lead, then one
// lane per server: some room, the rail, more room, the tracks).
function measure({ servers, lines, steps }, vertical, width) {
  const [before, after] = vertical ? [16, 13] : [14, 11];
  const depth = before + after + lines * TRACK;
  const lead = vertical ? 34 : 30;
  if (vertical) {
    const lane = Math.max(depth + 10, (width - lead - 4) / servers.length);
    return { before, after, lead, lane, edge: 34, step: 46, tail: 66, breadth: lead + lane * servers.length };
  }
  const lane = Math.max(depth + 30, 102);
  const step = Math.min(120, (width - EDGE - TAIL) / steps);
  return { before, after, lead, lane, edge: EDGE, step, tail: TAIL, breadth: lead + lane * servers.length };
}

export class Diagram {
  // `texts` holds the translated labels and `onStep` is called with the step
  // under the pointer.
  constructor(host, { texts, onStep }) {
    this.host = host;
    this.texts = texts;
    this.onStep = onStep;
  }

  // Time runs downwards when the steps would not fit side by side.
  draw(frames, { note, proof, property, width }) {
    this.frames = frames;
    this.data = readFrames(frames);
    const vertical = width < EDGE + frames.length * NARROWEST + TAIL;
    this.vertical = vertical;
    this.size = measure(this.data, vertical, width);
    const { edge, step, tail, breadth } = this.size;
    this.length = edge + this.data.steps * step + tail;
    const { length } = this;
    const [w, h] = vertical ? [breadth, length] : [length, breadth];

    this.layers = Object.fromEntries(
      ['grid', 'tracks', 'rails', 'halos', 'strokes', 'heads', 'labels', 'veil', 'marks', 'cursor'].map((name) => [
        name,
        element('g', { class: name }),
      ]),
    );
    this.svg = element(
      'svg',
      { viewBox: `0 0 ${w} ${h}`, width: w, height: h, 'aria-hidden': 'true', class: vertical ? 'vertical' : 'horizontal' },
      ...Object.values(this.layers),
    );
    this.moving = [];

    this.drawGrid();
    this.data.servers.forEach((s) => this.drawServer(s));
    this.data.messages.forEach((flight) => this.drawMessage(flight));
    this.data.restarts.forEach((restart) => this.drawRestart(restart));
    this.drawProof(proof, property, note);
    this.drawCursor();

    this.host.replaceChildren(this.svg);
    this.svg.addEventListener('pointerdown', (event) => this.follow(event));
    this.svg.addEventListener('pointermove', (event) => {
      if (event.buttons & 1 && event.pointerType === 'mouse') this.follow(event);
    });
  }

  // Coordinates.

  along(instant) {
    return this.size.edge + instant * this.size.step;
  }

  // Position across the diagram, `offset` away from the rail of a server.
  across(server, offset = 0) {
    const { lead, lane, before } = this.size;
    return lead + server * lane + before + offset;
  }

  track(server, line) {
    return this.across(server, this.size.after + line * TRACK + BAR / 2);
  }

  point(along, across) {
    return this.vertical ? [across, along] : [along, across];
  }

  path(...points) {
    return points.map(([a, b], k) => `${k ? 'L' : 'M'}${this.point(a, b).map((n) => n.toFixed(1)).join(' ')}`).join('');
  }

  add(layer, name, attributes, ...children) {
    const node = element(name, attributes, ...children);
    this.layers[layer].append(node);
    return node;
  }

  text(layer, along, across, content, attributes = {}) {
    const [x, y] = this.point(along, across);
    return this.add(layer, 'text', { x: x.toFixed(1), y: y.toFixed(1), ...attributes }, content);
  }

  // Parts.

  drawGrid() {
    const { steps, servers, missed } = this.data;
    const first = this.vertical ? 30 : 22;
    const last = this.size.breadth - 6;
    for (let half = 0; half <= steps * 2; half++) {
      const at = this.along(half / 2);
      this.add('grid', 'path', { d: this.path([at, first], [at, last]), class: half % 2 ? 'half' : 'whole' });
    }
    for (let step = 1; step <= steps; step++) {
      const skipped = missed.find(({ at }) => at === step);
      const place = this.vertical ? [this.along(step) + 4, 15] : [this.along(step), 15];
      const number = this.text('labels', ...place, String(step), { class: 'number', 'text-anchor': 'middle' });
      if (skipped) {
        number.classList.add('missed');
        const [x, y] = this.point(...place);
        this.add('labels', 'path', { class: 'ring', d: ellipse(x, y - 4, 11, 9.5) });
      }
    }
    for (const s of servers) {
      const at = this.vertical ? 18 : 20;
      const attributes = { class: 'server', 'text-anchor': 'middle' };
      this.text('labels', at, this.across(s, this.vertical ? 0 : 5), serverName(s), attributes);
    }
  }

  drawServer(s) {
    const { steps } = this.data;
    const span = ({ from, to }) => [this.along(from), to > steps ? this.along(steps) + PAST : this.along(to)];

    for (const run of this.data.roles[s]) {
      const [from, to] = span(run);
      this.add('rails', 'path', { d: this.path([from, this.across(s)], [to, this.across(s)]), class: run.value });
    }
    for (const { from, value } of this.data.terms[s]) {
      if (from > 0) this.drawTerm(s, from, this.texts.termTag(value));
    }
    this.data.tracks[s].forEach((track, line) => {
      track.forEach((run, k) => {
        if (run.value) this.drawEntry(s, line, run, span(run), track[k - 1]);
      });
    });
  }

  // A new term interrupts the rail, like the figures on a contour line.
  drawTerm(s, step, label) {
    const [x, y] = this.point(this.along(step) + (this.vertical ? 17 : 18), this.across(s));
    this.add('rails', 'rect', { x: x - 10, y: y - 7.5, width: 20, height: 15, class: 'blank' });
    this.add('labels', 'text', { x, y: y + 4.5, class: 'term', 'text-anchor': 'middle' }, label);
  }

  drawEntry(s, line, { value }, [from, to], previous) {
    const { entry, committed } = value;
    const middle = this.track(s, line);
    const kind = 'client' in entry ? `entry-${entry.client}` : 'entry-removal';
    const [x, y] = this.point(from, middle - BAR / 2);
    const [width, height] = this.vertical ? [BAR, to - from] : [to - from, BAR];
    this.add('tracks', 'rect', { x, y, width, height, class: `${kind} ${committed ? 'committed' : 'stored'}` });
    // The label is repeated when the entry becomes committed.
    const continued = previous?.value && same(previous.value.entry, entry) && previous.value.committed === committed;
    if (continued) return;
    const letter = { class: `letter ${kind} ${committed ? 'committed' : 'stored'}` };
    if (!this.vertical) this.text('tracks', from + 4, middle + 4, entryLabel(entry), letter);
    else if ('client' in entry) this.text('tracks', from + 11, middle, entryLabel(entry), { ...letter, 'text-anchor': 'middle' });
    // A removal is wider than the bar and follows its direction.
    else this.text('tracks', 0, 0, entryLabel(entry), { ...letter, transform: `translate(${middle - 4} ${from + 4}) rotate(90)` });
  }

  drawMessage({ message, sentAt, arrivals }) {
    const start = [this.along(sentAt), this.across(message.from)];
    const target = this.across(message.to);
    const down = Math.sign(target - start[1]);

    if (!arrivals.length) {
      const end = [start[0] + this.size.step * 0.42, start[1] + down * 24];
      this.stroke(`${message.type} lost`, sentAt, sentAt, start, end);
      const [x, y] = this.point(...end);
      this.add('strokes', 'path', { class: 'cross', d: `M${x - 3} ${y - 3}l6 6M${x + 3} ${y - 3}l-6 6` });
      return;
    }
    arrivals.forEach((arrival, k) => {
      const end = [this.along(arrival), target - down * 5];
      this.stroke(`${message.type}${k ? ' again' : ''}`, sentAt, arrival, start, end);
      this.arrow(message.type, start, end);
    });
    if (message.entries?.length) this.drawCargo(message, start, [this.along(arrivals[0]), target]);
  }

  stroke(type, sentAt, arrival, start, end) {
    const d = this.path(start, end);
    // The halo separates crossing strokes. It stays clear of the rails.
    const inside = (share) => [start[0] + (end[0] - start[0]) * share, start[1] + (end[1] - start[1]) * share];
    this.add('halos', 'path', { d: this.path(inside(0.1), inside(0.9)), class: 'halo' });
    const line = this.add('strokes', 'path', { d, class: `message ${type}`, pathLength: 1 });
    this.moving.push({ line, sentAt, arrival });
  }

  arrow(type, start, end) {
    const [x, y] = this.point(...end);
    const [fromX, fromY] = this.point(...start);
    const angle = (Math.atan2(y - fromY, x - fromX) * 180) / Math.PI;
    const d = type === 'vote' ? 'M-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0' : 'M0 0L-9 -3.6L-9 3.6Z';
    this.add('heads', 'path', { d, class: `head ${type}`, transform: `translate(${x} ${y}) rotate(${angle})` });
  }

  // The entries a message carries, written on its stroke near the departure.
  drawCargo(message, start, end) {
    const share = Math.min(0.4, 24 / Math.abs(end[1] - start[1]) + 0.1);
    const at = [start[0] + (end[0] - start[0]) * share, start[1] + (end[1] - start[1]) * share];
    const [x, y] = this.point(...at);
    const label = message.entries.map(entryLabel).join(' ');
    const width = label.length * 7 + 8;
    this.add('heads', 'rect', { x: x - width / 2, y: y - 8, width, height: 16, rx: 2, class: 'cargo' });
    this.add('heads', 'text', { x, y: y + 4, class: 'cargo-label', 'text-anchor': 'middle' }, label);
  }

  drawRestart({ at, server }) {
    const [x, y] = this.point(this.along(at), this.across(server));
    this.add('rails', 'path', { class: 'gap', d: this.path([this.along(at) - 13, this.across(server)], [this.along(at) - 1, this.across(server)]) });
    const flash = this.vertical ? `M${x} ${y - 15}l-5 5h10l-5 5` : `M${x - 15} ${y}l5 -5v10l5 -5`;
    this.add('rails', 'path', { class: 'crash', d: flash });
  }

  // Circles the two facts that contradict each other and links them.
  drawProof(proof, property, note) {
    if (!proof) return;
    const last = this.data.steps;
    const slot = (server, index, instant) => [this.along(instant) + 9, this.track(server, index - 1)];
    const rail = (server) => [this.along(last) + 9, this.across(server)];
    const firstCommit = (index, entry) => {
      for (const { number, facts } of this.frames) {
        const commit = facts.find(({ fact }) => fact === 'commits');
        const found = commit?.entries.find((other) => other.index === index && same(other.entry, entry));
        if (found) return slot(this.frames[number - 1].server, index, number);
      }
      return null;
    };
    const places = {
      'election-safety': () => proof.servers.map(rail),
      'leader-append-only': () => [slot(proof.server, this.data.lines, last)],
      'log-matching': () => proof.servers.map((s) => slot(s, proof.index, last)),
      'leader-completeness': () => [firstCommit(proof.index, proof.entry), slot(proof.server, proof.index, last)],
      'state-machine-safety': () => [firstCommit(proof.index, proof.first), slot(proof.server, proof.index, last)],
    }[property]().filter(Boolean);

    for (const place of places) {
      const [x, y] = this.point(...place);
      this.add('marks', 'path', { class: 'pencil', d: ellipse(x, y, 15, 12), pathLength: 1 });
    }
    const final = places.at(-1);
    if (places.length === 2) this.drawLink(...places);
    const [x, y] = this.point(...final);
    const lines = note.length > 15 ? note.split(/ (?=au |instead |in )/) : [note];
    const label = this.vertical
      ? { x: Math.min(x, this.size.breadth - 58), y: y + 32, 'text-anchor': 'middle' }
      : { x: x + 22, y: y + 5, 'text-anchor': 'start' };
    const spans = lines.map((line, k) => element('tspan', { x: label.x, dy: k ? 16 : 0 }, line));
    this.add('marks', 'text', { ...label, class: 'note' }, ...spans);
  }

  drawLink(one, other) {
    const [[x1, y1], [x2, y2]] = [this.point(...one), this.point(...other)];
    const distance = Math.hypot(x2 - x1, y2 - y1);
    const [ux, uy] = [(x2 - x1) / distance, (y2 - y1) / distance];
    const from = [x1 + ux * 17, y1 + uy * 14];
    const to = [x2 - ux * 17, y2 - uy * 14];
    const bend = [(x1 + x2) / 2 - uy * 16, (y1 + y2) / 2 + ux * 16];
    this.add('marks', 'path', { class: 'pencil', d: `M${from}Q${bend} ${to}`, pathLength: 1 });
  }

  drawCursor() {
    this.veil = this.add('veil', 'rect', { x: 0, y: 0, width: 0, height: 0 });
    this.line = this.add('cursor', 'path', { class: 'line' });
    this.tag = this.add('cursor', 'rect', { class: 'tag', width: 24, height: 19, rx: 3 });
    this.tagText = this.add('cursor', 'text', { class: 'tag-text', 'text-anchor': 'middle' });
  }

  // Moves the cursor to a step. What comes later fades, what happens now stands
  // out.
  select(step) {
    const { length } = this;
    const { breadth } = this.size;
    const at = this.along(step);
    const from = at + Math.min(18, this.size.step / 2);
    const final = step === this.data.steps;
    const [x, y] = this.point(from, 0);
    const [width, height] = this.point(final ? 0 : length - from, final ? 0 : breadth);
    for (const [name, value] of Object.entries({ x, y, width, height })) this.veil.setAttribute(name, value);
    this.layers.marks.classList.toggle('hidden', !final);

    this.line.setAttribute('d', this.path([at, this.vertical ? 27 : 21], [at, breadth - 6]));
    const [tagX, tagY] = this.vertical ? [15, at] : [at, 11];
    this.tag.setAttribute('x', tagX - 12);
    this.tag.setAttribute('y', tagY - 9.5);
    this.tagText.setAttribute('x', tagX);
    this.tagText.setAttribute('y', tagY + 4.5);
    this.tagText.textContent = step;
    this.tag.classList.toggle('missed', this.data.missed.some(({ at: missed }) => missed === step));

    for (const { line, sentAt, arrival } of this.moving) {
      line.classList.toggle('now', arrival === step || sentAt === step);
    }
  }

  // Position of a step on the screen, along the axis of time.
  position(step) {
    const box = this.svg.getBoundingClientRect();
    return this.vertical ? box.top + this.along(step) : box.left + this.along(step);
  }

  follow(event) {
    const box = this.svg.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    const scale = (this.vertical ? box.height : box.width) / this.length;
    const step = Math.round(((this.vertical ? y : x) / scale - this.along(0)) / this.size.step);
    this.onStep(Math.min(this.data.steps, Math.max(1, step)));
  }

  // Draws the diagram from the first instant to the last.
  reveal() {
    const side = this.vertical ? 'bottom' : 'right';
    const inset = (share) => (side === 'right' ? `inset(0 ${share}% 0 0)` : `inset(0 0 ${share}% 0)`);
    this.svg.animate([{ clipPath: inset(100) }, { clipPath: inset(0) }], { duration: 900, easing: 'cubic-bezier(.3,.1,.3,1)' });
  }
}

// An ellipse as drawn with a pencil: it overshoots its starting point.
function ellipse(x, y, rx, ry) {
  const at = (angle, grow) => [x + Math.cos(angle) * (rx + grow), y + Math.sin(angle) * (ry + grow)];
  const points = Array.from({ length: 26 }, (_, k) => at(-2.2 + (k / 25) * 6.9, -1.2 + (k / 25) * 2.6));
  return `M${points.map((point) => point.map((n) => n.toFixed(1)).join(' ')).join('L')}`;
}

// The number of distinct states at each distance from the start.
export function drawLevels(host, levels, { texts, width }) {
  const height = 300;
  const base = height - 34;
  const left = 8;
  const columns = Math.max(levels.length, 12);
  const step = Math.min(56, (width - left * 2) / columns);
  const peak = Math.max(...levels, 1);
  const compact = new Intl.NumberFormat(texts.locale, { notation: 'compact', maximumFractionDigits: 1 });
  const svg = element('svg', { viewBox: `0 0 ${width} ${height}`, width, height, 'aria-hidden': 'true', class: 'levels' });
  for (let line = 0; line <= 4; line++) {
    const y = base - (line / 4) * (base - 24);
    svg.append(element('path', { class: 'whole', d: `M${left} ${y}H${width - left}` }));
  }
  levels.forEach((count, distance) => {
    const x = left + distance * step;
    const tall = Math.max(1.5, (count / peak) * (base - 24));
    svg.append(element('rect', { x: x + 2, y: base - tall, width: step - 4, height: tall, class: 'level' }));
    const centre = { x: x + step / 2, 'text-anchor': 'middle' };
    if (step > 25 || distance % 2 === 0) {
      svg.append(element('text', { ...centre, y: base + 15, class: 'number' }, String(distance)));
    }
    if (step > 38) svg.append(element('text', { ...centre, y: base - tall - 5, class: 'count' }, compact.format(count)));
  });
  svg.append(element('text', { x: left, y: height - 3, class: 'axis' }, texts.frontierAxis));
  host.replaceChildren(svg);
}
