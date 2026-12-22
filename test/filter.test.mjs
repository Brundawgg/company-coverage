import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickAgency, selectNotices } from '../src/filter.mjs';

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const SOURCE = 'https://www.federalregister.gov/';

// Real answers from the source, saved once, with the rules the live job uses.
const { headlines } = read('../config/sectors/industrials.json');
const fixture = read('./fixtures/fr-sample.json');
const savedResults = () =>
  fixture.queries.map(({ query, documents }) => ({ query: headlines.queries[query], documents }));

// Invented records, for one behaviour at a time.
function record(number, title, extra = {}) {
  const id = `2026-${String(number).padStart(5, '0')}`;
  return {
    document_number: id,
    title,
    publication_date: '2026-12-18',
    html_url: `${SOURCE}documents/2026/12/18/${id}/invented`,
    agencies: [],
    ...extra,
  };
}

const query = (group, extra = {}) => ({ group, types: ['RULE'], ...extra });
const limits = (extra = {}) => ({ maxItems: 5, maxPerGroup: 5, ...extra });
const select = (documents, rules = limits(), only = query('one')) =>
  selectNotices([{ query: only, documents }], rules);
const titles = (notices) => notices.map((notice) => notice.title);

test('the config holds seven queries, the limits and the shared exclusion rule', () => {
  assert.equal(headlines.queries.length, 7);
  assert.equal(headlines.lookbackDays, 45);
  assert.equal(headlines.maxItems, 5);
  assert.equal(headlines.maxPerGroup, 2);
  assert.deepEqual(headlines.groupCaps, { building_products: 1 });
  assert.match(headlines.exclude, /sunshine act/);
});

