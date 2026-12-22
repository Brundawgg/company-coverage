// The sector tabs: which appear, where they lead, and what a sector with nothing yet shows.
// The sectors here are made up, so these tests do not change when a real one is switched on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from '../scripts/build.mjs';
import { checkSite } from '../scripts/check.mjs';

// No test may touch the network.
globalThis.fetch = () => {
  throw new Error('tests must not use the network');
};

const gamma = { id: 'gamma', label: 'Gamma', order: 1, enabled: true, home: true };
const alpha = { id: 'alpha', label: 'Alpha & Beta', order: 2, enabled: true, home: false };
const delta = { id: 'delta', label: 'Delta', order: 3, enabled: false, home: false };
// Listed out of order on purpose: the order number decides, not the list.
const THREE = [delta, alpha, gamma];

const NOTICE = {
  id: '2026-00001',
  title: 'Export controls on aircraft parts',
  agency: 'Industry and Security Bureau',
  published: '2026-12-18',
  url: 'https://www.federalregister.gov/documents/2026/12/18/2026-00001/fake',
};

function tempDir(t) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

// Builds with made-up sectors. Only the sectors named in `fetched` have a saved snapshot.
function buildSite(t, sectors, fetched = [gamma.id]) {
  const stateDir = tempDir(t);
  const outDir = tempDir(t);
  mkdirSync(path.join(stateDir, 'headlines'), { recursive: true });
  for (const id of fetched) {
    const snapshot = { sector: id, lastUpdated: '2026-12-21T21:30:00Z', notices: [NOTICE] };
    writeFileSync(path.join(stateDir, 'headlines', `${id}.json`), JSON.stringify(snapshot));
  }
  build({ stateDir, outDir, sectors, contentDir: tempDir(t) });
  return outDir;
}

const read = (outDir, file) => readFileSync(path.join(outDir, file), 'utf8');

function tabsOf(html) {
  const rows = [...html.matchAll(/<nav\b[^>]*>([\s\S]*?)<\/nav>/g)];
  assert.equal(rows.length, 1, `the page has ${rows.length} tab rows, not 1`);
  return [...rows[0][1].matchAll(/<a href="([^"]*)"( aria-current="page")?>([^<]*)<\/a>/g)].map(
    ([, href, current, label]) => ({ href, label, current: Boolean(current) }),
  );
}

const count = (text, part) => text.split(part).length - 1;

test('two of three sectors switched on: two tabs in order, and nothing at all for the third', (t) => {
  const outDir = buildSite(t, THREE);

  for (const file of ['index.html', 'alpha/index.html']) {
    const html = read(outDir, file);
    assert.deepEqual(tabsOf(html).map((tab) => tab.label), ['Gamma', 'Alpha &amp; Beta']);
    assert.ok(!/delta/i.test(html), `${file} mentions the switched-off sector`);
  }
  assert.ok(!existsSync(path.join(outDir, 'delta')));
  assert.ok(!existsSync(path.join(outDir, 'data', 'delta.json')));
});

test('one sector switched on: one tab, marked as the current page', (t) => {
  const outDir = buildSite(t, [gamma, delta]);

  assert.deepEqual(tabsOf(read(outDir, 'index.html')), [{ href: './', label: 'Gamma', current: true }]);
});

test('the home page is at the root, and no other page is there', (t) => {
  const outDir = buildSite(t, THREE);

  assert.ok(read(outDir, 'index.html').includes('<title>Company Coverage: Gamma</title>'));
  assert.ok(read(outDir, 'alpha/index.html').includes('<title>Company Coverage: Alpha &amp; Beta</title>'));
  assert.ok(!existsSync(path.join(outDir, 'gamma')), 'the home sector also has a folder of its own');
  assert.ok(existsSync(path.join(outDir, 'data', 'gamma.json')));
  assert.ok(existsSync(path.join(outDir, 'data', 'alpha.json')));
});

