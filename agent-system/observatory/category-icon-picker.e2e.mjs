import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('Category icon gallery edits, filters, preserves, and clears the saved glyph', { timeout: 35_000 }, async t => {
  const entry = fileURLToPath(new URL('./src/', import.meta.url));
  const { outputFiles } = await build({
    stdin: { contents: `import { createRoot } from 'react-dom/client';
      import { CategoryIconPicker } from './category-icon-picker.jsx';
      const current = new URLSearchParams(location.search).get('icon');
      createRoot(document.getElementById('root')).render(<form>
        <label>Category name <input name="name" defaultValue="Demo"/></label>
        <CategoryIconPicker defaultValue={current} />
        <button type="submit">Save category</button>
      </form>);`, resolveDir: entry, loader: 'jsx' },
    jsx: 'automatic', bundle: true, write: false, outfile: 'fixture.js',
  });
  const assets = Object.fromEntries(outputFiles.map(file => [basename(file.path), file.text]));
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path === '/') return response.writeHead(200, { 'content-type': 'text/html' })
      .end('<meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><main id="root"></main><script src="/fixture.js"></script>');
    const filename = path.slice(1);
    if (!Object.hasOwn(assets, filename)) return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': filename.endsWith('.css') ? 'text/css' : 'text/javascript' }).end(assets[filename]);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser = await chromium.launch({ headless: true, ...(process.env.OBSERVATORY_BROWSER_EXECUTABLE ?
    { executablePath: process.env.OBSERVATORY_BROWSER_EXECUTABLE } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 820 }, reducedMotion: 'reduce' });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const formValue = () => page.locator('form').evaluate(form => new FormData(form).get('icon'));
  await page.goto(origin + '/?icon=' + encodeURIComponent('🧸'));
  const gallery = page.getByRole('group', { name: 'Category icon' });
  await gallery.getByText('Current custom icon').waitFor();
  assert.equal(await formValue(), '🧸');
  const search = gallery.getByRole('searchbox', { name: 'Search category icons' });
  await search.fill('brain');
  assert.equal(await gallery.getByRole('button', { name: 'Compass' }).count(), 0);
  await search.press('ArrowDown');
  const brain = gallery.getByRole('button', { name: 'Brain' });
  assert.equal(await brain.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Space');
  assert.equal(await formValue(), '🧠');
  assert.equal(await brain.getAttribute('aria-pressed'), 'true');
  await search.fill('no matching icon');
  await gallery.getByText('No icons match your search.').waitFor();
  assert.equal(await formValue(), '🧠');
  await gallery.getByRole('button', { name: 'No icon' }).click();
  assert.equal(await formValue(), '');
  await search.clear();
  await search.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  const focused = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
  assert.ok(focused && focused !== 'Compass');
  await page.keyboard.press('Enter');
  assert.ok(await formValue());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.goto(origin + '/?icon=' + encodeURIComponent('🧭'));
  await gallery.getByRole('button', { name: 'Compass', pressed: true }).waitFor();
  assert.equal(await formValue(), '🧭');
});
