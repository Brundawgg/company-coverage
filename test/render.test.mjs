// The finished page: every slot, every missing-content case, and the sample content itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from '../scripts/build.mjs';
import { checkPage, checkSite } from '../scripts/check.mjs';
import { loadSectors } from '../scripts/sectors.mjs';
import { renderPage } from '../src/render.mjs';

// No test may touch the network.
globalThis.fetch = () => {
  throw new Error('tests must not use the network');
};

const home = loadSectors().find((sector) => sector.enabled && sector.home);
const sector = { id: home.id, label: home.label };
const contentUrl = new URL(`../content/${home.id}.sample.json`, import.meta.url);
const loadContent = () => JSON.parse(readFileSync(contentUrl, 'utf8'));

const NOTICE =
  'Sample page. The stories and the featured company are invented to show the layout. Only the Federal Register list is real.';
const NO_SOURCE = 'No source. This is an invented example.';
const NO_COMPANY = 'No featured company yet. It will appear here once one is written.';
const SAMPLE_WORD = /\b(Example|Sample|Demo|Placeholder)\b/;

const notice = {
  id: '2026-00001',
  title: 'Export controls on aircraft parts',
  agency: 'Industry and Security Bureau',
  published: '2026-12-18',
  url: 'https://www.federalregister.gov/documents/2026/12/18/2026-00001/fake',
};

const story = (overrides = {}) => ({
  id: 'one',
  sample: true,
  type: 'Deal',
  status: 'Announced',
  headline: 'Example headline',
  written: '2026-12-21',
  what: 'What happened text.',
  why: 'Why it matters text.',
  helps: 'who gains text.',
  hurts: 'who loses text.',
  sources: [],
  ...overrides,
});

const company = (overrides = {}) => ({
  id: 'co',
  sample: true,
  name: 'Example Company',
  ownership: 'Private',
  subSector: 'Some group',
  size: null,
  whyFeatured: 'Why featured text.',
  whatItDoes: 'What it does text.',
  howItMakesMoney: ['First money text.', 'Second money text.'],
  written: '2026-12-21',
  sources: [],
  ...overrides,
});

const realStory = (overrides = {}) =>
  story({
    sample: false,
    headline: 'A maker reports results',
    sources: [
      { publisher: 'First Publisher', url: 'https://publisher.example/one' },
      { publisher: 'Second Publisher', url: 'https://publisher.example/two' },
    ],
    ...overrides,
  });

const page = (data = {}) =>
  renderPage({
    sector,
    data: { lastUpdated: '2026-12-21T21:30:00Z', notices: [notice], stories: [story()], company: company(), ...data },
  });

