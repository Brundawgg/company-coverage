// The sector settings: names, tab order, and the files that must stop a build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSectors } from '../scripts/sectors.mjs';

// A made-up sector, switched off unless a test says otherwise.
const made = (id, order, extra = {}) => ({ id, label: `Made-up ${id}`, order, enabled: false, home: false, ...extra });
const on = { enabled: true, home: true };

// Writes { 'file.json': settings } into a temporary folder and returns it as loadSectors wants it.
function folderOf(t, files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sectors-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, sector] of Object.entries(files)) writeFileSync(path.join(dir, name), JSON.stringify(sector));
  return pathToFileURL(dir + path.sep);
}

// Which sectors are switched on is deliberately not checked here: that is a settings change.
test('the eight sectors have their full names, in the tab order', () => {
  assert.deepEqual(
    loadSectors().map((sector) => [sector.order, sector.label]),
    [
      [1, 'Technology'],
      [2, 'Utilities, Infrastructure & Energy'],
      [3, 'Consumer'],
      [4, 'Healthcare'],
      [5, 'Financials & Real Estate'],
      [6, 'Industrials'],
      [7, 'Media & Telecommunications'],
      [8, 'Financial Sponsors'],
    ],
  );
});

test('an id that does not match its file name stops the load and names the file', (t) => {
  const dir = folderOf(t, { 'alpha.json': made('alpha', 1, on), 'bravo.json': made('charlie', 2) });

  assert.throws(() => loadSectors(dir), /^Error: bravo\.json: id "charlie" does not match the file name$/);
});

test('a repeated order number stops the load and names the file', (t) => {
  const dir = folderOf(t, { 'alpha.json': made('alpha', 1, on), 'bravo.json': made('bravo', 1) });

  assert.throws(() => loadSectors(dir), /^Error: bravo\.json: order 1 is already used by alpha\.json$/);
});

test('no home sector stops the load', (t) => {
  const dir = folderOf(t, { 'alpha.json': made('alpha', 1, { enabled: true }), 'bravo.json': made('bravo', 2) });

  assert.throws(() => loadSectors(dir), /exactly one switched-on sector must have "home": true, found 0/);
});

test('two home sectors stop the load', (t) => {
  const dir = folderOf(t, { 'alpha.json': made('alpha', 1, on), 'bravo.json': made('bravo', 2, on) });

  assert.throws(() => loadSectors(dir), /exactly one switched-on sector must have "home": true, found 2/);
});

test('a switched-off sector may have no sub-sectors and no headline rules', (t) => {
  const dir = folderOf(t, {
    'alpha.json': made('alpha', 2, on),
    'bravo.json': made('bravo', 1),
  });

  assert.deepEqual(
    loadSectors(dir).map((sector) => sector.id),
    ['bravo', 'alpha'],
  );
});
