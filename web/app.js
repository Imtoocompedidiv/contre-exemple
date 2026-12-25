import { BOUNDS } from './checker.js';
import { Diagram, drawLevels } from './diagram.js';
import { replay } from './raft.js';
import { entryLabel, mark, serverName, tell } from './story.js';
import { LANGUAGES, SOURCES, STRINGS, TITLES, listed, typeset } from './strings.js';

const SOURCE_CODE = 'https://github.com/Imtoocompedidiv/contre-exemple';
const ROMAN = ['I', 'II', 'III', 'IV', 'V'];
const RULES = TITLES.flatMap(({ rules }) => rules);
const LIMITS = {
  servers: [2, 5],
  terms: [1, 5],
  commands: [0, 4],
  changes: [0, 4],
  appends: [0, 7],
  restarts: [0, 3],
  duplicates: [0, 3],
};

const $ = (id) => document.getElementById(id);
const calm = matchMedia('(prefers-reduced-motion: reduce)');

// Creates an element. Properties are set as such, except the few that only
// exist as attributes.
function h(name, properties = {}, ...children) {
  const node = document.createElement(name);
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined || value === null || value === false) continue;
    if (key in node && key !== 'role') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((child) => child || child === 0));
  return node;
}

const state = {
  language: 'en',
  struck: ['up-to-date'],
  manual: null, // bounds set by hand, or null
  goal: 'data',
  step: null, // step asked for by a link, until its scenario arrives
};

let known = null; // for each rule, the bounds that expose it and the lengths found there
let search = { run: 0, phase: 'loading', struck: [], goal: 'data', report: null };
let scenario = null; // { frames, step } of the scenario on display
let playing = null;

const t = () => STRINGS[state.language];
const say = (text) => typeset(text, state.language);
const article = (rule) => RULES.indexOf(rule) + 1;
const number = (value) => value.toLocaleString(t().locale);

function duration(milliseconds) {
  if (milliseconds < 950) return `${Math.max(1, Math.round(milliseconds))}\u00a0ms`;
  return `${(milliseconds / 1000).toLocaleString(t().locale, { maximumFractionDigits: 1 })}\u00a0s`;
}

// Links. A link holds everything that determines a search.

function readLink() {
  const fields = new URLSearchParams(location.hash.slice(1));
  if (LANGUAGES.includes(fields.get('lang'))) state.language = fields.get('lang');
  if (fields.has('art')) {
    const numbers = fields.get('art').split(',').map(Number);
    state.struck = RULES.filter((rule) => numbers.includes(article(rule)));
  }
  const bounds = fields.get('bounds')?.split('.').map(Number);
  const valid = bounds?.length === BOUNDS.length && bounds.every((value, k) => inRange(BOUNDS[k], value));
  state.manual = valid ? Object.fromEntries(BOUNDS.map((name, k) => [name, bounds[k]])) : null;
  state.goal = fields.get('goal') in t().goals ? fields.get('goal') : 'data';
  state.step = Number(fields.get('step')) || null;
}

function writeLink() {
  const fields = [`art=${state.struck.map(article).join(',')}`];
  if (state.manual) fields.push(`bounds=${BOUNDS.map((name) => state.manual[name]).join('.')}`);
  if (state.goal !== 'data') fields.push(`goal=${state.goal}`);
  if (scenario) fields.push(`step=${scenario.step}`);
  fields.push(`lang=${state.language}`);
  history.replaceState(null, '', `#${fields.join('&')}`);
}

const inRange = (name, value) => Number.isInteger(value) && value >= LIMITS[name][0] && value <= LIMITS[name][1];

function bounds() {
  if (state.manual) return state.manual;
  // With several rules, the scenario that is found soonest is enough.
  const [easiest] = known
    .filter(({ struck }) => (state.struck.length ? state.struck.includes(struck) : !struck))
    .sort((a, b) => expected(a) - expected(b));
  return easiest.bounds;
}