test('tab links are relative and correct from the root page and from a sector page one folder down', (t) => {
  const outDir = buildSite(t, THREE);
  const site = 'https://host.test/repository/';
  const pages = [
    ['index.html', site],
    ['alpha/index.html', `${site}alpha/`],
  ];

  for (const [file, address] of pages) {
    const tabs = tabsOf(read(outDir, file));
    for (const { href } of tabs) assert.ok(!/^(\/|[a-z]+:)/i.test(href), `${href} is not relative`);
    assert.deepEqual(
      tabs.map(({ href }) => new URL(href, address).href),
      [site, `${site}alpha/`],
    );
  }
});

test('exactly one tab per page has aria-current="page", and it is the sector of that page', (t) => {
  const outDir = buildSite(t, THREE);

  for (const [file, label] of [
    ['index.html', 'Gamma'],
    ['alpha/index.html', 'Alpha &amp; Beta'],
  ]) {
    const html = read(outDir, file);
    // The row's script also names the attribute, so only tags are counted.
    assert.equal(html.match(/<a [^>]*aria-current="page"/g).length, 1);
    assert.deepEqual(tabsOf(html).filter((tab) => tab.current).map((tab) => tab.label), [label]);
  }
});

test('a label with an ampersand is escaped once', (t) => {
  const html = read(buildSite(t, THREE), 'alpha/index.html');

  assert.ok(html.includes('>Alpha &amp; Beta</a>'));
  assert.ok(!html.includes('&amp;amp;'));
  assert.ok(!html.includes('Alpha & Beta'));
});

test('the tab row sits between the masthead and the page content', (t) => {
  const html = read(buildSite(t, THREE), 'index.html');
  const at = ['</header>', '<nav ', '</nav>', '<main>'].map((part) => html.indexOf(part));

  assert.ok(at.every((place) => place >= 0), `a part is missing: ${at}`);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.ok(html.includes('aria-label="Sectors"'));
});

test('a switched-on sector with no snapshot and no content says it is not set up and links home', (t) => {
  const html = read(buildSite(t, THREE), 'alpha/index.html');

  assert.ok(html.includes('Alpha &amp; Beta is not set up yet.'), 'the message is missing');
  assert.ok(html.includes('<a href="../">Read Gamma</a>'), 'the link home is missing');
  assert.ok(!html.includes('Sample page.'));
  assert.ok(!html.includes("You're caught up."));
  assert.ok(!html.includes('<section'), 'an empty section is shown');
  assert.ok(!html.includes('No featured company yet.'));
  assert.ok(!html.includes('No notices yet'));
  assert.ok(html.includes('This is not investment advice.'), 'the footer note is missing');
});

test('a sector with a snapshot, or the home sector without one, is not called not set up', (t) => {
  const fetched = read(buildSite(t, THREE, [gamma.id, alpha.id]), 'alpha/index.html');
  const home = read(buildSite(t, THREE, []), 'index.html');

  for (const html of [fetched, home]) {
    assert.ok(!html.includes('is not set up yet'));
    assert.ok(html.includes("You're caught up."));
  }
});

test('the security policy lists the hash of the inline script, and the hash matches', (t) => {
  const outDir = buildSite(t, THREE);

  for (const file of ['index.html', 'alpha/index.html']) {
    const html = read(outDir, file);
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1, `${file} has ${scripts.length} inline scripts, not 1`);
    assert.equal(count(html, '<script'), 1);
    const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
    assert.ok(html.includes(`default-src 'none'; style-src `));
    assert.ok(html.includes(`; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`));
  }
});

test('a page with a single tab carries no script, since there is nothing to bring into view', (t) => {
  const html = read(buildSite(t, [gamma, delta]), 'index.html');

  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('script-src'));
});

function put(outDir, file, text) {
  mkdirSync(path.dirname(path.join(outDir, file)), { recursive: true });
  writeFileSync(path.join(outDir, file), text);
}

