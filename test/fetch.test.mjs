import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../scripts/fetch.mjs';
import { loadSectors } from '../scripts/sectors.mjs';

// No test may touch the network.
globalThis.fetch = () => {
  throw new Error('tests must not use the network');
};

const home = loadSectors().find((sector) => sector.enabled && sector.home);
const second = { ...home, id: 'second-invented', home: false };
const QUERIES = home.headlines.queries.length;

const OLD_TIME = '2026-12-18T21:30:00.000Z';
const NEW_TIME = '2026-12-21T21:30:00.000Z';

const oldNotice = {
  id: '2026-00001',
  title: 'An earlier export rule',
  agency: 'Industry and Security Bureau',
  published: '2026-12-18',
  url: 'https://www.federalregister.gov/documents/2026/12/18/2026-00001/invented',
};

const newDocument = {
  document_number: '2026-00002',
  title: 'Export controls on aircraft parts',
  publication_date: '2026-12-21',
  html_url: 'https://www.federalregister.gov/documents/2026/12/21/2026-00002/invented',
  agencies: [{ id: 2, name: 'Industry and Security Bureau', parent_id: 1 }],
};

const answer = (body, status = 200) => () => new Response(JSON.stringify(body), { status });
const good = answer({ count: 1, results: [newDocument] });
const nothing = answer({ count: 0 });

// Answers every request with "usual", except the request whose number is given.
function source({ usual = good, at = 0, instead } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return calls.length === at ? instead() : usual();
  };
  return { calls, fetchImpl };
}

function tempDir(t) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'cc-fetch-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const snapshotFile = (stateDir, id = home.id) => path.join(stateDir, 'headlines', `${id}.json`);
const readSnapshot = (stateDir, id) => JSON.parse(readFileSync(snapshotFile(stateDir, id), 'utf8'));
const listed = (stateDir) => readdirSync(path.join(stateDir, 'headlines')).sort();

function saveOld(stateDir, id = home.id) {
  mkdirSync(path.join(stateDir, 'headlines'), { recursive: true });
  writeFileSync(snapshotFile(stateDir, id), JSON.stringify({ sector: id, lastUpdated: OLD_TIME, notices: [oldNotice] }));
  return readFileSync(snapshotFile(stateDir, id));
}

const runAt = (stateDir, fetchImpl, sectors = [home]) =>
  run({ stateDir, sectors, fetchImpl, pauseMs: 0, now: new Date(NEW_TIME) });

// A failure is reported on one line.
const oneLine = (pattern) => (error) => {
  assert.match(error.message, pattern);
  assert.ok(!error.message.includes('\n'), 'the reason must fit on one line');
  return true;
};

test('six queries succeed and the seventh fails: the old snapshot is byte-for-byte unchanged and the error names the group', async (t) => {
  const stateDir = tempDir(t);
  const before = saveOld(stateDir);
  const { calls, fetchImpl } = source({ at: 7, instead: answer({}, 503) });

  await assert.rejects(
    runAt(stateDir, fetchImpl),
    oneLine(new RegExp(`${home.id}: the "${home.headlines.queries[6].group}" query failed \\(HTTP 503\\)`)),
  );

  assert.equal(calls.length, 7, 'a failed query is not retried');
  assert.deepEqual(readFileSync(snapshotFile(stateDir)), before);
  assert.deepEqual(listed(stateDir), [`${home.id}.json`]);
});

const badAnswers = [
  ['a response that is not JSON', () => new Response('<!doctype html>\n<p>blocked</p>\n'), /bad body/],
  ['a count above 0 with no results', answer({ count: 3 }), /bad body/],
  ['a count above 0 with an empty result list', answer({ count: 3, results: [] }), /bad body/],
  ['an answer without a numeric count', answer({ results: [newDocument] }), /bad body/],
  [
    'a request that times out',
    () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    },
    /timed out/,
  ],
];

for (const [name, instead, reason] of badAnswers) {
  test(`${name} counts as a failure and writes nothing`, async (t) => {
    const stateDir = tempDir(t);
    const before = saveOld(stateDir);
    const { fetchImpl } = source({ at: 3, instead });

    await assert.rejects(runAt(stateDir, fetchImpl), oneLine(reason));

    assert.deepEqual(readFileSync(snapshotFile(stateDir)), before);
  });
}