function expected({ length, properties }) {
  if (state.goal === 'data') return length ?? 99;
  const lengths = state.goal === 'all' ? Object.values(properties) : [properties[state.goal]];
  return Math.min(...lengths.map((found) => found ?? 99));
}

// Search.

let worker = null;

function hire() {
  worker = new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => data.run === search.run && receive(data);
  worker.onerror = () => receive({ type: 'failed', time: 0, report: null, reason: 'worker' });
}

function launch() {
  stopPlaying();
  // Phones reclaim a tab that grows too much. The rest can afford a gigabyte.
  const megabytes = (navigator.deviceMemory ?? 8) >= 8 ? 1000 : 400;
  const run = search.run + 1;
  search = { run, phase: 'searching', bounds: bounds(), struck: [...state.struck], goal: state.goal, time: 0, report: null };
  worker.postMessage({
    type: 'start',
    run,
    config: { bounds: search.bounds, struck: search.struck, goal: search.goal, megabytes },
  });
  // Most searches end before anyone could read a progress report, so the
  // previous result stays a moment.
  $('result').classList.add('waiting');
  setTimeout(() => search.run === run && search.phase === 'searching' && showResult(), 180);
  showSettings();
}

function receive({ type, time, report, reason }) {
  Object.assign(search, { time, report: report ?? search.report, reason });
  if (type === 'progress') {
    if (!$('result').classList.contains('waiting')) showProgress();
    return;
  }
  search.phase = { done: 'done', paused: 'paused', failed: 'failed' }[type];
  scenario = null;
  if (report?.outcome === 'broken') {
    try {
      const frames = replay(report);
      const wanted = state.step && state.step <= frames.length ? state.step : frames.length;
      scenario = { frames, step: wanted };
    } catch (error) {
      search.doubt = error.message;
    }
  }
  state.step = null;
  showResult();
  writeLink();
}

// Regulation.

function showRegulation() {
  const words = t();
  const parts = TITLES.map(({ key, rules }, k) => [
    h('h3', {}, h('span', { className: 'title-number' }, words.part(ROMAN[k])), ' ', words.titles[key]),
    h('ul', { role: 'list' }, rules.map(showRule)),
  ]);
  $('regulation').replaceChildren(
    h('h2', { id: 'regulation-title' }, words.regulation),
    h('p', { className: 'hint' }, words.regulationHint),
    ...parts.flat(),
    h('button', { type: 'button', className: 'plain', id: 'restore', onclick: () => strike([]) }, words.restoreAll),
  );
  updateRegulation();
}

function showRule(rule) {
  const words = t();
  const [reference, { address, title }] = SOURCES[rule];
  return h(
    'li',
    { className: 'rule', id: rule },
    h(
      'button',
      {
        type: 'button',
        className: 'article',
        'aria-describedby': `${rule}-struck`,
        onclick: () => strike(toggled(rule)),
      },
      h('span', { className: 'article-number' }, words.article(article(rule))),
      h('span', { className: 'wording' }, h('span', {}, say(words.rules[rule]))),
    ),
    h('p', { className: 'amendment', id: `${rule}-struck` }, say(words.struck[rule])),
    h('a', { className: 'source', href: address, title, 'aria-label': `${title}, ${reference}` }, reference),
  );
}

const toggled = (rule) => RULES.filter((other) => state.struck.includes(other) !== (other === rule));

function strike(rules) {
  state.struck = rules;
  updateRegulation();
  launch();
}

function updateRegulation() {
  for (const rule of RULES) {
    const struck = state.struck.includes(rule);
    $(rule).classList.toggle('struck', struck);
    $(rule).querySelector('button').setAttribute('aria-pressed', struck);
    $(`${rule}-struck`).hidden = !struck;
  }
  $('restore').disabled = state.struck.length === 0;
}

// Bounds and goal.

function describeBounds(values) {
  const words = t();
  return BOUNDS.filter((name) => values[name] > 0).map(
    (name) => `${values[name]} ${words.boundCounts[name][values[name] > 1 ? 1 : 0]}`,
  );
}

