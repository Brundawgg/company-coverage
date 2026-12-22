// Reads the Federal Register and saves one snapshot per switched-on sector.
// Usage: node scripts/fetch.mjs --state <folder>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { queryUrl, selectNotices } from '../src/filter.mjs';
import { loadSectors } from './sectors.mjs';

// Names the program only. No personal details go to the source.
const USER_AGENT = 'company-coverage/0.1';
const TIMEOUT_MS = 20_000;
const DAY_MS = 24 * 60 * 60 * 1000;

async function requestDocuments(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  if (!Number.isFinite(body?.count)) throw new Error('the answer has no numeric count');
  // The source leaves out "results" when nothing matched.
  const results = body.results ?? (body.count === 0 ? [] : null);
  if (!Array.isArray(results)) throw new Error('the answer has a count but no results');
  return results;
}

export async function run({ stateDir, sectors = loadSectors(), fetchImpl = fetch, now = new Date(), pauseMs = 1000 }) {
  const snapshots = [];
  let requests = 0;

  for (const sector of sectors.filter((entry) => entry.enabled)) {
    const since = new Date(now.getTime() - sector.headlines.lookbackDays * DAY_MS).toISOString().slice(0, 10);
    const results = [];
    for (const query of sector.headlines.queries) {
      if (requests++ > 0) await sleep(pauseMs);
      try {
        results.push({ query, documents: await requestDocuments(queryUrl(query, since), fetchImpl) });
      } catch (error) {
        throw new Error(`${sector.id}: the "${query.group}" query failed (${error.message})`, { cause: error });
      }
    }
    snapshots.push({
      sector: sector.id,
      lastUpdated: now.toISOString(),
      notices: selectNotices(results, sector.headlines),
    });
  }

  // Written only after every query succeeded, so a failed run changes nothing.
  const folder = path.join(stateDir, 'headlines');
  mkdirSync(folder, { recursive: true });
  for (const snapshot of snapshots) {
    writeFileSync(path.join(folder, `${snapshot.sector}.json`), `${JSON.stringify(snapshot, null, 2)}\n`);
    console.log(`${snapshot.sector}: ${snapshot.notices.length} notices, updated ${snapshot.lastUpdated}`);
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { state: { type: 'string' } } });
    if (!values.state) throw new Error('--state <folder> is required');
    await run({ stateDir: values.state });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
