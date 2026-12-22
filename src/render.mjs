// Page HTML from plain data. No file or network access.

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(value) {
  return String(value).replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

// Everyone sharing the link sees the same text, so the time is always US Eastern.
const updatedFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

// A publication date has no time of day. Formatting it in UTC keeps the day as written.
const calendarFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

export function formatUpdated(isoOrNull) {
  if (typeof isoOrNull !== 'string') return null;
  const time = new Date(isoOrNull);
  if (Number.isNaN(time.getTime())) return null;
  return `${updatedFormat.format(time).replaceAll('\u202f', ' ')} ET`;
}

export function formatCalendarDate(date) {
  const time = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(time.getTime()) ? null : calendarFormat.format(time);
}

function renderNotice(notice) {
  const meta = [
    notice.agency ? esc(notice.agency) : null,
    `Published ${esc(formatCalendarDate(notice.published))}`,
    `<a href="${esc(notice.url)}" aria-label="Read the notice: ${esc(notice.title)}">Read the notice</a>`,
  ].filter(Boolean);

  return `<li>
<p class="title">${esc(notice.title)}</p>
<p class="meta">${meta.join(' · ')}</p>
</li>`;
}

function renderNotices(notices) {
  if (notices.length === 0) {
    return `<h3>No notices yet</h3>
<p>They appear after the next scheduled update. You can also search <a href="https://www.federalregister.gov/">FederalRegister.gov</a>.</p>`;
  }
  return `<ul>
${notices.map(renderNotice).join('\n')}
</ul>`;
}

export function renderPage({ sector, data }) {
  const label = esc(sector.label);
  const title = `Company Coverage: ${label}`;
  const description = `${label} news and one company to know. A short page.`;
  const updated = formatUpdated(data.lastUpdated);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#121212" media="(prefers-color-scheme: dark)">
<title>${title}</title>
<meta name="description" content="${description}">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
</head>
<body>
<main>
<h1>Company Coverage</h1>
<p class="updated">${updated ? `Last updated ${esc(updated)}` : 'Update time not available'}</p>
<section>
<h2>Latest from the Federal Register</h2>
<p>Official notice titles, shown as published.</p>
${renderNotices(data.notices)}
</section>
<p class="closing">You're caught up. That is everything on the ${label} page.</p>
</main>
<footer>
<p>Write-ups are written by AI from the sources linked with them and can contain errors. Check the source before you repeat a fact. This is not investment advice.</p>
</footer>
</body>
</html>
`;
}