function showSettings() {
  const words = t();
  const values = bounds();
  const focused = document.activeElement?.id;

  const steppers = BOUNDS.map((name) => {
    const change = (by) => () => {
      state.manual = { ...values, [name]: values[name] + by };
      launch();
    };
    const allowed = (by) => {
      const next = { ...values, [name]: values[name] + by };
      return inRange(name, next[name]) && next.commands + next.changes <= 4;
    };
    const button = (by, sign, label) =>
      h(
        'button',
        {
          type: 'button',
          id: `${name}${by}`,
          'aria-label': label(words.boundNames[name]),
          // Not `disabled`: the focus would be lost when a limit is reached.
          'aria-disabled': allowed(by) ? null : 'true',
          onclick: allowed(by) ? change(by) : null,
        },
        sign,
      );
    return h(
      'div',
      { className: 'stepper', role: 'group', 'aria-label': words.boundNames[name] },
      h('span', { className: 'stepper-name' }, words.boundNames[name]),
      button(-1, '−', words.decrease),
      h('output', {}, String(values[name])),
      button(1, '+', words.increase),
    );
  });

  const select = h(
    'select',
    {
      id: 'goal',
      onchange: ({ target }) => {
        state.goal = target.value;
        launch();
      },
    },
    Object.entries(words.goals).map(([value, label]) => h('option', { value, selected: value === state.goal }, label)),
  );

  $('settings').replaceChildren(
    h(
      'summary',
      {},
      h('span', { className: 'settings-name' }, words.bounds),
      ' ',
      h('span', {}, say(words.boundsLine(listed(describeBounds(values), words.and)))),
    ),
    h('div', { className: 'steppers' }, steppers),
    h('p', { className: 'hint' }, say(words.boundsHint), ' ', values.commands + values.changes >= 4 && words.logLimit),
    h(
      'p',
      { className: 'goal' },
      h('label', { htmlFor: 'goal' }, words.goal),
      ' ',
      select,
      state.manual &&
        h('button', { type: 'button', className: 'plain', id: 'automatic', onclick: automatic }, words.boundsReset),
    ),
  );
  if (focused) $(focused)?.focus();
}

function automatic() {
  state.manual = null;
  launch();
  $('settings').querySelector('summary').focus();
}

// Result.

function headline() {
  const words = t();
  const { report, struck, goal, phase } = search;
  const subject = struck.length ? words.withoutRules(struck.map(article)) : words.withAll;
  if (phase === 'searching' || phase === 'loading') return `${words.searching}…`;
  if (phase === 'paused') return words.verdictStopped;
  if (phase === 'failed') return words.crashed;
  if (report.outcome === 'broken') return words.verdictBroken(subject, words.brokenGoals[report.property], report.length);
  if (report.outcome === 'holds') return words.verdictHolds(subject, words.holdsGoals[goal]);
  return words.verdictMemory;
}

function detail() {
  const words = t();
  const { report, struck, time, phase, reason, doubt } = search;
  const paragraph = (text) => h('p', {}, say(text));
  if (!report) return phase === 'failed' ? [paragraph(`${reason}.`)] : [paragraph(words.starting)];
  const states = number(report.progress.states);
  const depth = report.clearDepth ?? report.progress.depth;

  if (phase === 'searching') return [paragraph(words.searchingDetail(states, report.progress.depth))];
  if (report.outcome === 'broken') {
    const idle = scenario && struck.filter((rule) => !scenario.frames.some(({ missed }) => missed.includes(rule)));
    return [
      paragraph(`${words.minimal(states, duration(time))} ${doubt ? words.replayFailed(doubt) : words.replayed}`),
      idle?.length > 0 && paragraph(words.idle(idle.map(article))),
    ];
  }
  if (report.outcome === 'holds') {
    const reasons = struck.filter((rule) => words.why[rule] && struck.length === 1);
    return [
      paragraph(words.holdsDetail(states, duration(time), report.levels.length - 1)),
      ...reasons.map((rule) => paragraph(words.why[rule])),
      tooNarrow(struck),
    ];
  }
  return [paragraph(words.partial(states, depth))];
}

