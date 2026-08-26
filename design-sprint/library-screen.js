const libraryId = document.body.dataset.library
const libraryTheme = document.body.dataset.theme
const themeSuffix = libraryTheme === 'light' ? '-light' : ''
const homeFile = libraryTheme === 'light' ? 'snail-wrangler-home-light.html' : 'snail-wrangler-home.html'

const libraryScreens = {
  music: {
    title: 'Music', service: 'Plex · Jellyfin', path: '/Volumes/CoyoteLake/Music', issueCount: '642', issueLabel: 'need attention',
    overview: [['Tracks', '18,472'], ['Albums', '1,286'], ['Need attention', '642', 'problem'], ['Last scanned', 'Yesterday, 10:42 PM']],
    notice: '642 proposed fixes are ready to review. Folder changes stay a dry run until you approve them.',
    issues: [
      { title: 'Daft Punk — Random Access Memories', from: 'DaftPunk/RandomAccessMemories', to: 'Daft Punk/2013 - Random Access Memories', badge: 'Album structure', tone: 'warning' },
      { title: 'Madvillain — Madvillainy', from: 'Madvillain/Madvillainy [2004]', to: 'Madvillain/2004 - Madvillainy', badge: 'Name format', tone: 'warning' },
      { title: 'Nujabes — Modal Soul', from: 'Nujabes/Modal Soul/01 feather.flac', to: 'Nujabes/2005 - Modal Soul/01 - Feather.flac', badge: 'Track naming', tone: 'warning' },
      { title: 'Boards of Canada — Music Has the Right to Children', from: 'Boards Of Canada/MusicHasTheRightToChildren', to: 'Boards of Canada/1998 - Music Has the Right to Children', badge: 'Artist & album', tone: 'danger' },
    ],
  },
  movies: {
    title: 'Movies', service: 'Plex · Jellyfin', path: '/Volumes/CoyoteLake/Movies', issueCount: '73', issueLabel: 'need attention',
    overview: [['Movies', '1,284'], ['Duplicates', '16'], ['Need attention', '73', 'problem'], ['Last scanned', 'Aug 23, 6:08 PM']],
    notice: '73 proposed fixes are ready to review, including 16 potential duplicates that need a keeper selected.',
    issues: [
      { title: 'Dune: Part Two', from: 'Dune Part Two 2024', to: 'Dune Part Two (2024)', badge: 'Year format', tone: 'warning' },
      { title: 'Blade Runner', from: 'BladeRunner/Blade Runner Final Cut', to: 'Blade Runner (1982) {edition-Final Cut}', badge: 'Edition', tone: 'warning' },
      { title: 'The Lord of the Rings: The Fellowship of the Ring', from: 'LOTR Fellowship Extended', to: 'The Lord of the Rings - The Fellowship of the Ring (2001) {edition-Extended}', badge: 'Title match', tone: 'danger' },
      { title: 'The Matrix', from: 'The Matrix [1080p]', to: 'The Matrix (1999)', badge: 'Duplicate', tone: 'danger' },
    ],
  },
  tv: {
    title: 'TV shows', service: 'Plex · Jellyfin', path: '/Volumes/CoyoteLake/TV Shows', issueCount: '114', issueLabel: 'need attention',
    overview: [['Shows', '218'], ['Episodes', '3,916'], ['Need attention', '114', 'problem'], ['Last scanned', 'Aug 22, 9:31 PM']],
    notice: '114 proposed fixes are ready to review. Specials and multi-episode files are kept out of bulk actions.',
    issues: [
      { title: 'The Bear', from: 'The Bear/Season1/The.Bear.S01E01.mkv', to: 'The Bear/Season 01/The Bear - S01E01 - System.mkv', badge: 'Season & title', tone: 'warning' },
      { title: 'Severance', from: 'Severance/S01/Severance.1x01.mkv', to: 'Severance/Season 01/Severance - S01E01 - Good News About Hell.mkv', badge: 'Episode format', tone: 'warning' },
      { title: 'Star Trek: Strange New Worlds', from: 'Star Trek Strange New Worlds/S2/Star.Trek.SNW.S02E01.mkv', to: 'Star Trek - Strange New Worlds/Season 02/Star Trek - Strange New Worlds - S02E01 - The Broken Circle.mkv', badge: 'Show title', tone: 'danger' },
      { title: 'The Last of Us', from: 'Last of Us/season 01/S01E03.mkv', to: 'The Last of Us/Season 01/The Last of Us - S01E03 - Long, Long Time.mkv', badge: 'Missing metadata', tone: 'warning' },
    ],
  },
}

const screen = libraryScreens[libraryId]
if (!screen) throw new Error(`Unknown mock library: ${libraryId}`)

function snailMark() {
  return '<svg class="snail" viewBox="0 0 52 42" aria-hidden="true"><path d="M12 29.5c0-8 6.3-14.5 14-14.5 6.9 0 12.5 5.1 12.5 11.5 0 4.8-3.8 8.5-8.5 8.5-3.8 0-6.8-2.8-6.8-6.2 0-2.8 2.2-5 5-5 2.1 0 3.8 1.5 3.8 3.5"/><path d="M4 35h34.5c5.2 0 8-2.1 9.5-6M12 29.5 8 21m4 8.5 7-7"/><circle cx="7.4" cy="19.8" r="1.1" fill="currentColor"/><circle cx="19.8" cy="21.1" r="1.1" fill="currentColor"/></svg>'
}

function overviewCard([label, value, tone]) {
  return `<div class="overview-card"><span class="metric-label">${label}</span><span class="metric-value ${tone ?? ''}">${value}</span></div>`
}

function issueRow(issue) {
  return `<div class="issue-row"><span class="issue-icon" aria-hidden="true">↳</span><div class="issue-copy"><div class="issue-title">${issue.title}</div><div class="path-line"><span>${issue.from}</span><span class="path-arrow">→</span><span>${issue.to}</span></div></div><span class="issue-badge ${issue.tone}">${issue.badge}</span></div>`
}

document.body.innerHTML = `<main class="mock-shell"><header class="topbar"><div class="brand">${snailMark()}Snail Wrangler</div><nav class="theme-links" aria-label="Theme"><a class="${libraryTheme === 'dark' ? 'active' : ''}" href="${libraryId}-library.html">Dark</a><a class="${libraryTheme === 'light' ? 'active' : ''}" href="${libraryId}-library-light.html">Light</a></nav></header><section class="review-header"><div class="review-title-row"><a class="back" href="${homeFile}" aria-label="Back to libraries">←</a><div><h1 class="review-title">${screen.title}</h1><code class="review-path">${screen.path}</code></div></div><div class="review-actions"><a class="btn" href="#scan">Scan library</a><a class="btn primary" href="#review">Review ${screen.issueCount} fixes →</a></div></section><section class="library-overview">${screen.overview.map(overviewCard).join('')}</section><div class="notice"><strong>Ready to review</strong><span>${screen.notice}</span></div><section class="issue-list" aria-label="Proposed fixes"><div class="table-head"><span>Proposed fixes</span></div>${screen.issues.map(issueRow).join('')}</section><footer class="review-footer"><span>Showing 4 of ${screen.issueCount} proposed fixes</span><a class="btn" href="#all">Show all fixes</a></footer></main>`
