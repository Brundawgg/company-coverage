// Turns the saved snapshots and the sector settings into finished pages.
// Usage: node scripts/build.mjs --state <folder> --out <folder>
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { renderPage } from '../src/render.mjs';
import { loadSectors } from './sectors.mjs';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));

// Brings the current tab into view in the sideways-scrolling row, without animation.
// It moves the row only, never the page. The check pins this exact text by its hash.
const TAB_SCRIPT = `{
const row = document.querySelector('nav.tabs');
const tab = row.querySelector('[aria-current="page"]');
const middle = (box) => box.left + box.width / 2;
row.scrollLeft += middle(tab.getBoundingClientRect()) - middle(row.getBoundingClientRect());
}`;

// The home sector's page is at the root; every other page sits in a folder named after its sector.
const pageFolder = (sector) => (sector.home ? '' : `${sector.id}/`);

// Relative, so the same files work on the laptop and under the repository's address.
const linkTo = (from, to) => `${from.home ? '' : '../'}${pageFolder(to)}` || './';

// A missing snapshot means this sector has never been fetched.
function readSnapshot(stateDir, id) {
  try {
    return JSON.parse(readFileSync(path.join(stateDir, 'headlines', `${id}.json`), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Stories and the featured company. A sector without a content file has neither.
function readContent(contentDir, id) {
  try {
    return JSON.parse(readFileSync(path.join(contentDir, `${id}.sample.json`), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Only these named fields reach the published files.
const storyFields = ({ id, sample, type, status, headline, written, what, why, helps, hurts, sources }) => ({
  id,
  sample,
  type,
  status,
  headline,
  written,
  what,
  why,
  helps,
  hurts,
  sources: sourceFields(sources),
});

const companyFields = ({ id, sample, name, ownership, subSector, size, whyFeatured, whatItDoes, howItMakesMoney, written, sources }) => ({
  id,
  sample,
  name,
  ownership,
  subSector,
  size,
  whyFeatured,
  whatItDoes,
  howItMakesMoney,
  written,
  sources: sourceFields(sources),
});

const sourceFields = (sources) => (sources ?? []).map(({ publisher, url }) => ({ publisher, url }));

function pageData(sector, snapshot, content) {
  return {
    sector: { id: sector.id, label: sector.label },
    lastUpdated: snapshot?.lastUpdated ?? null,
    notices: (snapshot?.notices ?? []).map(({ id, title, agency, published, url }) => ({ id, title, agency, published, url })),
    stories: (content?.stories ?? []).map(storyFields),
    company: content?.company ? companyFields(content.company) : null,
  };
}

function isInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

// The output folder is emptied on every build, so refuse one that holds other work.
function assertSafeToClear(outDir, stateDir) {
  const holdsWork = [PROJECT_ROOT, process.cwd(), stateDir].some((folder) => isInside(outDir, folder));
  if (holdsWork || isInside(stateDir, outDir)) {
    throw new Error(`refusing to empty "${outDir}": it overlaps the project or the state folder`);
  }
}

export function build({ stateDir, outDir, sectors = loadSectors(), contentDir = path.join(PROJECT_ROOT, 'content') }) {
  // Only switched-on sectors get a tab, a page and a data file.
  const shown = sectors.filter((sector) => sector.enabled).sort((a, b) => a.order - b.order);
  const home = shown.find((sector) => sector.home);
  const pages = shown.map((sector) => ({
    sector,
    data: pageData(sector, readSnapshot(stateDir, sector.id), readContent(contentDir, sector.id)),
  }));

  // Line endings are made plain first, so the text the policy hashes is the text the browser reads.
  const styles = readFileSync(path.join(PROJECT_ROOT, 'src', 'styles.css'), 'utf8').replaceAll('\r\n', '\n');

  assertSafeToClear(outDir, stateDir);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(path.join(outDir, 'data'), { recursive: true });

  for (const { sector, data } of pages) {
    writeFileSync(path.join(outDir, 'data', `${sector.id}.json`), `${JSON.stringify(data, null, 2)}\n`);

    const tabs = shown.map((other) => ({ label: other.label, href: linkTo(sector, other), current: other === sector }));
    const folder = path.join(outDir, pageFolder(sector));
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      path.join(folder, 'index.html'),
      renderPage({
        sector,
        data,
        styles,
        tabs,
        // A single tab is always in view, so that page needs no script at all.
        script: tabs.length > 1 ? TAB_SCRIPT : '',
        homeLink: sector.home ? null : { label: home.label, href: linkTo(sector, home) },
      }),
    );
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { state: { type: 'string' }, out: { type: 'string' } } });
    if (!values.state || !values.out) throw new Error('--state <folder> and --out <folder> are both required');
    build({ stateDir: values.state, outDir: values.out });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