// Says so when bounds set by hand leave no room for a scenario that exists.
function tooNarrow(struck) {
  const words = t();
  if (!state.manual || state.goal !== 'data') return null;
  for (const rule of struck.filter((name) => !words.why[name])) {
    const needed = known.find(({ struck: name }) => name === rule).bounds;
    const short = BOUNDS.filter((name) => state.manual[name] < needed[name]);
    if (!short.length) continue;
    const needs = describeBounds(Object.fromEntries(short.map((name) => [name, needed[name]])));
    return h(
      'p',
      {},
      say(words.tooNarrow(article(rule), listed(needs, words.and))),
      ' ',
      h('button', { type: 'button', className: 'plain', onclick: automatic }, words.useBounds),
    );
  }
  return null;
}

function actions() {
  const words = t();
  const send = (type) => () => {
    if (type === 'resume') {
      search.phase = 'searching';
      showResult();
    }
    worker.postMessage({ type });
  };
  const button = (label, onclick) => h('button', { type: 'button', className: 'plain', onclick }, label);
  if (search.phase === 'searching') return [button(words.stop, send('stop'))];
  return [
    search.phase === 'paused' && button(words.resume, send('resume')),
    search.phase === 'failed' && button(words.retry, launch),
    button(words.copyLink, copyLink),
  ];
}

async function copyLink({ target }) {
  writeLink();
  try {
    await navigator.clipboard.writeText(location.href);
    target.textContent = t().copied;
  } catch {
    target.textContent = t().copyFailed;
  }
  setTimeout(() => (target.textContent = t().copyLink), 2500);
}

function showResult() {
  $('result').classList.remove('waiting');
  $('result').dataset.outcome = search.phase === 'done' ? search.report.outcome : search.phase;
  $('verdict').textContent = say(headline());
  $('summary').textContent = say(headline());
  $('detail').replaceChildren(...detail().filter(Boolean));
  $('actions').replaceChildren(...actions().filter(Boolean));
  if (scenario && search.phase === 'done') {
    showScenario();
  } else {
    for (const id of ['reader', 'legend', 'state', 'story']) $(id).replaceChildren();
    showLevels();
  }
}

function showProgress() {
  $('detail').firstElementChild.replaceWith(detail()[0]);
  showLevels();
}

const roomy = () => $('chart').clientWidth;

function showLevels() {
  const levels = search.report?.levels;
  if (!levels) return $('chart').replaceChildren();
  const words = t();
  const host = $('chart').querySelector('.levels-host') ?? h('div', { className: 'levels-host' });
  drawLevels(host, levels, { texts: words, width: roomy() });
  const peak = Math.max(...levels);
  $('chart').replaceChildren(
    h('h3', {}, words.frontier),
    host,
    h('p', { className: 'visually-hidden' }, words.frontierSummary(number(peak), levels.indexOf(peak))),
  );
}

// Scenario.

let diagram = null;

function showScenario() {
  const words = t();
  const { frames } = scenario;
  const { property } = search.report;
  scenario.told = frames.map((frame) => tell(frame, property, state.language, words.roles));

  const slider = h('div', {
    role: 'slider',
    tabIndex: 0,
    id: 'time',
    'aria-label': words.stepSlider,
    'aria-valuemin': 1,
    'aria-valuemax': frames.length,
    'aria-describedby': 'chart-summary',
    onkeydown: onKey,
  });
  $('chart').replaceChildren(
    slider,
    h('p', { className: 'visually-hidden', id: 'chart-summary' }, words.chartSummary(frames.length, search.bounds.servers)),
  );
  diagram = new Diagram(slider, { texts: words, onStep: (step) => goTo(step) });
  layOut();
  showReader();
  showLegend();
  showStory();
  goTo(scenario.step, { quiet: true });
  if (!calm.matches) diagram.reveal();
}

function layOut() {
  const { frames } = scenario;
  const { property } = search.report;
  const { proof } = frames.at(-1);
  const note = mark(proof, property, state.language);
  diagram.draw(frames, { note, proof, property, width: roomy() });
}

