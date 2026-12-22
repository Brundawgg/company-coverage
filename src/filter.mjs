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

export function selectNotices(results, headlines) {
  const exclude = headlines.exclude ? new RegExp(headlines.exclude, 'i') : null;
  const notices = [];

  for (const { query, documents } of results) {
    const include = query.include ? new RegExp(query.include, 'i') : null;
    for (const document of documents) {
      const title = typeof document.title === 'string' ? document.title.trim() : '';
      const url = typeof document.html_url === 'string' ? document.html_url : '';
      const published = document.publication_date;
      if (!title || !url.startsWith(SOURCE_PREFIX)) continue;
      // Every item on the page carries its date, so an undated record is skipped.
      if (!/^\d{4}-\d{2}-\d{2}$/.test(published)) continue;
      if (exclude?.test(title) || (include && !include.test(title))) continue;
      notices.push({
        id: String(document.document_number),
        title,
        agency: pickAgency(document.agencies),
        published,
        url,
      });
    }
  }

  notices.sort((a, b) => b.published.localeCompare(a.published) || b.id.localeCompare(a.id));
  return notices.slice(0, headlines.maxItems);
}