test('count 0 with no results is a success with no documents', async (t) => {
  const stateDir = tempDir(t);
  const { fetchImpl } = source({ at: 2, instead: nothing });

  await runAt(stateDir, fetchImpl);

  assert.deepEqual(readSnapshot(stateDir).notices.map((notice) => notice.title), [newDocument.title]);
});

test('every query succeeds and nothing matches: the old notices are kept and lastUpdated becomes the new time', async (t) => {
  const stateDir = tempDir(t);
  saveOld(stateDir);

  await runAt(stateDir, source({ usual: nothing }).fetchImpl);

  assert.deepEqual(readSnapshot(stateDir), { sector: home.id, lastUpdated: NEW_TIME, notices: [oldNotice] });
});

test('nothing matches and there is no old snapshot: an empty list is saved with the new time', async (t) => {
  const stateDir = tempDir(t);

  await runAt(stateDir, source({ usual: nothing }).fetchImpl);

  assert.deepEqual(readSnapshot(stateDir), { sector: home.id, lastUpdated: NEW_TIME, notices: [] });
});

test('with two switched-on sectors, a failure in the second writes neither', async (t) => {
  const stateDir = tempDir(t);
  const before = saveOld(stateDir);
  const { calls, fetchImpl } = source({ at: QUERIES + 3, instead: answer({}, 500) });

  await assert.rejects(runAt(stateDir, fetchImpl, [home, second]), oneLine(new RegExp(`^${second.id}: `)));

  assert.equal(calls.length, QUERIES + 3);
  assert.deepEqual(readFileSync(snapshotFile(stateDir)), before);
  assert.deepEqual(listed(stateDir), [`${home.id}.json`]);
});

test('a failure while choosing notices writes nothing and names the sector', async (t) => {
  const stateDir = tempDir(t);
  const before = saveOld(stateDir);
  const broken = { ...second, headlines: { ...home.headlines, exclude: '(' } };

  await assert.rejects(
    runAt(stateDir, source().fetchImpl, [home, broken]),
    oneLine(new RegExp(`^${second.id}: .*shared exclude`)),
  );

  assert.deepEqual(readFileSync(snapshotFile(stateDir)), before);
  assert.deepEqual(listed(stateDir), [`${home.id}.json`]);
});

test('a snapshot is written to a temporary file first and then renamed over the old one', async (t) => {
  const stateDir = tempDir(t);
  const before = saveOld(stateDir);
  // A second name for the old file: writing into the old file would change what it holds.
  const kept = path.join(stateDir, 'old-copy.json');
  linkSync(snapshotFile(stateDir), kept);

  await runAt(stateDir, source().fetchImpl);

  assert.deepEqual(readFileSync(kept), before);
  assert.equal(readSnapshot(stateDir).lastUpdated, NEW_TIME);
  assert.deepEqual(listed(stateDir), [`${home.id}.json`]);
});

test('if one temporary file cannot be written, no snapshot is replaced', async (t) => {
  const stateDir = tempDir(t);
  const before = saveOld(stateDir);
  // A folder where the second sector's temporary file would go makes that write fail.
  mkdirSync(`${snapshotFile(stateDir, second.id)}.tmp`);

  await assert.rejects(runAt(stateDir, source().fetchImpl, [home, second]));

  assert.deepEqual(readFileSync(snapshotFile(stateDir)), before);
  assert.ok(!listed(stateDir).includes(`${home.id}.json.tmp`), 'the temporary file is removed');
});

test('requests go out one at a time, each with the plain User-Agent', async (t) => {
  let open = 0;
  let most = 0;
  const headers = [];
  const fetchImpl = async (url, init) => {
    open += 1;
    most = Math.max(most, open);
    headers.push(init.headers);
    await new Promise((resolve) => setImmediate(resolve));
    open -= 1;
    return good();
  };

  await runAt(tempDir(t), fetchImpl, [home, second]);

  assert.equal(most, 1);
  assert.equal(headers.length, 2 * QUERIES);
  for (const sent of headers) assert.deepEqual(sent, { 'User-Agent': 'company-coverage/0.1' });
});