function showReader() {
  const words = t();
  const button = (id, label, icon, onclick) =>
    h('button', { type: 'button', id, 'aria-label': label, title: label, onclick, innerHTML: `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${icon}"/></svg>` });
  $('reader').replaceChildren(
    h(
      'div',
      { className: 'transport' },
      button('first', words.first, 'M5 4v12M15 4l-8 6 8 6z', () => goTo(1)),
      button('previous', words.previous, 'M14 4l-8 6 8 6z', () => goTo(scenario.step - 1)),
      button('play', words.play, 'M6 4l10 6-10 6z', togglePlaying),
      button('next', words.next, 'M6 4l8 6-8 6z', () => goTo(scenario.step + 1)),
      button('last', words.last, 'M15 4v12M5 4l8 6-8 6z', () => goTo(scenario.frames.length)),
      h('span', { id: 'position' }),
    ),
    h('div', { id: 'sentence', 'aria-live': 'polite' }),
  );
}

function sentences({ happened, missed, broken }) {
  return [
    h('p', { className: 'happened' }, say(happened)),
    ...missed.map(({ text }) => h('p', { className: 'missed' }, say(text))),
    broken && h('p', { className: 'broken' }, say(broken)),
  ].filter(Boolean);
}

function goTo(step, { quiet = false, keepPlaying = false } = {}) {
  const words = t();
  const total = scenario.frames.length;
  if (!keepPlaying) stopPlaying();
  scenario.step = Math.min(total, Math.max(1, step));
  step = scenario.step;

  diagram.select(step);
  const slider = $('time');
  slider.setAttribute('aria-valuenow', step);
  slider.setAttribute('aria-valuetext', words.step(step, total));
  $('position').textContent = words.step(step, total);
  $('sentence').replaceChildren(...sentences(scenario.told[step - 1]));
  // Reaching an end must not take the focus away from the button.
  for (const [id, off] of [['first', step === 1], ['previous', step === 1], ['next', step === total], ['last', step === total]]) {
    $(id).toggleAttribute('data-off', off);
    if (off) $(id).setAttribute('aria-disabled', 'true');
    else $(id).removeAttribute('aria-disabled');
  }
  for (const item of $('story').querySelectorAll('button')) {
    if (Number(item.value) === step) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  }
  showState();
  if (quiet) return;
  writeLink();
  keepInSight(step);
}

// On a phone the diagram is taller than the screen and the buttons stay at the
// bottom: the page follows the cursor.
function keepInSight(step) {
  if (!diagram.vertical) return;
  const at = diagram.position(step);
  const [top, bottom] = [70, $('reader').getBoundingClientRect().top - 50];
  const by = at < top ? at - top : at > bottom ? at - bottom : 0;
  if (by) scrollBy({ top: by, behavior: calm.matches ? 'instant' : 'smooth' });
}

