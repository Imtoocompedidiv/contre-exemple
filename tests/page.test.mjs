// Goes through the page in a real browser: every rule, the keyboard, links,
// bounds, a phone, and what happens when memory or the network fails.
//
// CHROME may give the path of a browser. Otherwise the installed Chrome is used.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';

import axe from 'axe-core';
import { chromium } from 'playwright-core';

import { serve } from '../scripts/serve.mjs';

const expected = JSON.parse(readFileSync(new URL('../data/rules.json', import.meta.url), 'utf8'));
const FINAL = ['broken', 'holds', 'unfinished', 'paused', 'failed'];
let server;
let browser;
let address;

before(async () => {
  server = await serve(0);
  address = `http://localhost:${server.address().port}/contre-exemple/`;
  const chrome = process.env.CHROME;
  browser = await chromium.launch({ headless: true, ...(chrome ? { executablePath: chrome } : { channel: 'chrome' }) });
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function open(hash = 'lang=en', { width = 1280, height = 900, ...options } = {}, prepare = async () => {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', ...options });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await prepare(page);
  await page.goto(`${address}#${hash}`);
  return { page, errors };
}

// Waits for the end of a search, whichever it is.
async function settled(page) {
  const handle = await page.waitForFunction(
    (final) => {
      const { dataset, classList } = document.querySelector('#result');
      return !classList.contains('waiting') && final.includes(dataset.outcome) && dataset.outcome;
    },
    FINAL,
    { timeout: 60_000 },
  );
  return handle.jsonValue();
}

const text = (page, selector) => page.locator(selector).innerText();

test('striking each rule gives the expected verdict', async () => {
  const { page, errors } = await open('lang=en&art=');
  assert.equal(await settled(page), 'holds');
  assert.match(await text(page, '#verdict'), /^With every article, no committed data is lost/);
  assert.match(await text(page, '#detail'), new RegExp(expected[0].states.toLocaleString('en-GB')));

  for (const [k, { struck, length, states }] of expected.entries()) {
    if (!struck) continue;
    const article = page.locator(`#${struck} button`);
    await article.click();
    const outcome = await settled(page);
    assert.equal(await article.getAttribute('aria-pressed'), 'true');
    assert.match(await text(page, '#detail'), new RegExp(states.toLocaleString('en-GB')));
    if (length === null) {
      assert.equal(outcome, 'holds', struck);
    } else {
      assert.equal(outcome, 'broken', struck);
      assert.match(await text(page, '#verdict'), new RegExp(`^Without article\\s${k}, .* in ${length} steps\\.$`));
      assert.match(await text(page, '#detail'), /confirmed by a second implementation/);
      assert.equal(await page.locator('#story li').count(), length);
      assert.ok((await page.locator('#story .missed').count()) > 0, `${struck} is never said to matter`);
      assert.equal(await page.locator('#story li:last-child .broken').count(), 1);
      assert.equal(await page.locator('#chart svg').count(), 1);
    }
    await article.click();
    await page.waitForFunction((id) => document.querySelector(`#${id} button`).ariaPressed === 'false', struck);
  }
  assert.deepEqual(errors, []);
});

test('with several rules struck out, the page looks for the scenario found soonest', async () => {
  const { page, errors } = await open('lang=en&art=1,15');
  assert.equal(await settled(page), 'broken');
  assert.match(await text(page, '#verdict'), /^Without articles\s1 and\s15, .* in 14\ssteps\.$/);
  assert.match(await text(page, '#result'), /Article\s15, also struck out, plays no part in this scenario/);
  // Removals are part of the known scenario against article 15 only.
  assert.doesNotMatch(await text(page, '#settings summary'), /removal/);
  // Another guarantee calls for other bounds.
  await page.goto(`${address}#lang=en&art=2,9&goal=log-matching`);
  await page.waitForFunction(() => /articles\s2 and\s9/.test(document.querySelector('#verdict').textContent));
  assert.match(await text(page, '#verdict'), /in 7\ssteps\.$/);
  assert.deepEqual(errors, []);
});

test('the keyboard and the buttons move through the steps', async () => {
  const { page, errors } = await open('lang=en&art=2');
  await settled(page);
  const time = page.locator('#time');
  const now = () => time.getAttribute('aria-valuenow');
  await time.focus();
  assert.equal(await now(), '10');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await now(), '9');
  assert.match(await text(page, '#sentence'), /Article\s2 forbade it/);
  assert.match(await text(page, '#state h3'), /step\s9/);
  await page.keyboard.press('Home');
  assert.equal(await now(), '1');
  assert.match(await text(page, '#sentence'), /S1 no longer hears from a leader/);
  await page.locator('#next').click();
  assert.equal(await now(), '2');
  await page.locator('#last').click();
  assert.equal(await page.locator('#next').getAttribute('aria-disabled'), 'true');
  await page.locator('#next').click({ force: true });
  assert.equal(await now(), '10');
  await page.locator('#story li:nth-child(4) button').click();
  assert.equal(await now(), '4');
  assert.equal(await page.locator('#state tbody tr:first-child .log li').count(), 1);
  assert.equal(await page.locator('#story [aria-current=step]').count(), 1);

  const { width } = await time.locator('svg').boundingBox();
  await time.locator('svg').click({ position: { x: width / 2, y: 100 } });
  assert.notEqual(await now(), '4');
  assert.deepEqual(errors, []);
});

test('playing reaches the last step and stops', async () => {
  const { page } = await open('lang=en&art=3&step=6');
  await settled(page);
  await page.locator('#play').click();
  assert.equal(await page.locator('#play').getAttribute('aria-label'), 'Pause');
  await page.waitForFunction(() => document.querySelector('#play').ariaLabel === 'Play', null, { timeout: 20_000 });
  assert.equal(await page.locator('#time').getAttribute('aria-valuenow'), '7');
});

test('a link restores the search, the step and the language', async () => {
  const { page } = await open('lang=en&art=2');
  await settled(page);
  await page.locator('#check-previous button').click();
  await settled(page);
  await page.locator('#settings summary').click();
  await page.locator('#terms1').click();
  await settled(page);
  await page.locator('#goal').selectOption('all');
  await settled(page);
  await page.locator('#previous').click();
  await page.locator('[lang=fr]').click();
  const seen = async (target) => [await text(target, '#verdict'), await text(target, '#settings summary'), await text(target, '#sentence')];
  const first = await seen(page);
  assert.match(first[0], /^Sans les articles\s2 et 9/);

  const hash = new URL(page.url()).hash.slice(1);
  const { page: copy } = await open(hash);
  await settled(copy);
  assert.deepEqual(await seen(copy), first);
  assert.equal(await copy.locator('html').getAttribute('lang'), 'fr');
});

test('the browser language decides when the link does not', async () => {
  const { page: french } = await open('', { locale: 'fr-FR' });
  assert.match(await text(french, '#regulation h2'), /Règlement/);
  const { page: german } = await open('', { locale: 'de-DE' });
  assert.match(await text(german, '#regulation h2'), /Regulation/);
});

test('bounds that hide a scenario say so', async () => {
  const { page } = await open('lang=en&art=12&bounds=3.3.2.0.1.0.0');
  assert.equal(await settled(page), 'holds');
  assert.match(await text(page, '#detail'), /against article\s12 needs more room: 4 terms/);
  await page.getByRole('button', { name: 'Use these bounds' }).click();
  assert.equal(await settled(page), 'broken');
});

test('a search stops, says what it knows and resumes', async () => {
  const { page } = await open('lang=en&art=');
  await page.waitForFunction(() => document.querySelector('#chart .level'));
  await page.getByRole('button', { name: 'Stop' }).click();
  assert.equal(await settled(page), 'paused');
  assert.match(await text(page, '#detail'), /Nothing breaks within \d+ steps/);
  await page.getByRole('button', { name: 'Resume' }).click();
  await page.waitForFunction(() => document.querySelector('#result').dataset.outcome === 'searching');
  assert.equal(await settled(page), 'holds');
  assert.match(await text(page, '#detail'), new RegExp(expected[0].states.toLocaleString('en-GB')));
});

// Counts processor time rather than the clock, which would also measure
// whatever else the machine is doing.
test('the page stays responsive during a search', async () => {
  const { page } = await open('lang=en&art=');
  const session = await page.context().newCDPSession(page);
  await session.send('Performance.enable', { timeDomain: 'threadTicks' });
  const busy = async () => {
    const { metrics } = await session.send('Performance.getMetrics');
    return metrics.find(({ name }) => name === 'TaskDuration').value;
  };
  const [work, start] = [await busy(), performance.now()];
  assert.equal(await settled(page), 'holds');
  const share = (await busy() - work) / ((performance.now() - start) / 1000);
  assert.ok(share < 0.3, `the page used ${Math.round(share * 100)} % of its thread`);
});

test('running out of memory gives a partial verdict', async () => {
  const { page } = await open('lang=en&art=', {}, (target) =>
    target.addInitScript(() => {
      const { postMessage } = Worker.prototype;
      Worker.prototype.postMessage = function (message) {
        if (message.config) message.config.megabytes = 8;
        postMessage.call(this, message);
      };
    }),
  );
  assert.equal(await settled(page), 'unfinished');
  assert.match(await text(page, '#verdict'), /memory set aside is full/);
  assert.match(await text(page, '#detail'), /Nothing breaks within \d+ steps/);
});

test('a checker that cannot load is reported', async () => {
  const { page } = await open('lang=en&art=2', {}, (target) => target.route('**/checker.wasm', (route) => route.abort()));
  assert.equal(await settled(page), 'failed');
  assert.match(await text(page, '#verdict'), /stopped unexpectedly/);
  await page.unroute('**/checker.wasm');
  await page.getByRole('button', { name: 'Run again' }).click();
  await page.waitForFunction(() => document.querySelector('#result').dataset.outcome === 'broken');
});

for (const [width, height] of [[320, 640], [390, 844], [820, 1180], [1920, 1080]]) {
  test(`nothing overflows at ${width} pixels`, async () => {
    for (const art of ['2', '15', '']) {
      const { page } = await open(`lang=fr&art=${art}`, { width, height, hasTouch: width < 800 });
      await settled(page);
      const { page: wide, inner } = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, inner: innerWidth }));
      assert.ok(wide <= inner, `article ${art}: ${wide} > ${inner}`);
      await page.context().close();
    }
  });
}

