// Turns the saved snapshots and the sector settings into finished pages.
// Usage: node scripts/build.mjs --state <folder> --out <folder>
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { renderPage } from '../src/render.mjs';
import { loadSectors } from './sectors.mjs';

const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url));

// A missing snapshot means this sector has never been fetched.
function readSnapshot(stateDir, id) {
  try {
    return JSON.parse(readFileSync(path.join(stateDir, 'headlines', `${id}.json`), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Only these named fields reach the published files.
function pageData(sector, snapshot) {
  return {
    sector: { id: sector.id, label: sector.label },
    lastUpdated: snapshot?.lastUpdated ?? null,
    notices: (snapshot?.notices ?? []).map(({ id, title, agency, published, url }) => ({ id, title, agency, published, url })),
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

export function build({ stateDir, outDir, sectors = loadSectors() }) {
  const pages = sectors
    .filter((sector) => sector.enabled)
    .map((sector) => ({ sector, data: pageData(sector, readSnapshot(stateDir, sector.id)) }));

  assertSafeToClear(outDir, stateDir);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(path.join(outDir, 'data'), { recursive: true });

  for (const { sector, data } of pages) {
    writeFileSync(path.join(outDir, 'data', `${sector.id}.json`), `${JSON.stringify(data, null, 2)}\n`);
    if (sector.home) writeFileSync(path.join(outDir, 'index.html'), renderPage({ sector, data }));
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