function onKey(event) {
  const moves = {
    ArrowRight: 1,
    ArrowDown: 1,
    ArrowLeft: -1,
    ArrowUp: -1,
    Home: -Infinity,
    End: Infinity,
  };
  if (!(event.key in moves) || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  goTo(scenario.step + moves[event.key]);
}

function togglePlaying() {
  if (playing) return stopPlaying();
  if (scenario.step === scenario.frames.length) goTo(1);
  const words = t();
  $('play').setAttribute('aria-label', words.pause);
  $('play').title = words.pause;
  $('play').querySelector('path').setAttribute('d', 'M6 4v12M14 4v12');
  // Time enough to read each sentence, at some fifteen characters a second.
  const advance = () => {
    const { happened, missed } = scenario.told[scenario.step - 1];
    const reading = happened.length + missed.map(({ text }) => text).join('').length;
    playing = setTimeout(() => {
      goTo(scenario.step + 1, { keepPlaying: true });
      if (scenario.step === scenario.frames.length) stopPlaying();
      else advance();
    }, 900 + reading * 34);
  };
  advance();
}

function stopPlaying() {
  if (!playing) return;
  clearTimeout(playing);
  playing = null;
  $('play')?.setAttribute('aria-label', t().play);
  if ($('play')) $('play').title = t().play;
  $('play')?.querySelector('path').setAttribute('d', 'M6 4l10 6-10 6z');
}

function showLegend() {
  const words = t().legendItems;
  const line = (className, d = 'M2 8H40') => `<svg viewBox="0 0 42 16" aria-hidden="true"><path class="${className}" d="${d}"/></svg>`;
  const slanted = (type, head) =>
    `<svg viewBox="0 0 42 16" aria-hidden="true"><path class="message ${type}" d="M2 2L36 12"/>${head}</svg>`;
  const arrow = (type) => `<path class="head ${type}" transform="translate(39 13) rotate(17)" d="M0 0L-9 -3.6L-9 3.6Z"/>`;
  const box = (kind) =>
    `<svg viewBox="0 0 42 16" aria-hidden="true"><rect class="entry-1 ${kind}" x="6" y="1.5" width="30" height="13"/><text class="letter entry-1 ${kind}" x="10" y="12">A</text></svg>`;
  const items = {
    follower: line('follower'),
    candidate: line('candidate'),
    leader: line('leader'),
    'request-vote': slanted('request-vote', arrow('request-vote')),
    vote: slanted('vote', '<circle class="head vote" cx="37" cy="12.3" r="3.5"/>'),
    append: slanted('append', arrow('append')),
    ack: slanted('ack', arrow('ack')),
    lost: '<svg viewBox="0 0 42 16" aria-hidden="true"><path class="message lost" d="M10 2L27 10"/><path class="cross" d="M26 8l6 6M32 8l-6 6"/></svg>',
    stored: box('stored'),
    committed: box('committed'),
    missed: '<svg viewBox="0 0 42 16" aria-hidden="true"><path class="ring" d="M12 8a9 6.5 0 1 0 18 0a9 6.5 0 1 0 -18 0"/><text class="number missed" x="21" y="12" text-anchor="middle">9</text></svg>',
  };
  const { termTag } = t();
  items.term = `<svg viewBox="0 0 42 16" aria-hidden="true"><path class="follower" d="M2 8H11M31 8H40"/><text class="term" x="21" y="12.5" text-anchor="middle">${termTag(2)}</text></svg>`;
  if (scenario.frames.some(({ step }) => step.kind === 'restart')) {
    items.restart = '<svg viewBox="0 0 42 16" aria-hidden="true"><path class="follower" d="M2 8H14M27 8H40"/><path class="crash" d="M15 8l5 -5v10l5 -5"/></svg>';
  }
  $('legend').replaceChildren(
    h('h3', { className: 'visually-hidden' }, t().legend),
    h('ul', { role: 'list' }, Object.entries(items).map(([name, icon]) => {
      const item = h('li', { innerHTML: icon });
      item.append(words[name]);
      return item;
    })),
  );
}

function showStory() {
  const words = t();
  $('story').replaceChildren(
    h('h3', {}, words.story),
    h(
      'ol',
      { role: 'list' },
      scenario.told.map((told, k) =>
        h(
          'li',
          {},
          h(
            'button',
            { type: 'button', value: k + 1, onclick: () => goTo(k + 1) },
            h('span', { className: 'count' }, String(k + 1)),
            h('span', {}, sentences(told).map(inline)),
          ),
        ),
      ),
    ),
  );
}

// A button may only hold phrasing content.
const inline = (paragraph) => h('span', { className: paragraph.className }, `${paragraph.textContent} `);

function showState() {
  const words = t();
  const { after, before } = scenario.frames[scenario.step - 1];
  const last = scenario.step === scenario.frames.length;
  const { proof } = scenario.frames.at(-1);

  const cell = (now, then, content) => {
    const changed = JSON.stringify(now) !== JSON.stringify(then);
    return h(
      'td',
      { className: changed ? 'changed' : '' },
      content,
      changed && h('span', { className: 'visually-hidden' }, ` (${words.changed})`),
    );
  };
  const role = ({ role: name, votes }) => [
    h('span', { className: `role ${name}` }, words.roles[name]),
    name === 'candidate' && h('small', {}, ` ${words.votesFrom(listed(votes.map(serverName), words.and))}`),
  ];
  const log = ({ log: entries, commit }) =>
    entries.length
      ? h(
          'ol',
          { className: 'log' },
          entries.map((entry, k) =>
            h(
              'li',
              { className: `${'client' in entry ? `entry-${entry.client}` : 'entry-removal'} ${k < commit ? 'committed' : 'stored'}` },
              entryLabel(entry),
              h('small', {}, words.termShort(entry.term)),
            ),
          ),
        )
      : h('span', { className: 'none' }, words.emptyLog);

  const rows = after.servers.map((now, s) => {
    const then = before.servers[s];
    const guilty = last && [proof.server, ...(proof.servers ?? [])].includes(s);
    return h(
      'tr',
      { className: guilty ? 'guilty' : '' },
      h('th', { scope: 'row' }, serverName(s)),
      cell([now.role, now.votes], [then.role, then.votes], role(now)),
      cell(now.term, then.term, String(now.term)),
      cell(now.vote, then.vote, now.vote === null ? h('span', { className: 'none' }, words.nobody) : serverName(now.vote)),
      cell(now.log, then.log, log(now)),
      cell(now.commit, then.commit, now.commit ? words.line(now.commit) : h('span', { className: 'none' }, words.nothing)),
    );
  });
  $('state').replaceChildren(
    h('h3', {}, words.stateAfter(scenario.step)),
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, Object.values(words.columns).map((name) => h('th', { scope: 'col' }, name)))),
      h('tbody', {}, rows),
    ),
  );
}

