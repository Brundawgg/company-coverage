// Turns a sector's search settings into Federal Register requests, and the
// answers into the short list shown on the page. No file or network access.

const API = 'https://www.federalregister.gov/api/v1/documents.json';
const SOURCE_PREFIX = 'https://www.federalregister.gov/';
const FIELDS = ['document_number', 'title', 'type', 'publication_date', 'html_url', 'agencies'];

export function queryUrl(query, since) {
  const params = new URLSearchParams({ per_page: '200', order: 'newest' });
  FIELDS.forEach((field) => params.append('fields[]', field));
  (query.agencies ?? []).forEach((agency) => params.append('conditions[agencies][]', agency));
  query.types.forEach((type) => params.append('conditions[type][]', type));
  params.append('conditions[publication_date][gte]', since);
  return `${API}?${params}`;
}

// A notice lists both a department and the office inside it. Show the office.
export function pickAgency(agencies) {
  const list = agencies ?? [];
  const parents = new Set(list.map((agency) => agency.parent_id).filter(Boolean));
  const agency = list.filter((entry) => !parents.has(entry.id)).at(-1);
  return agency?.name ?? agency?.raw_name ?? null;
}

// A title rule from the settings, or null when there is none. A broken one says where it is.
function compile(pattern, owner) {
  if (!pattern) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch (error) {
    throw new Error(`the ${owner} has a broken pattern: ${error.message}`, { cause: error });
  }
}

// The fields the page needs, or null for a record that cannot be shown.
function readNotice(document) {
  const id = document?.document_number;
  const title = typeof document?.title === 'string' ? document.title.trim() : '';
  const url = typeof document?.html_url === 'string' ? document.html_url : '';
  const published = document?.publication_date;
  if (!id || !title || !url.startsWith(SOURCE_PREFIX)) return null;
  // Every item on the page carries its date, so an undated record is skipped.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(published)) return null;
  return { id: String(id), title, agency: pickAgency(document.agencies), published, url };
}

const newestFirst = ({ notice: a }, { notice: b }) =>
  b.published.localeCompare(a.published) || b.id.localeCompare(a.id);

export function selectNotices(results, headlines) {
  const shared = compile(headlines.exclude, 'shared exclude');
  const queries = results.map(({ query, documents }) => {
    const owner = `"${query.group}" query`;
    return {
      group: query.group,
      documents,
      include: compile(query.include, owner),
      must: compile(query.require, owner),
      exclude: compile(query.exclude, owner),
    };
  });

  // Keyed by document number: one that two queries return counts once, for the first of them.
  const found = new Map();
  for (const { group, documents, include, must, exclude } of queries) {
    for (const document of documents) {
      const notice = readNotice(document);
      if (!notice || found.has(notice.id)) continue;
      const { title } = notice;
      if (shared?.test(title) || exclude?.test(title)) continue;
      if ((include && !include.test(title)) || (must && !must.test(title))) continue;
      found.set(notice.id, { group, notice });
    }
  }

  const seenTitles = new Set();
  const taken = new Map();
  const notices = [];
  for (const { group, notice } of [...found.values()].sort(newestFirst)) {
    if (notices.length >= headlines.maxItems) break;

    const title = notice.title.replace(/\s+/g, ' ');
    if (seenTitles.has(title)) continue;
    seenTitles.add(title);

    // Limits per group keep one busy source from filling the whole list.
    const limit = Math.min(headlines.maxPerGroup ?? Infinity, headlines.groupCaps?.[group] ?? Infinity);
    const count = taken.get(group) ?? 0;
    if (count >= limit) continue;
    taken.set(group, count + 1);
    notices.push(notice);
  }
  return notices;
}