test('on a phone the diagram follows the cursor', async () => {
  const { page } = await open('lang=fr&art=12', { width: 375, height: 740, hasTouch: true });
  await settled(page);
  assert.equal(await page.locator('#summary').isVisible(), true);
  await page.locator('#summary').click();
  await page.locator('#first').click();
  await page.waitForFunction(() => document.querySelector('.cursor .tag').getBoundingClientRect().top >= 0);
  for (let k = 0; k < 18; k++) await page.locator('#next').click();
  const inside = await page.evaluate(() => {
    const tag = document.querySelector('.cursor .tag').getBoundingClientRect();
    return tag.top >= 0 && tag.bottom <= document.querySelector('#reader').getBoundingClientRect().top;
  });
  assert.ok(inside, 'the cursor left the screen');
});

test('no accessibility rule of axe is broken', async () => {
  for (const [hash, options] of [
    ['lang=fr&art=2&step=5', {}],
    ['lang=en&art=', {}],
    ['lang=en&art=5', {}],
    ['lang=fr&art=15', { width: 375, height: 740, hasTouch: true }],
  ]) {
    const { page } = await open(hash, options);
    await settled(page);
    await page.locator('#settings summary').click();
    await page.evaluate(axe.source);
    const { violations } = await page.evaluate(() => globalThis.axe.run());
    const summary = violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target).join(', ')}`);
    assert.deepEqual(summary, [], hash);
  }
});
