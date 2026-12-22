import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../scripts/build.mjs';
import { checkPage, checkSite } from '../scripts/check.mjs';
import { run } from '../scripts/fetch.mjs';
import { loadSectors } from '../scripts/sectors.mjs';
import { formatCalendarDate, formatUpdated, renderPage } from '../src/render.mjs';

// No test may touch the network.
globalThis.fetch = () => {
  throw new Error('tests must not use the network');
};

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const sectors = loadSectors();
const home = sectors.find((sector) => sector.enabled && sector.home);

const notice = {
  id: '2026-00001',
  title: 'Export controls on aircraft parts',
  agency: 'Industry and Security Bureau',
  published: '2026-12-18',
  url: 'https://www.federalregister.gov/documents/2026/12/18/2026-00001/fake',
};

const sourceDocument = {
  document_number: notice.id,
  title: notice.title,
  publication_date: notice.published,
  html_url: notice.url,
  agencies: [
    { id: 1, name: 'Commerce Department', parent_id: null },
    { id: 2, name: notice.agency, parent_id: 1 },
  ],
};

const answer = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
const goodSource = answer({ count: 1, results: [sourceDocument] });

function tempDir(t) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function saveSnapshot(stateDir, snapshot) {
  mkdirSync(path.join(stateDir, 'headlines'), { recursive: true });
  const file = path.join(stateDir, 'headlines', `${home.id}.json`);
  writeFileSync(file, JSON.stringify(snapshot));
  return file;
}

function page(data = {}) {
  return renderPage({
    sector: { id: home.id, label: home.label },
    data: { lastUpdated: '2026-12-21T21:30:00Z', notices: [notice], ...data },
  });
}

const readPage = (outDir) => readFileSync(path.join(outDir, 'index.html'), 'utf8');

test('a fake source, then build, then check: 0 problems, with the fake title and date on the page', async (t) => {
  const stateDir = tempDir(t);
  const outDir = tempDir(t);
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    return goodSource();
  };

  await run({ stateDir, fetchImpl, pauseMs: 0, now: new Date('2026-12-21T21:30:00Z') });
  build({ stateDir, outDir });
  const result = checkSite(outDir);

  assert.deepEqual(result, { pages: 1, problems: [] });
  const html = readPage(outDir);
  assert.ok(html.includes(notice.title));
  assert.ok(html.includes(`${notice.agency} · Published Dec 18, 2026 · `));
  assert.ok(html.includes('Last updated Mon, Dec 21, 2026, 4:30 PM ET'));
  assert.ok(requests.length > 0);
  for (const { url, init } of requests) {
    assert.ok(url.startsWith('https://www.federalregister.gov/api/v1/documents.json?'));
    assert.deepEqual(init.headers, { 'User-Agent': 'company-coverage/0.1' });
    assert.ok(init.signal instanceof AbortSignal);
  }
});

const failures = [
  ['a source that answers 500', answer({ count: 1, results: [sourceDocument] }, 500)],
  [
    'a source that times out',
    async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    },
  ],
  ['an answer without a numeric count', answer({ results: [sourceDocument] })],
];

for (const [name, fetchImpl] of failures) {
  test(`${name}: run rejects and the snapshot is byte-for-byte unchanged`, async (t) => {
    const stateDir = tempDir(t);
    const file = saveSnapshot(stateDir, { sector: home.id, lastUpdated: '2026-12-18T21:30:00.000Z', notices: [notice] });
    const before = readFileSync(file);

    await assert.rejects(run({ stateDir, fetchImpl, pauseMs: 0 }), /query failed/);

    assert.deepEqual(readFileSync(file), before);
  });
}

test('the update time comes from the last successful fetch, not from a failed run or a rebuild', async (t) => {
  const stateDir = tempDir(t);
  const outDir = tempDir(t);
  await run({ stateDir, fetchImpl: goodSource, pauseMs: 0, now: new Date('2026-12-18T21:30:00Z') });
  await assert.rejects(run({ stateDir, fetchImpl: answer({}, 500), pauseMs: 0, now: new Date('2026-12-21T21:30:00Z') }));

  build({ stateDir, outDir });
  build({ stateDir, outDir });

  assert.ok(readPage(outDir).includes('Last updated Fri, Dec 18, 2026, 4:30 PM ET'));
});