const rewrite = (outDir, file, change) => {
  const before = read(outDir, file);
  const after = change(before);
  assert.notEqual(after, before, `${file} was not changed`);
  put(outDir, file, after);
};

test('the page check accepts what the build makes, including a not-set-up page', (t) => {
  assert.deepEqual(checkSite(buildSite(t, THREE), THREE), { pages: 2, problems: [] });
  assert.deepEqual(checkSite(buildSite(t, [gamma, delta]), [gamma, delta]), { pages: 1, problems: [] });
});

// Anything beyond the exact list stops the publish, so a preview can never go out by accident.
const strays = [
  ['a page in a preview folder', 'preview/index.html'],
  ['a page for a switched-off sector', 'delta/index.html'],
  ['a data file for a switched-off sector', 'data/delta.json'],
  ['any other file', 'notes.txt'],
];

for (const [name, file] of strays) {
  test(`the page check reports ${name}`, (t) => {
    const outDir = buildSite(t, THREE);
    put(outDir, file, read(outDir, 'index.html'));

    assert.deepEqual(checkSite(outDir, THREE).problems, [`unexpected file: ${file}`]);
  });
}

test('the page check reports a missing page and the tab that now leads nowhere', (t) => {
  const outDir = buildSite(t, THREE);
  unlinkSync(path.join(outDir, 'alpha', 'index.html'));

  assert.deepEqual(checkSite(outDir, THREE).problems, [
    'missing file: alpha/index.html',
    'index.html: a tab leads to no page: alpha/',
  ]);
});

test('the page check reports the preview folder of another set of switched-on sectors', (t) => {
  const outDir = buildSite(t, THREE);

  const { problems } = checkSite(outDir, [gamma, delta]);

  assert.ok(problems.includes('unexpected file: alpha/index.html'));
  assert.ok(problems.includes('unexpected file: data/alpha.json'));
  assert.ok(problems.some((problem) => /^index\.html: the tabs are not/.test(problem)));
});

const brokenTabs = [
  [
    'tabs out of order',
    (html) => html.replace(/(<a href="\.\/"[^\n]*)\n(<a href="alpha\/"[^\n]*)/, '$2\n$1'),
    /tabs are not the switched-on sectors/,
  ],
  ['no current tab', (html) => html.replace(/(<a [^>]*?) aria-current="page">/, '$1>'), /tabs are not/],
  ['no tab row', (html) => html.replace(/<nav [\s\S]*?<\/nav>/, ''), /row of sector tabs/],
  ['a changed script', (html) => html.replace('row.scrollLeft +=', 'row.scrollLeft -='), /script other than the tab script/],
  [
    'a second script',
    (html) => html.replace('</footer>', '</footer>\n<script src="tabs.js"></script>'),
    /script other than the tab script/,
  ],
];

for (const [name, breakPage, expected] of brokenTabs) {
  test(`the page check reports ${name}`, (t) => {
    const outDir = buildSite(t, THREE);
    rewrite(outDir, 'index.html', breakPage);

    const { problems } = checkSite(outDir, THREE);

    assert.ok(problems.some((problem) => expected.test(problem)), `no matching problem in ${JSON.stringify(problems)}`);
  });
}

test('the page check asks a not-set-up page for its message, and no other page may show it', (t) => {
  const outDir = buildSite(t, THREE);
  rewrite(outDir, 'alpha/index.html', (html) => html.replace(/<p class="not-set-up">.*<\/p>/, ''));
  rewrite(outDir, 'index.html', (html) => html.replace('</main>', '<p class="not-set-up">Gamma is not set up yet.</p></main>'));

  const { problems } = checkSite(outDir, THREE);

  assert.ok(problems.includes('alpha/index.html: missing the not-set-up message and link for Alpha & Beta'));
  assert.ok(problems.includes('index.html: says it is not set up although it has content'));
});
