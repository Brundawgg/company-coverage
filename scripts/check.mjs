// Fails when a built page breaks a page rule, so a broken page is never published.
// Usage: node scripts/check.mjs <folder>
// The wording is repeated here on purpose: a wrong edit in src/ must not also change the check.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { esc } from '../src/render.mjs';
import { loadSectors } from './sectors.mjs';

const SOURCE_PREFIX = 'https://www.federalregister.gov/';

const ADVICE_NOTE =
  'Write-ups are written by AI from the sources linked with them and can contain errors. Check the source before you repeat a fact. This is not investment advice.';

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

export function checkPage(html, { label }) {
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
  need(
    html.includes(`You're caught up. That is everything on the ${name} page.`),
    `missing closing line for ${label}`,
  );
  need(html.includes(ADVICE_NOTE), 'missing AI-written and investment advice note');

  problems.push(...addressProblems(html), ...leftoverProblems(html));
  for (const [kind, pattern] of KEY_PATTERNS) need(!pattern.test(html), `contains text that looks like ${kind}`);

  return problems;
}

export function checkSite(outDir, sectors = loadSectors()) {
  const problems = [];
  let pages = 0;
  const files = existsSync(outDir)
    ? readdirSync(outDir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    : [];

  for (const entry of files) {
    const file = path.join(entry.parentPath, entry.name);
    const shown = path.relative(outDir, file).replaceAll('\\', '/');
    const text = readFileSync(file, 'utf8');

    if (entry.name !== 'index.html') {
      // Data copies are published too, so they are checked for keys.
      for (const [kind, pattern] of KEY_PATTERNS) {
        if (pattern.test(text)) problems.push(`${shown}: contains text that looks like ${kind}`);
      }
      continue;
    }

    pages += 1;
    // The root page belongs to the home sector; any other page sits in a folder named after its sector.
    const folder = path.dirname(shown);
    const sector = sectors.find((candidate) =>
      folder === '.' ? candidate.enabled && candidate.home : candidate.enabled && candidate.id === folder,
    );
    if (!sector) {
      problems.push(`${shown}: no switched-on sector matches this page`);
      continue;
    }
    problems.push(...checkPage(text, sector).map((problem) => `${shown}: ${problem}`));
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
