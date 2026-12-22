// Reads the Federal Register and saves one snapshot per switched-on sector.
// A run is all or nothing: if any part fails, the saved files stay as they were.
// Usage: node scripts/fetch.mjs --state <folder>
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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

  let body;
  try {
    body = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error('bad body: not JSON', { cause: error });
  }
  if (!Number.isFinite(body?.count)) throw new Error('bad body: no numeric count');
  // The source leaves out "results" when nothing matched, and only then.
  if (body.count === 0) return [];
  if (!Array.isArray(body.results) || body.results.length === 0) throw new Error('bad body: a count but no results');
  return body.results;
}

// The notices saved by the last successful run, or none if there has not been one.
function savedNotices(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')).notices ?? [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error('the saved snapshot cannot be read', { cause: error });
  }
}

// Each file is written beside its target and then renamed, so a stopped run leaves no half-written file.
function writeSnapshots(folder, snapshots) {
  mkdirSync(folder, { recursive: true });
  const files = snapshots.map((snapshot) => {
    const target = path.join(folder, `${snapshot.sector}.json`);
    return { target, temporary: `${target}.tmp`, text: `${JSON.stringify(snapshot, null, 2)}\n` };
  });

  try {
    // Every temporary file is written before the first rename.
    for (const { temporary, text } of files) writeFileSync(temporary, text);
    for (const { temporary, target } of files) renameSync(temporary, target);
  } catch (error) {
    for (const { temporary } of files) {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // The first error is the one worth reporting.
      }
    }
    throw error;
  }
}

export async function run({ stateDir, sectors = loadSectors(), fetchImpl = fetch, now = new Date(), pauseMs = 1000 }) {
  // First, ask for everything, one request at a time, and hold the answers in memory.
  const answers = [];
  let requests = 0;

  for (const sector of sectors.filter((entry) => entry.enabled)) {
    const since = new Date(now.getTime() - sector.headlines.lookbackDays * DAY_MS).toISOString().slice(0, 10);
    const results = [];
    for (const query of sector.headlines.queries) {
      if (requests++ > 0) await sleep(pauseMs);
      try {
        results.push({ query, documents: await requestDocuments(queryUrl(query, since), fetchImpl) });
      } catch (error) {
        // No retry here. The next scheduled run is the retry.
        const reason = error.name === 'TimeoutError' ? 'timed out' : error.message;
        throw new Error(`${sector.id}: the "${query.group}" query failed (${reason})`, { cause: error });
      }
    }
    answers.push({ sector, results });
  }

  // Second, choose each sector's notices.
  const folder = path.join(stateDir, 'headlines');
  const snapshots = answers.map(({ sector, results }) => {
    try {
      let notices = selectNotices(results, sector.headlines);
      // When nothing matches, the earlier notices stay, each with its own date.
      if (notices.length === 0) notices = savedNotices(path.join(folder, `${sector.id}.json`));
      return { sector: sector.id, lastUpdated: now.toISOString(), notices };
    } catch (error) {
      throw new Error(`${sector.id}: ${error.message}`, { cause: error });
    }
  });

  // Last, write. Nothing is touched unless every request and every choice succeeded.
  writeSnapshots(folder, snapshots);
  for (const snapshot of snapshots) {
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