const check = (html) => checkPage(html, { label: home.label });
const count = (text, part) => text.split(part).length - 1;
const articles = (html) => html.match(/<article[\s\S]*?<\/article>/g) ?? [];
const companyBlock = (html) => html.match(/<section class="company[\s\S]*?<\/section>/)?.[0];

function inOrder(text, parts) {
  let at = -1;
  for (const part of parts) {
    const next = text.indexOf(part, at + 1);
    assert.ok(next > at, `"${part}" is missing or out of order`);
    at = next;
  }
}

function tempDir(t) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function buildPage(t, options = {}) {
  const outDir = tempDir(t);
  build({ stateDir: tempDir(t), outDir, ...options });
  return {
    html: readFileSync(path.join(outDir, 'index.html'), 'utf8'),
    data: JSON.parse(readFileSync(path.join(outDir, 'data', `${home.id}.json`), 'utf8')),
  };
}

test('the page runs masthead, sample notice, headline list, stories, company, closing line, footer note', () => {
  inOrder(page(), [
    '<h1>Company Coverage</h1>',
    NOTICE,
    '<h2>Latest from the Federal Register</h2>',
    '<h2>Stories (samples)</h2>',
    '<h2>Featured company (sample)</h2>',
    'class="closing"',
    '<footer>',
  ]);
});

test('a sample story shows label, headline, meta, what, why, helps, hurts and the no-source line in order', () => {
  const [html] = articles(page());
  assert.ok(html, 'the page has no story article');

  inOrder(html, [
    'Sample, not real news',
    '<h3>Example headline</h3>',
    'Deal · Announced · Sample written Dec 21, 2026',
    'What happened text.',
    'Why it matters text.',
    '<strong>Helps:</strong> who gains text.',
    '<strong>Hurts:</strong> who loses text.',
    NO_SOURCE,
  ]);
  assert.ok(!html.includes('<a '));
});

test('a story with no helps and no hurts shows neither word and leaves no empty line', () => {
  const [html] = articles(page({ stories: [story({ helps: null, hurts: null })] }));
  assert.ok(html, 'the page has no story article');

  assert.ok(!html.includes('Helps'));
  assert.ok(!html.includes('Hurts'));
  assert.ok(!/<p[^>]*>\s*<\/p>/.test(html));
  assert.ok(!/\n\s*\n/.test(html));
});

test('a theme with no status shows no doubled separator', () => {
  const html = page({ stories: [story({ type: 'Theme', status: null })] });

  assert.ok(html.includes('>Theme · Sample written Dec 21, 2026<'), 'wrong meta line for a theme');
  assert.ok(!html.includes('·  ·'));
  assert.ok(!html.includes('· ·'));
});

test('a real story shows Sources with one link per source, no sample label, and the label Stories', () => {
  const html = page({ stories: [realStory()], company: company({ sample: false, sources: [] }) });
  const [article] = articles(html);
  assert.ok(article, 'the page has no story article');

  assert.ok(html.includes('<h2>Stories</h2>'));
  assert.ok(!html.includes('Stories (samples)'));
  assert.ok(!article.includes('Sample'));
  assert.ok(!article.includes(NO_SOURCE));
  assert.ok(article.includes('Deal · Announced · Written Dec 21, 2026'));
  assert.ok(
    article.includes(
      'Sources: <a href="https://publisher.example/one">First Publisher</a>, <a href="https://publisher.example/two">Second Publisher</a>',
    ),
  );
  assert.deepEqual(check(html), []);
});

test('a source address that is not https is shown as a name, not as a link', () => {
  const html = page({
    stories: [
      realStory({
        sources: [
          { publisher: 'Script Publisher', url: 'javascript:alert(1)' },
          { publisher: 'Plain Publisher', url: 'http://publisher.example/' },
        ],
      }),
    ],
  });
  const [article] = articles(html);
  assert.ok(article, 'the page has no story article');

  assert.ok(article.includes('Sources: Script Publisher, Plain Publisher'));
  assert.ok(!article.includes('<a '));
  assert.ok(!html.includes('javascript:'));
});

test('markup in any story or company field appears as text, not as tags', () => {
  const bad = '<img src=x onerror=alert(1)>';
  const html = page({
    stories: [
      realStory({
        type: bad,
        status: bad,
        headline: bad,
        what: bad,
        why: bad,
        helps: bad,
        hurts: bad,
        sources: [{ publisher: bad, url: 'https://publisher.example/"><img src=x>' }],
      }),
    ],
    company: company({
      name: bad,
      ownership: bad,
      subSector: bad,
      size: bad,
      whyFeatured: bad,
      whatItDoes: bad,
      howItMakesMoney: [bad, bad],
    }),
  });

  assert.ok(!html.includes('<img'));
  assert.equal(count(html, '&lt;img src=x onerror=alert(1)&gt;'), 16);
});

test('the company shows label, name, snapshot line, three run-in headings and the source line in order', () => {
  const html = companyBlock(page());
  assert.ok(html, 'the page has no company section');

  inOrder(html, [
    '<h2>Featured company (sample)</h2>',
    'Sample, not a real company',
    '<h3>Example Company</h3>',
    'Private · Some group · Size: not disclosed',
    '<h4>Why it is featured</h4>',
    'Why featured text.',
    '<h4>What it does</h4>',
    'What it does text.',
    '<h4>How it makes money</h4>',
    'First money text.',
    'Second money text.',
    `${NO_SOURCE} Sample written Dec 21, 2026.`,
  ]);
  assert.ok(!html.includes('<a '));
});

test('a company with no size reads "Size: not disclosed", and a known size is shown', () => {
  assert.ok(page().includes('Size: not disclosed'), 'an unknown size is not stated');
  assert.ok(page({ company: company({ size: 'about 900 staff' }) }).includes('Size: about 900 staff'));
});

test('with no company there is no company section, the news is full width, and the no-company line appears once', () => {
  const html = page({ company: null });

  assert.equal(count(html, NO_COMPANY), 1);
  assert.ok(html.includes('<div class="news full">'));
  assert.equal(companyBlock(html), undefined);
  assert.ok(!html.includes('Featured company'));
});

test('with a company the news column is not marked full width and the no-company line is absent', () => {
  const html = page();

  assert.ok(html.includes('<div class="news">'), 'the news column is missing');
  assert.ok(!html.includes(NO_COMPANY));
});

test('the sample notice shows when any content is a sample, and is absent when none is', () => {
  const real = company({ sample: false });

  assert.equal(count(page(), NOTICE), 1);
  assert.equal(count(page({ stories: [realStory()] }), NOTICE), 1);
  assert.equal(count(page({ company: real }), NOTICE), 1);
  assert.equal(count(page({ stories: [realStory()], company: real }), NOTICE), 0);
});

test('six stories in: five shown, in file order, on every build', () => {
  const stories = [1, 2, 3, 4, 5, 6].map((number) => story({ id: `s${number}`, headline: `Sample story ${number}` }));
  const html = page({ stories });

  const shown = [...html.matchAll(/<h3>(Sample story \d)<\/h3>/g)].map((match) => match[1]);
  assert.deepEqual(shown, ['Sample story 1', 'Sample story 2', 'Sample story 3', 'Sample story 4', 'Sample story 5']);
  assert.equal(page({ stories }), html);
});

test('nothing on the page collapses, runs a script or offers "read more"', () => {
  const html = page();

  assert.equal(articles(html).length, 1);
  assert.ok(!/<details|<summary|<script|read more/i.test(html));
});

const words = (...texts) =>
  texts
    .flat()
    .filter(Boolean)
    .join(' ')
    .split(/\s+/)
    .filter(Boolean).length;

test('the sample content has four stories and one company in the agreed shape', () => {
  const { stories, company: featured } = loadContent();

  assert.deepEqual(
    stories.map((item) => item.headline),
    [
      'Example Freight Co. agrees to buy Demo Trucking for $1.2 billion',
      'Sample Aerospace raises its full-year sales forecast as orders build',
      'Placeholder Tool Works says a proposed steel duty would raise its costs',
      'Demo Building Supply is reported to be exploring a sale',
    ],
  );
  assert.deepEqual(
    stories.map((item) => [item.type, item.status]),
    [
      ['Deal', 'Announced'],
      ['Company news', 'Announced'],
      ['Theme', null],
      ['Deal', 'Reported'],
    ],
  );
  for (const item of [...stories, featured]) {
    assert.equal(item.sample, true);
    assert.match(item.written, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(item.sources, []);
    assert.match(item.headline ?? item.name, SAMPLE_WORD);
  }
  assert.equal(featured.name, 'Example Industrial Holdings');
  assert.equal(featured.ownership, 'Private');
  assert.equal(featured.size, null);
  assert.equal(featured.howItMakesMoney.length, 2);
});

test('sample story lengths: stories 1, 2 and 4 are 80 to 115 words, story 3 is 116 to 130', () => {
  const lengths = loadContent().stories.map((item) => words(item.what, item.why, item.helps, item.hurts));
  const limits = [
    [80, 115],
    [80, 115],
    [116, 130],
    [80, 115],
  ];

  assert.equal(lengths.length, limits.length);
  limits.forEach(([low, high], at) => {
    assert.ok(lengths[at] >= low && lengths[at] <= high, `story ${at + 1} is ${lengths[at]} words`);
  });
});

test('the sample company write-up is 250 to 300 words and defines aftermarket', () => {
  const { company: featured } = loadContent();
  const length = words(featured.whyFeatured, featured.whatItDoes, featured.howItMakesMoney);

  assert.ok(length >= 250 && length <= 300, `the write-up is ${length} words`);
  assert.match(
    featured.howItMakesMoney.join(' '),
    /aftermarket, meaning parts and service sold for equipment already in use/,
  );
});

test('the sample content has no em dash and no link, and story 4 gives no dollar figure', () => {
  const raw = readFileSync(contentUrl, 'utf8');
  const [, , , last] = loadContent().stories;

  assert.ok(!raw.includes('—'));
  assert.ok(!/https?:|www\./i.test(raw));
  const text = [last.what, last.why, last.headline].join(' ');
  assert.ok(!text.includes('$'));
  assert.ok(text.includes('not disclosed'));
  assert.equal(last.helps, null);
  assert.equal(last.hurts, null);
});

test('the built page carries the four sample stories and the company, each labelled', (t) => {
  const { html, data } = buildPage(t);

  assert.equal(count(html, 'Sample, not real news'), 4);
  assert.equal(count(html, 'Sample, not a real company'), 1);
  assert.equal(count(html, NOTICE), 1);
  assert.deepEqual(check(html), []);
  assert.deepEqual(data.stories, loadContent().stories);
  assert.deepEqual(data.company, loadContent().company);
});

test('only the named content fields reach the published files', (t) => {
  const contentDir = tempDir(t);
  writeFileSync(
    path.join(contentDir, `${home.id}.sample.json`),
    JSON.stringify({
      draftNotes: 'private note',
      stories: [{ ...story(), draftNotes: 'private note' }],
      company: { ...company(), draftNotes: 'private note' },
    }),
  );

  const { html, data } = buildPage(t, { contentDir });

  assert.equal(articles(html).length, 1);
  assert.ok(!JSON.stringify(data).includes('private note'));
});

test('with the content file removed the page has no samples and no sample notice', (t) => {
  const contentDir = tempDir(t);
  mkdirSync(contentDir, { recursive: true });

  const { html, data } = buildPage(t, { contentDir });

  assert.deepEqual([data.stories, data.company], [[], null]);
  assert.ok(!/sample/i.test(html.replace(/<style[\s\S]*?<\/style>/, '')), 'sample wording is left on the page');
  assert.equal(count(html, NO_COMPANY), 1);
  assert.deepEqual(check(html), []);
});

test('src/render.mjs holds no story or company text', () => {
  const source = readFileSync(new URL('../src/render.mjs', import.meta.url), 'utf8');
  const { stories, company: featured } = loadContent();
  const texts = [
    ...stories.flatMap((item) => [item.headline, item.what, item.why, item.helps, item.hurts]),
    featured.name,
    featured.whyFeatured,
    featured.whatItDoes,
    ...featured.howItMakesMoney,
  ].filter(Boolean);

  assert.equal(stories.length, 4);
  for (const text of texts) assert.ok(!source.includes(text.slice(0, 30)), `render.mjs holds "${text.slice(0, 30)}"`);
});

const brokenSamples = [
  [
    'a sample story without its label',
    (html) => html.replace('<p class="sample-label">Sample, not real news</p>', ''),
    /label/,
  ],
  [
    'a sample company without its label',
    (html) => html.replace('<p class="sample-label">Sample, not a real company</p>', ''),
    /label/,
  ],
  [
    'a link inside a sample story',
    (html) => html.replace('Why it matters text.', '<a href="/more">Why it matters text.</a>'),
    /link/,
  ],
  [
    'a link inside the sample company',
    (html) => html.replace('Why featured text.', '<a href="/more">Why featured text.</a>'),
    /link/,
  ],
  [
    'a sample headline without one of the four words',
    (html) => html.replace('<h3>Example headline</h3>', '<h3>Freight firm buys a rival</h3>'),
    /Example, Sample, Demo or Placeholder/,
  ],
  [
    'a sample company name without one of the four words',
    (html) => html.replace('<h3>Example Company</h3>', '<h3>Harbor Holdings</h3>'),
    /Example, Sample, Demo or Placeholder/,
  ],
  ['samples without the notice', (html) => html.replace(NOTICE, ''), /sample notice/],
];

for (const [name, breakPage, expected] of brokenSamples) {
  test(`checkPage reports ${name}`, () => {
    const good = page();
    const broken = breakPage(good);
    assert.notEqual(broken, good, 'the page does not hold the part to break');
    assert.deepEqual(check(good), []);

    const problems = check(broken);

    assert.ok(problems.some((problem) => expected.test(problem)), `no matching problem in ${JSON.stringify(problems)}`);
  });
}

test('checkPage still refuses a link to another website outside a real source line', () => {
  const html = page({ stories: [realStory()], company: null });
  const broken = html.replace('Why it matters text.', '<a href="https://publisher.example/three">Why.</a>');

  assert.notEqual(broken, html, 'the page has no story text');
  assert.ok(check(broken).some((problem) => /link to another website/.test(problem)));
});

// The design. Colors are the twelve the design contract allows, six per theme.
const COLORS = [
  ['--paper', '#FFFFFF', '#121212'],
  ['--surface', '#F4F4F1', '#1D1D1C'],
  ['--accent', '#1A4B84', '#93BCEB'],
  ['--ink', '#1A1A1A', '#E8E6E1'],
  ['--muted', '#56565A', '#A9A7A1'],
  ['--rule', '#C9C9C4', '#3D3D3A'],
];
const stylesheet = () => readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const styled = (styles = stylesheet()) =>
  renderPage({
    sector,
    styles,
    data: { lastUpdated: '2026-12-21T21:30:00Z', notices: [notice], stories: [story()], company: company() },
  });

test('the stylesheet sets the six light colors, then the six dark ones when the device is dark', () => {
  const [light, dark] = stylesheet().split('@media (prefers-color-scheme: dark)');

  assert.ok(dark, 'there is no dark rule');
  for (const [name, lightValue, darkValue] of COLORS) {
    assert.ok(light.includes(`${name}: ${lightValue};`), `${name} is not ${lightValue} in light`);
    assert.ok(dark.includes(`${name}: ${darkValue};`), `${name} is not ${darkValue} in dark`);
  }
  assert.ok(light.includes('color-scheme: light dark;'));
  const allowed = new Set(COLORS.flatMap(([, ...values]) => values));
  for (const color of stylesheet().match(/#[0-9a-f]{3,8}\b/gi)) assert.ok(allowed.has(color), `${color} is not allowed`);
});

test('two columns start at 900px, and nothing is clamped, cut off, boxed round or moving', () => {
  const css = stylesheet();

  assert.ok(css.includes('@media (min-width: 900px)'));
  assert.ok(css.includes('grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);'));
  assert.ok(css.includes('overflow-wrap: anywhere;'));
  assert.ok(
    !/line-clamp|text-overflow|(^|[;{\s])(max-)?height\s*:|radius|shadow|gradient|animation|transition|position\s*:/.test(css),
  );
  assert.deepEqual([...new Set(css.match(/font-weight:\s*[^;]+/g))].sort(), ['font-weight: 700']);
});

test('the built page inlines the stylesheet under a policy that allows only that style', (t) => {
  const { html } = buildPage(t);
  const css = stylesheet();
  const hash = createHash('sha256').update(css).digest('base64');

  assert.ok(html.includes(`<style>${css}</style>`), 'the stylesheet is not inlined');
  assert.ok(
    html.includes(
      `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">`,
    ),
  );
  assert.deepEqual(check(html), []);
  assert.ok(!/<(script|link|img|iframe)\b|url\(|@import|@font-face/i.test(html));
});

const brokenStyles = [
  ['a color outside the twelve', (css) => `${css}footer { color: #008000; }\n`, /color/],
  ['the accent used on something that is not a link', (css) => `${css}h2 { color: var(--accent); }\n`, /accent/],
  ['no rule for 900px', (css) => css.replace('(min-width: 900px)', '(min-width: 901px)'), /900px/],
  ['no dark rule', (css) => css.replace('(prefers-color-scheme: dark)', 'print'), /dark/],
  ['a line clamp', (css) => `${css}h3 { -webkit-line-clamp: 2; }\n`, /cut off/],
  ['an ellipsis', (css) => `${css}h3 { text-overflow: ellipsis; }\n`, /cut off/],
  ['a fixed-height text box', (css) => `${css}.story { height: 40px; }\n`, /cut off/],
];

for (const [name, breakStyles, expected] of brokenStyles) {
  test(`checkPage reports ${name}`, () => {
    const broken = breakStyles(stylesheet());
    assert.notEqual(broken, stylesheet());
    assert.deepEqual(check(styled()), []);

    const problems = check(styled(broken));

    assert.ok(problems.some((problem) => expected.test(problem)), `no matching problem in ${JSON.stringify(problems)}`);
  });
}

test('checkPage reports a style that no longer matches the policy, and a missing policy', () => {
  const good = styled();
  const changed = good.replace('</style>', 'footer { margin-top: 8px; }\n</style>');
  const removed = good.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');

  for (const broken of [changed, removed]) {
    assert.notEqual(broken, good);
    assert.ok(check(broken).some((problem) => /security policy/.test(problem)));
  }
});

test('checkSite reports a published page that has no stylesheet', (t) => {
  const outDir = tempDir(t);
  writeFileSync(path.join(outDir, 'index.html'), page());

  assert.ok(checkSite(outDir).problems.some((problem) => /no stylesheet/.test(problem)));
});
