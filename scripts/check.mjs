// Fails when a built page breaks a page rule, so a broken page is never published.
// Usage: node scripts/check.mjs <folder>
// The wording is repeated here on purpose: a wrong edit in src/ must not also change the check.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { esc } from '../src/render.mjs';
import { loadSectors } from './sectors.mjs';

const SOURCE_PREFIX = 'https://www.federalregister.gov/';

const ADVICE_NOTE =
  'Write-ups are written by AI from the sources linked with them and can contain errors. Check the source before you repeat a fact. This is not investment advice.';

const SAMPLE_NOTICE =
  'Sample page. The stories and the featured company are invented to show the layout. Only the Federal Register list is real.';
const STORY_LABEL = 'Sample, not real news';
const COMPANY_LABEL = 'Sample, not a real company';
// Any one of these marks an item as a sample, so losing one marker does not hide it from the check.
const SAMPLE_MARKS = [STORY_LABEL, COMPANY_LABEL, 'No source. This is an invented example.', 'Sample written '];
const SAMPLE_WORD = /\b(Example|Sample|Demo|Placeholder)\b/;

// The twelve colors of the design, six for light and six for dark.
const COLORS = new Set(
  '#ffffff #f4f4f1 #1a4b84 #1a1a1a #56565a #c9c9c4 #121212 #1d1d1c #93bceb #e8e6e1 #a9a7a1 #3d3d3a'.split(' '),
);

// The one script a page may carry, which brings the current tab into view. Pinned by its hash,
// so a change to it has to be made here on purpose as well.
const TAB_SCRIPT_HASH =
  "'sha256-H18eEQPQPNTlEYpP+DIWS9uhWABQQ+w2OMJmR2nCWWs='";

const UPDATED_LINE =
  /^(Last updated (Mon|Tue|Wed|Thu|Fri|Sat|Sun), (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4}, \d{1,2}:\d{2} (AM|PM) ET|Update time not available)$/;