test('saved real responses give 1 to 5 notices, each with a title, a date and a FederalRegister.gov link', () => {
  assert.equal(fixture.queries.length, headlines.queries.length);

  const notices = selectNotices(savedResults(), headlines);

  assert.ok(notices.length >= 1 && notices.length <= 5, `${notices.length} notices`);
  for (const notice of notices) {
    assert.ok(notice.title);
    assert.match(notice.published, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(notice.url.startsWith(SOURCE), notice.url);
  }
});

test('saved real responses give a list drawn from more than one group, within each group limit', () => {
  const results = savedResults();
  const notices = selectNotices(results, headlines);
  const groupOf = (notice) =>
    results.find(({ documents }) => documents.some((entry) => entry.document_number === notice.id)).query.group;
  const counts = Map.groupBy(notices, groupOf);

  assert.ok(counts.size >= 2, `only ${[...counts.keys()]}`);
  for (const [group, entries] of counts) {
    assert.ok(entries.length <= (headlines.groupCaps[group] ?? headlines.maxPerGroup), `${group}: ${entries.length}`);
  }
  assert.equal(new Set(titles(notices)).size, notices.length);
});

test('a title matching the shared exclusion rule is dropped, ignoring case', () => {
  const notices = select(
    [record(3, 'SUNSHINE ACT meetings'), record(2, 'A rule; Correction'), record(1, 'A kept rule')],
    limits({ exclude: 'sunshine act|correction' }),
  );

  assert.deepEqual(titles(notices), ['A kept rule']);
});

test("a title matching a query's own exclude is dropped for that query only", () => {
  const documents = [record(2, 'Line lease EXEMPTION'), record(1, 'Line merger')];

  assert.deepEqual(titles(select(documents, limits(), query('one', { exclude: 'exemption' }))), ['Line merger']);
  assert.equal(select(documents).length, 2);
});

test("a query's include and require must both match when present, ignoring case", () => {
  const documents = [
    record(3, 'STEEL pipe: Final Determination'),
    record(2, 'Steel pipe: preliminary results'),
    record(1, 'Paper folders: final determination'),
  ];

  const notices = select(documents, limits(), query('one', { include: 'steel', require: 'final determination' }));

  assert.deepEqual(titles(notices), ['STEEL pipe: Final Determination']);
});

test('newest date comes first, and the same date is ordered by document number, highest first', () => {
  const notices = select([
    record(1, 'Lower number'),
    record(9, 'Older', { publication_date: '2026-12-17' }),
    record(2, 'Higher number'),
  ]);

  assert.deepEqual(titles(notices), ['Higher number', 'Lower number', 'Older']);
});

test('shuffling the input does not change the output', () => {
  const results = savedResults();
  const shuffled = results.map(({ query: rules, documents }) => ({
    query: rules,
    documents: [...documents.filter((_, i) => i % 3 === 2), ...documents.filter((_, i) => i % 3 !== 2).reverse()],
  }));

  assert.deepEqual(selectNotices(shuffled, headlines), selectNotices(results, headlines));
});

test('the same document returned by two queries appears once', () => {
  const shared = record(1, 'A joint rule');

  const notices = selectNotices(
    [
      { query: query('one'), documents: [shared] },
      { query: query('two'), documents: [shared] },
    ],
    limits(),
  );

  assert.deepEqual(titles(notices), ['A joint rule']);
});

test('two documents with the same title and different dates: only the newer one is kept', () => {
  const notices = select([
    record(1, 'Additions to the  Entity List ', { publication_date: '2026-11-25' }),
    record(2, 'Additions to the Entity List'),
  ]);

  assert.deepEqual(
    notices.map(({ id, published }) => [id, published]),
    [['2026-00002', '2026-12-18']],
  );
});

test('two documents with different titles and the same date are both kept', () => {
  const notices = select([record(1, 'First rule'), record(2, 'Second rule')]);

  assert.deepEqual(titles(notices), ['Second rule', 'First rule']);
});

test("no group has more than maxPerGroup entries, and a group in groupCaps keeps to its own limit", () => {
  const notices = selectNotices(
    [
      { query: query('one'), documents: [record(9, 'One A'), record(8, 'One B')] },
      { query: query('one'), documents: [record(7, 'One C')] },
      { query: query('two'), documents: [record(6, 'Two A'), record(5, 'Two B')] },
    ],
    limits({ maxPerGroup: 2, groupCaps: { two: 1 } }),
  );

  assert.deepEqual(titles(notices), ['One A', 'One B', 'Two A']);
});

test("twelve near-identical notices in one group on one day fill at most that group's limit", () => {
  const flood = Array.from({ length: 12 }, (_, i) => record(100 + i, `Determination concerning country ${i + 1}`));

  const notices = selectNotices(
    [
      { query: query('one'), documents: flood },
      { query: query('two'), documents: [record(1, 'An older rule', { publication_date: '2026-11-02' })] },
    ],
    limits({ maxPerGroup: 2 }),
  );

  assert.deepEqual(titles(notices), [
    'Determination concerning country 12',
    'Determination concerning country 11',
    'An older rule',
  ]);
});

test('the list never holds more than maxItems', () => {
  const documents = Array.from({ length: 9 }, (_, i) => record(i + 1, `Rule ${i + 1}`));

  assert.equal(select(documents, limits({ maxPerGroup: 9 })).length, 5);
});

test('the most specific agency is chosen: the office, not the department above it', () => {
  const agencies = [
    { id: 2, name: 'Industry and Security Bureau', parent_id: 1 },
    { id: 1, name: 'Commerce Department', parent_id: null },
  ];

  assert.equal(pickAgency(agencies), 'Industry and Security Bureau');
  assert.equal(pickAgency(agencies.toReversed()), 'Industry and Security Bureau');
});

test('no agencies gives null, and an agency with only raw_name uses it', () => {
  assert.equal(pickAgency([]), null);
  assert.equal(pickAgency(undefined), null);
  assert.equal(pickAgency([{ raw_name: 'OFFICE OF EXAMPLES' }]), 'OFFICE OF EXAMPLES');
});

test('a record with no title, no link, a link to another website or no number is skipped without an error', () => {
  const notices = select([
    record(9, undefined),
    record(8, '   '),
    record(7, 'No link', { html_url: undefined }),
    record(6, 'Elsewhere', { html_url: 'https://example.com/a' }),
    record(5, 'Look-alike', { html_url: 'https://www.federalregister.gov.example.com/a' }),
    record(4, 'No number', { document_number: undefined }),
    null,
    record(3, 'No agency', { agencies: undefined }),
  ]);

  assert.deepEqual(notices, [
    {
      id: '2026-00003',
      title: 'No agency',
      agency: null,
      published: '2026-12-18',
      url: `${SOURCE}documents/2026/12/18/2026-00003/invented`,
    },
  ]);
});

test('a broken title pattern throws an error that names its group', () => {
  const run = (rules, only) => () => selectNotices([{ query: only, documents: [] }], rules);

  assert.throws(run(limits(), query('two', { include: '(' })), /"two"/);
  assert.throws(run(limits(), query('two', { require: '[' })), /"two"/);
  assert.throws(run(limits(), query('two', { exclude: ')' })), /"two"/);
  assert.throws(run(limits({ exclude: '(' }), query('two')), /shared exclude/);
});
