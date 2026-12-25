// Takes the screenshots of the README files and the preview shown by sites that
// quote the page. CHROME may give the path of a browser.
import { chromium } from 'playwright-core';

import { serve } from './serve.mjs';

const root = new URL('../', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const SHOTS = [
  { path: 'docs/page-en.png', hash: 'art=12&lang=en', width: 1400, height: 1200, scale: 1.5 },
  { path: 'docs/page-fr.png', hash: 'art=12&lang=fr', width: 1400, height: 1200, scale: 1.5 },
  { path: 'web/preview.png', hash: 'art=2&lang=en', width: 1300, height: 680, scale: 1 },
];

const server = await serve(0);
const chrome = process.env.CHROME;
const browser = await chromium.launch(chrome ? { executablePath: chrome } : { channel: 'chrome' });
for (const { path, hash, width, height, scale } of SHOTS) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: 'reduce' });
  await page.goto(`http://localhost:${server.address().port}/contre-exemple/#${hash}`);
  await page.waitForFunction(() => document.querySelector('#result').dataset.outcome === 'broken');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: root + path });
  await page.close();
}
await browser.close();
server.close();