const KEY_PATTERNS = [
  ['an Anthropic key', /sk-ant-[A-Za-z0-9_-]{16,}/],
  ['a GitHub key', /(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ['an AWS key', /(AKIA|ASIA)[0-9A-Z]{16}/],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

// What a browser would read from an attribute value, so a disguised address is still caught.
function decodeAddress(value) {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_, number) => String.fromCodePoint(Number(number)))
    .replace(/&colon;/gi, ':')
    .replace(/&sol;/gi, '/')
    .replace(/&amp;/gi, '&')
    .replace(/[\t\r\n]/g, '')
    .trim()
    .replaceAll('\\', '/');
}

// Relative means: no scheme such as "https:" or "javascript:", and no leading "//".
const isRelative = (address) => !/^[a-z][a-z0-9+.-]*:/i.test(address) && !address.startsWith('//');

// Every attribute of every tag, as [tag name, attribute name, value].
function attributes(html) {
  const found = [];
  for (const [, tag, body] of html.matchAll(/<([a-z][a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    for (const [, name, double, single, bare] of body.matchAll(/([^\s=/"'<>]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      found.push([tag.toLowerCase(), name.toLowerCase(), decodeAddress(double ?? single ?? bare ?? '')]);
    }
  }
  return found;
}

function addressProblems(html) {
  const problems = [];
  for (const [tag, name, value] of attributes(html)) {
    const loads = ['src', 'srcset', 'poster', 'data'].includes(name) || (tag === 'link' && name === 'href');
    if (loads) {
      const addresses = name === 'srcset' ? value.split(',').map((part) => part.trim()) : [value];
      if (!addresses.every(isRelative)) problems.push(`loads something from another address: ${value}`);
    } else if (name === 'href' && !isRelative(value) && !value.startsWith(SOURCE_PREFIX)) {
      problems.push(`link to another website: ${value}`);
    }
  }
  for (const [, css] of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    if (/(url\(|@import)\s*["']?\s*([a-z][a-z0-9+.-]*:|\/\/)/i.test(css)) {
      problems.push('a style rule loads something from another address');
    }
  }
  return problems;
}

// A value that failed to fill in shows up as one of these words.
function leftoverProblems(html) {
  const visible = html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    // Notice titles are the source's own words and may use "null" in a sentence.
    // A title that is nothing but a leftover value is still caught.
    .replace(/<p class="title">([\s\S]*?)<\/p>/g, (whole, title) =>
      /^(undefined|null|NaN|\[object Object\])?$/.test(title.trim()) ? whole : ' ',
    )
    .replace(/<[^>]*>/g, ' ');
  return [...new Set(visible.match(/\bundefined\b|\bnull\b|\bNaN\b|\[object Object\]/g) ?? [])].map(
    (word) => `the page shows "${word}"`,
  );
}

const STORY_BLOCK = /<article\b([^>]*)>([\s\S]*?)<\/article>/gi;
const COMPANY_BLOCK = /<section\b([^>]*class="company\b[^>]*)>([\s\S]*?)<\/section>/gi;

// Each story and the featured company, with whether it is a sample.
function contentItems(html) {
  const read = (pattern, label) =>
    [...html.matchAll(pattern)].map(([whole, opening, body]) => ({
      whole,
      body,
      label,
      sample: /class="[^"]*\bsample\b/.test(opening) || SAMPLE_MARKS.some((mark) => body.includes(mark)),
    }));

  return [...read(STORY_BLOCK, STORY_LABEL), ...read(COMPANY_BLOCK, COMPANY_LABEL)];
}

// An invented item must be impossible to mistake for news, even seen alone.
function sampleProblems(html) {
  const samples = contentItems(html).filter((item) => item.sample);
  const problems = [];

  for (const { body, label } of samples) {
    const name = body.match(/<h3>([\s\S]*?)<\/h3>/)?.[1].trim() ?? '';
    const shown = name || 'an unnamed item';
    if (!body.includes(`<p class="sample-label">${label}</p>`)) problems.push(`sample without its label: ${shown}`);
    if (/<a[\s>]/i.test(body)) problems.push(`sample holds a link: ${shown}`);
    if (!SAMPLE_WORD.test(name)) {
      problems.push(`sample name needs Example, Sample, Demo or Placeholder: ${shown}`);
    }
  }
  if (samples.length > 0 && !html.includes(`<p class="notice">${SAMPLE_NOTICE}</p>`)) {
    problems.push('samples are shown without the sample notice');
  }
  return problems;
}

// The source line of a real item may link to its publisher, over https only.
function withoutSourceLinks(html) {
  return contentItems(html)
    .filter((item) => !item.sample)
    .reduce((page, { whole }) => {
      const allowed = whole.replace(/<p class="sources">[\s\S]*?<\/p>/g, (line) =>
        line.replace(/<a href="https:\/\/[^"]*">/g, '<a>'),
      );
      return page.replace(whole, () => allowed);
    }, html);
}

const styleBlocks = (html) => [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(([, css]) => css);
const hashOf = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

function policyProblems(html) {
  const styles = styleBlocks(html).map(hashOf);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, text]) => hashOf(text));
  const policy = [
    "default-src 'none'",
    `style-src ${styles.join(' ') || "'none'"}`,
    scripts.length > 0 && `script-src ${scripts.join(' ')}`,
    "base-uri 'none'",
    "form-action 'none'",
  ]
    .filter(Boolean)
    .join('; ');
  const expected = `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">`;

  const problems = [];
  // A script tag written any other way is not matched above, so it is counted here.
  const tags = html.match(/<script\b/gi)?.length ?? 0;
  if (tags !== scripts.length || scripts.length > 1 || scripts.some((hash) => hash !== TAB_SCRIPT_HASH)) {
    problems.push('the page holds a script other than the tab script');
  }
  if (!html.includes(expected)) {
    problems.push('the security policy is missing or does not match the style and script on the page');
  }
  return problems;
}

// Design rules that can be read from the stylesheet itself.
function styleProblems(html) {
  const css = styleBlocks(html).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  if (!css) return [];
  const problems = [];

  for (const color of css.match(/#[0-9a-f]{3,8}\b/gi) ?? []) {
    if (!COLORS.has(color.toLowerCase())) problems.push(`color outside the design: ${color}`);
  }
  // The accent color is for links and the current tab only.
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!body.includes('var(--accent)')) continue;
    for (const selector of selectors.split(',').map((part) => part.trim())) {
      if (!/(^|[\s>+~])a(:[a-z-]+)*$/.test(selector) && !selector.includes('[aria-current="page"]')) {
        problems.push(`accent color used outside links and the current tab: ${selector}`);
      }
    }
  }
  if (!css.includes('@media (min-width: 900px)')) problems.push('the two-column rule at 900px is missing');
  if (!css.includes('@media (prefers-color-scheme: dark)')) problems.push('the dark colors are missing');
  if (/line-clamp|text-overflow|(^|[;{\s])(max-)?height\s*:/.test(css)) {
    problems.push('a style rule could cut off text (line clamp, ellipsis or fixed height)');
  }
  return problems;
}

// `notSetUp` is given for a page whose sector has no data at all: the home sector's label and address.
export function checkPage(html, { label, notSetUp = null }) {
  const problems = [];
  const need = (ok, problem) => {
    if (!ok) problems.push(problem);
  };
  const name = esc(label);

  need(/<html lang="en">/.test(html), 'missing lang="en"');
  const headings = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)];
  need(headings.length === 1 && headings[0][1].trim() === 'Company Coverage', 'needs exactly one h1 reading "Company Coverage"');
  need(/<meta name="viewport" content="[^"]*width=device-width/.test(html), 'missing viewport tag');
  need(/<meta name="robots" content="noindex">/.test(html), 'missing noindex tag');
  need(html.includes(`<title>Company Coverage: ${name}</title>`), 'missing or wrong title');
  need(/<meta name="description" content="[^"]+">/.test(html), 'missing description');
  need(/<meta property="og:title" content="[^"]+">/.test(html), 'missing og:title');
  need(/<meta property="og:description" content="[^"]+">/.test(html), 'missing og:description');

  const updated = html.match(/<p class="updated">([\s\S]*?)<\/p>/)?.[1].trim();
  need(updated !== undefined && UPDATED_LINE.test(updated), 'missing or badly formed last-updated line');
  if (notSetUp) {
    const message = `<p class="not-set-up">${name} is not set up yet. <a href="${esc(notSetUp.href)}">Read ${esc(notSetUp.label)}</a></p>`;
    need(html.includes(message), `missing the not-set-up message and link for ${label}`);
    need(!html.includes("You're caught up."), 'a page with nothing on it says the reader is caught up');
    need(!/<section\b/i.test(html), 'a page with nothing on it shows an empty section');
  } else {
    need(
      html.includes(`You're caught up. That is everything on the ${name} page.`),
      `missing closing line for ${label}`,
    );
    need(!html.includes('class="not-set-up"'), 'says it is not set up although it has content');
  }
  need(html.includes(ADVICE_NOTE), 'missing AI-written and investment advice note');

  problems.push(...policyProblems(html), ...styleProblems(html), ...sampleProblems(html), ...addressProblems(withoutSourceLinks(html)), ...leftoverProblems(html));
  for (const [kind, pattern] of KEY_PATTERNS) need(!pattern.test(html), `contains text that looks like ${kind}`);

  return problems;
}

// Where each page sits and how one page links to another, repeated from the build on purpose.
const pageFile = (sector) => (sector.home ? 'index.html' : `${sector.id}/index.html`);
const linkTo = (from, to) => `${from.home ? '' : '../'}${to.home ? '' : `${to.id}/`}` || './';

// The tabs are exactly the switched-on sectors, in order, and each one leads to a page that is there.
function tabProblems(html, sector, shown, files) {
  const rows = [...html.matchAll(/<nav class="tabs" aria-label="Sectors">([\s\S]*?)<\/nav>/g)];
  if (rows.length !== 1 || html.match(/<nav\b/gi).length !== 1) return ['needs exactly one row of sector tabs'];

  const problems = [];
  const expected = shown.map(
    (other) => `<a href="${linkTo(sector, other)}"${other === sector ? ' aria-current="page"' : ''}>${esc(other.label)}</a>`,
  );
  if (rows[0][1].trim() !== expected.join('\n')) {
    problems.push('the tabs are not the switched-on sectors, in order, with this page marked as current');
  }
  for (const [, href] of rows[0][1].matchAll(/href="([^"]*)"/g)) {
    const target = path.posix.join(path.posix.dirname(pageFile(sector)), href, 'index.html');
    if (!files.has(target)) problems.push(`a tab leads to no page: ${href}`);
  }
  return problems;
}

// A sector with no snapshot and no content at all.
function hasNothing(text) {
  const data = JSON.parse(text);
  return !data.lastUpdated && !data.notices?.length && !data.stories?.length && !data.company;
}

// The published folder may hold a page and a data file for each switched-on sector, and nothing else.
export function checkSite(outDir, sectors = loadSectors()) {
  const problems = [];
  let pages = 0;
  const shown = sectors.filter((sector) => sector.enabled).sort((a, b) => a.order - b.order);
  const home = shown.find((sector) => sector.home);
  const allowed = new Set(shown.flatMap((sector) => [pageFile(sector), `data/${sector.id}.json`]));

  const entries = existsSync(outDir) ? readdirSync(outDir, { recursive: true, withFileTypes: true }) : [];
  const files = new Map(
    entries
      .filter((entry) => !entry.isDirectory())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .map((file) => [path.relative(outDir, file).replaceAll('\\', '/'), file]),
  );
  const texts = new Map([...files].map(([name, file]) => [name, readFileSync(file, 'utf8')]));

  for (const [name, text] of texts) {
    if (!allowed.has(name)) problems.push(`unexpected file: ${name}`);
    // Data copies and stray files would be published too, so they are checked for keys.
    if (name.endsWith('.html') && allowed.has(name)) continue;
    for (const [kind, pattern] of KEY_PATTERNS) {
      if (pattern.test(text)) problems.push(`${name}: contains text that looks like ${kind}`);
    }
  }
  for (const name of allowed) {
    if (!texts.has(name)) problems.push(`missing file: ${name}`);
  }

  for (const sector of shown) {
    const name = pageFile(sector);
    const html = texts.get(name);
    if (html === undefined) continue;
    pages += 1;

    const data = texts.get(`data/${sector.id}.json`);
    const notSetUp =
      !sector.home && data !== undefined && hasNothing(data) ? { label: home.label, href: linkTo(sector, home) } : null;
    const found = [...checkPage(html, { label: sector.label, notSetUp }), ...tabProblems(html, sector, shown, files)];
    if (styleBlocks(html).length === 0) found.push('the page has no stylesheet');
    problems.push(...found.map((problem) => `${name}: ${problem}`));
  }

  return { pages, problems };
}

if (import.meta.main) {
  try {
    const outDir = process.argv[2];
    if (!outDir) throw new Error('usage: node scripts/check.mjs <folder>');
    const { pages, problems } = checkSite(outDir);
    console.log(`check: ${pages} pages, ${problems.length} problems`);
    for (const problem of problems) console.log(`- ${problem}`);
    if (problems.length > 0 || pages === 0) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