// The rest of the page.

function showFrame() {
  const words = t();
  document.documentElement.lang = state.language;
  document.title = words.title;
  document.querySelector('meta[name=description]').content = words.description;
  $('intro').textContent = say(words.intro);
  $('languages').replaceChildren(
    ...LANGUAGES.map((language) =>
      h(
        'button',
        { type: 'button', lang: language, 'aria-pressed': String(language === state.language), onclick: () => speak(language) },
        STRINGS[language].name,
      ),
    ),
    h('a', { href: SOURCE_CODE }, words.code),
  );
  $('notes').replaceChildren(
    h('h2', {}, words.notesTitle),
    ...words.notes.map((note) => h('p', {}, say(note))),
    h('p', {}, h('a', { href: words.readme }, words.repository)),
    h('p', { className: 'credits' }, say(words.credits)),
  );
}

function speak(language) {
  stopPlaying();
  state.language = language;
  showAll();
  $('languages').querySelector(`[lang=${language}]`).focus();
  writeLink();
}

function showAll() {
  showFrame();
  showRegulation();
  showSettings();
  showResult();
}

// While the regulation is on screen and the result is not, a line at the bottom
// gives the verdict.
const visible = new Set();
const watcher = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) visible[isIntersecting ? 'add' : 'delete'](target.id);
  $('summary').hidden = !visible.has('regulation') || visible.has('verdict') || visible.has('scenario');
});
for (const id of ['regulation', 'verdict', 'scenario']) watcher.observe($(id));
$('summary').onclick = () => {
  $('verdict').scrollIntoView();
  $('verdict').focus({ preventScroll: true });
};

let width = 0;
new ResizeObserver(() => {
  if (roomy() === width) return;
  width = roomy();
  if (scenario && diagram && search.phase === 'done') {
    layOut();
    diagram.select(scenario.step);
  } else if (search.report) {
    showLevels();
  }
}).observe($('chart'));

addEventListener('hashchange', () => {
  readLink();
  showAll();
  launch();
});

state.language = navigator.languages.map((tag) => tag.slice(0, 2)).find((tag) => LANGUAGES.includes(tag)) ?? 'en';
readLink();
known = await fetch(new URL('rules.json', import.meta.url)).then((response) => response.json());
hire();
showAll();
launch();
