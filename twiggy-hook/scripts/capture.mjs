import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const link = process.argv[2];
if (!link) throw new Error('Provide the Twiggy site URL.');
const site = new URL(link);
if (site.protocol !== 'https:' && site.protocol !== 'http:') throw new Error('The site URL must use HTTP or HTTPS.');

const executablePath = [
  process.env.EDGE_PATH,
  process.env['ProgramFiles(x86)'] && `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
  process.env.ProgramFiles && `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
].find((path) => path && existsSync(path));
if (!executablePath) throw new Error('Set EDGE_PATH to the installed Microsoft Edge executable.');

const browser = await chromium.launch({ executablePath, headless: false });

try {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 780 },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const response = await page.goto(site.href, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  if (!response?.ok()) throw new Error(`${site.href} answered ${response?.status()}`);

  console.log('Sign in in the opened browser window. Screenshots start after the Log out button appears.');
  await page.getByRole('button', { name: 'Log out' }).waitFor({ state: 'visible', timeout: 180_000 });
  await page.waitForTimeout(800);

  const conversation = page.locator('.conversation');
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    const pane = document.querySelector('.conversation');
    if (pane) pane.scrollTop = 0;
  });
  await page.screenshot({ path: 'public/brand/page-0.png' });
  await conversation.evaluate((pane) => { pane.scrollTop = Math.floor((pane.scrollHeight - pane.clientHeight) / 2); });
  await page.screenshot({ path: 'public/brand/page-1.png' });
  await conversation.evaluate((pane) => { pane.scrollTop = pane.scrollHeight; });
  await page.screenshot({ path: 'public/brand/page-2.png' });

  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
    window.scrollTo(0, 0);
    const pane = document.querySelector('.conversation');
    if (pane) pane.scrollTop = 0;
  });
  await page.screenshot({ path: 'public/brand/page-3.png' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });

  await page.setViewportSize({ width: 402, height: 900 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'public/brand/phone.png' });
  const logoBox = await page.locator('.brand-mark').first().boundingBox();
  if (!logoBox) throw new Error('Could not locate the Twiggy logo in the phone view.');

  const logo = readFileSync('public/brand/logo.png').toString('base64');
  const ascii = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = `data:image/png;base64,${source}`;
    await image.decode();
    const ratio = image.naturalWidth / image.naturalHeight;
    const canvas = Object.assign(document.createElement('canvas'), ratio > 1
      ? { width: 1024, height: Math.round(1024 / ratio) }
      : { width: Math.round(1024 * ratio), height: 1024 });
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let x0 = canvas.width, y0 = canvas.height, x1 = 0, y1 = 0;
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const i = (y * canvas.width + x) * 4;
        if (pixels[i + 3] < 128) continue;
        const [red, green, blue] = [pixels[i], pixels[i + 1], pixels[i + 2]];
        if (red > 242 && green > 242 && blue > 242) continue;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
    const width = x1 - x0 + 1;
    const height = y1 - y0 + 1;
    const trimmed = Object.assign(document.createElement('canvas'), { width, height });
    trimmed.getContext('2d').drawImage(canvas, x0, y0, width, height, 0, 0, width, height);
    const columns = 84;
    const rows = Math.max(1, Math.round((columns * 0.6 * height) / width));
    const small = Object.assign(document.createElement('canvas'), { width: columns, height: rows });
    const smallContext = small.getContext('2d', { willReadFrequently: true });
    smallContext.drawImage(trimmed, 0, 0, columns, rows);
    const reduced = smallContext.getImageData(0, 0, columns, rows).data;
    return Array.from({ length: rows }, (_, y) => Array.from({ length: columns }, (_, x) => {
      const i = (y * columns + x) * 4;
      if (reduced[i + 3] < 90 || (reduced[i] > 242 && reduced[i + 1] > 242 && reduced[i + 2] > 242)) return ' ';
      return '@#%*+=-:. '[Math.min(8, Math.floor(((reduced[i] * 0.3 + reduced[i + 1] * 0.59 + reduced[i + 2] * 0.11) / 256) * 9))];
    }).join(''));
  }, logo);
  writeFileSync('public/brand/ascii.json', JSON.stringify(ascii));
  console.log(JSON.stringify({ screenshots: 5, phoneLogo: { x: logoBox.x + logoBox.width / 2, y: logoBox.y + logoBox.height / 2 } }));
  await context.close();
} finally {
  await browser.close();
}