test('formatUpdated shows US Eastern time in winter and in summer', () => {
  assert.equal(formatUpdated('2026-12-21T21:30:00Z'), 'Mon, Dec 21, 2026, 4:30 PM ET');
  assert.equal(formatUpdated('2026-07-01T20:30:00Z'), 'Wed, Jul 1, 2026, 4:30 PM ET');
  assert.equal(formatUpdated(null), null);
  assert.equal(formatUpdated('not a time'), null);
});

test('formatCalendarDate keeps the day as written', () => {
  assert.equal(formatCalendarDate('2026-12-21'), 'Dec 21, 2026');
});

test('with no snapshot the page says the time is not available and that there are no notices yet', (t) => {
  const outDir = tempDir(t);

  build({ stateDir: tempDir(t), outDir });

  const html = readPage(outDir);
  assert.ok(html.includes('Update time not available'));
  assert.ok(html.includes('No notices yet'));
  assert.ok(
    html.includes(
      'They appear after the next scheduled update. You can also search <a href="https://www.federalregister.gov/">FederalRegister.gov</a>.',
    ),
  );
  assert.deepEqual(checkSite(outDir), { pages: 1, problems: [] });
});

test('a title containing a script tag appears as visible text, not as a tag', () => {
  const html = page({ notices: [{ ...notice, title: 'Export rule <script>alert(1)</script>' }] });

  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('Export rule &lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.deepEqual(checkPage(html, { label: home.label }), []);
});

// Fake keys are put together while the test runs, so no key-like text is stored in this public file.
const fakeKeys = {
  Anthropic: ['sk', 'ant', 'api03', 'x'.repeat(40)].join('-'),
  GitHub: ['ghp', 'x'.repeat(36)].join('_'),
  AWS: `AKIA${'X'.repeat(16)}`,
  'private key': ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' '),
};

const addToMain = (extra) => (html) => html.replace('</main>', `${extra}</main>`);

const brokenPages = [
  ['a missing closing line', (html) => html.replace(/<p class="closing">.*<\/p>/, ''), /closing line/],
  ['a missing advice note', (html) => html.replace(/<footer>[\s\S]*<\/footer>/, ''), /advice note/],
  ['a missing noindex tag', (html) => html.replace('<meta name="robots" content="noindex">', ''), /noindex/],
  ['a link to another website', addToMain('<a href="https://example.com/">more</a>'), /example\.com/],
  ['a protocol-relative link', addToMain('<a href="//example.com/">more</a>'), /example\.com/],
  ['an image from another address', addToMain('<img src="https://example.com/a.png" alt="">'), /example\.com/],
  ['the visible text undefined', addToMain('<p>Published undefined</p>'), /undefined/],
  ...Object.entries(fakeKeys).map(([kind, key]) => [`a ${kind} key-like string`, addToMain(`<p>${key}</p>`), /key/]),
];

for (const [name, breakPage, expected] of brokenPages) {
  test(`checkPage reports ${name}`, () => {
    const good = page();
    const broken = breakPage(good);
    assert.notEqual(broken, good);
    assert.deepEqual(checkPage(good, { label: home.label }), []);

    const problems = checkPage(broken, { label: home.label });

    assert.ok(problems.some((problem) => expected.test(problem)), `no matching problem in ${JSON.stringify(problems)}`);
  });
}

test('a real title that uses the word null does not block the page', () => {
  const html = page({ notices: [{ ...notice, title: 'Declaring an earlier export order null and void' }] });

  assert.deepEqual(checkPage(html, { label: home.label }), []);
});

test('checkSite reports a folder with no page', (t) => {
  const result = checkSite(tempDir(t));

  assert.equal(result.pages, 0);
});

test('build refuses to empty the project folder', (t) => {
  assert.throws(() => build({ stateDir: tempDir(t), outDir: ROOT }), /refusing to empty/);
});

test('no sector id or label from config/sectors appears in any file under src/ or scripts/', () => {
  const names = sectors
    .flatMap((sector) => [sector, ...(sector.subSectors ?? [])])
    .flatMap(({ id, label }) => [id.toLowerCase(), label.toLowerCase()]);

  for (const folder of ['src', 'scripts']) {
    for (const file of readdirSync(path.join(ROOT, folder), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const text = readFileSync(path.join(file.parentPath, file.name), 'utf8').toLowerCase();
      for (const name of names) assert.ok(!text.includes(name), `${folder}/${file.name} names "${name}"`);
    }
  }
});
