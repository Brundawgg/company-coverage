// Page HTML from plain data. No file or network access.
import { createHash } from 'node:crypto';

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

const MAX_STORIES = 5;

const SAMPLE_NOTICE =
  'Sample page. The stories and the featured company are invented to show the layout. Only the Federal Register list is real.';
const NO_SOURCE = 'No source. This is an invented example.';
const NO_COMPANY = 'No featured company yet. It will appear here once one is written.';

// Content is written by hand now and by a model later, so only an https address becomes a link.
function renderSource({ publisher, url }) {
  if (typeof url !== 'string' || !url.startsWith('https://')) return esc(publisher);
  return `<a href="${esc(url)}">${esc(publisher)}</a>`;
}

const sourceLinks = (sources) => (sources?.length ? `Sources: ${sources.map(renderSource).join(', ')}` : null);

const writtenOn = (item) => `${item.sample ? 'Sample written' : 'Written'} ${esc(formatCalendarDate(item.written))}`;

// A missing part is left out entirely, so no blank line or doubled separator is left behind.
const lines = (...parts) => parts.flat().filter(Boolean).join('\n');

function renderStory(story) {
  const meta = [story.type && esc(story.type), story.status && esc(story.status), writtenOn(story)].filter(Boolean);
  const sources = story.sample ? NO_SOURCE : sourceLinks(story.sources);

  return lines(
    `<article class="${story.sample ? 'story sample' : 'story'}">`,
    story.sample && '<p class="sample-label">Sample, not real news</p>',
    `<h3>${esc(story.headline)}</h3>`,
    `<p class="meta">${meta.join(' · ')}</p>`,
    `<p>${esc(story.what)}</p>`,
    `<p>${esc(story.why)}</p>`,
    story.helps && `<p><strong>Helps:</strong> ${esc(story.helps)}</p>`,
    story.hurts && `<p><strong>Hurts:</strong> ${esc(story.hurts)}</p>`,
    sources && `<p class="sources">${sources}</p>`,
    '</article>',
  );
}

function renderStories(stories) {
  if (stories.length === 0) return null;
  const heading = stories.some((story) => story.sample) ? 'Stories (samples)' : 'Stories';
  return lines('<section class="stories">', `<h2>${heading}</h2>`, stories.map(renderStory), '</section>');
}

function renderCompany(company) {
  const snapshot = [company.ownership, company.subSector, `Size: ${company.size || 'not disclosed'}`]
    .filter(Boolean)
    .map(esc);
  const sources = company.sample ? NO_SOURCE : sourceLinks(company.sources);
  const written = `${writtenOn(company)}.`;

  return lines(
    `<section class="${company.sample ? 'company sample' : 'company'}">`,
    `<h2>${company.sample ? 'Featured company (sample)' : 'Featured company'}</h2>`,
    company.sample && '<p class="sample-label">Sample, not a real company</p>',
    `<h3>${esc(company.name)}</h3>`,
    `<p class="meta">${snapshot.join(' · ')}</p>`,
    '<h4>Why it is featured</h4>',
    `<p>${esc(company.whyFeatured)}</p>`,
    '<h4>What it does</h4>',
    `<p>${esc(company.whatItDoes)}</p>`,
    '<h4>How it makes money</h4>',
    company.howItMakesMoney.map((paragraph) => `<p>${esc(paragraph)}</p>`),
    `<p class="sources">${sources ? `${sources}${company.sample ? '' : '.'} ` : ''}${written}</p>`,
    '</section>',
  );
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

// The sector tabs are plain links, so they work with scripts off. The script, when there is one,
// follows the row directly, so it has run before the page is first drawn.
function renderTabs(tabs, script) {
  if (tabs.length === 0) return null;
  return lines(
    '<nav class="tabs" aria-label="Sectors">',
    tabs.map(({ label, href, current }) => `<a href="${esc(href)}"${current ? ' aria-current="page"' : ''}>${esc(label)}</a>`),
    '</nav>',
    script && `<script>${script}</script>`,
  );
}

const hashOf = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

// The browser may apply this exact style, run this exact script and load nothing else.
function securityPolicy(styles, script) {
  return [
    "default-src 'none'",
    `style-src ${styles ? hashOf(styles) : "'none'"}`,
    script && `script-src ${hashOf(script)}`,
    "base-uri 'none'",
    "form-action 'none'",
  ]
    .filter(Boolean)
    .join('; ');
}

// `homeLink` is given for every sector but the home one. Such a sector with no data at all is not set up.
export function renderPage({ sector, data, styles = '', tabs = [], script = '', homeLink = null }) {
  const label = esc(sector.label);
  const title = `Company Coverage: ${label}`;
  const description = `${label} news and one company to know. A short page.`;
  const updated = formatUpdated(data.lastUpdated);
  const stories = (data.stories ?? []).slice(0, MAX_STORIES);
  const company = data.company ?? null;
  const hasSample = company?.sample || stories.some((story) => story.sample);
  const notSetUp = homeLink && !data.lastUpdated && data.notices.length === 0 && stories.length === 0 && !company;
  const nav = renderTabs(tabs, script);

  const content = notSetUp
    ? `<p class="not-set-up">${label} is not set up yet. <a href="${esc(homeLink.href)}">Read ${esc(homeLink.label)}</a></p>`
    : lines(
        hasSample && `<p class="notice">${SAMPLE_NOTICE}</p>`,
        '<div class="columns">',
        `<div class="${company ? 'news' : 'news full'}">`,
        '<section class="notices">',
        '<h2>Latest from the Federal Register</h2>',
        '<p class="meta">Official notice titles, shown as published.</p>',
        renderNotices(data.notices),
        '</section>',
        renderStories(stories),
        !company && `<p class="no-company">${NO_COMPANY}</p>`,
        '</div>',
        company && renderCompany(company),
        '</div>',
        `<p class="closing">You're caught up. That is everything on the ${label} page.</p>`,
      );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${securityPolicy(styles, script)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#121212" media="(prefers-color-scheme: dark)">
<title>${title}</title>
<meta name="description" content="${description}">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">${styles ? `\n<style>${styles}</style>` : ''}
</head>
<body>
<header class="masthead">
<h1>Company Coverage</h1>
<p class="updated">${updated ? `Last updated ${esc(updated)}` : 'Update time not available'}</p>
</header>
${nav ? `${nav}\n` : ''}<main>
${content}
</main>
<footer>
<p>Write-ups are written by AI from the sources linked with them and can contain errors. Check the source before you repeat a fact. This is not investment advice.</p>
</footer>
</body>
</html>
`;
}
