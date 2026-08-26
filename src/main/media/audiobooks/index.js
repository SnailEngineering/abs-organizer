const path = require('path')
const audnexus = require('./audnexus')
const classifier = require('./classifier')
const detect = require('./detect')
const { names, parseBookFolder } = require('./folder-name')
const { extractAsin } = require('./asin')
const { computeIssues } = require('./issues')
const { FILTERS } = require('./filters')
const { TOKENS, TEMPLATES } = require('./layout')
const { diffLocation } = require('../../structure')
const { compact } = require('../../match')

// The audiobook media type. Everything Audible-shaped lives in this directory;
// the core asks through this object and never reaches past it.

// Audible's catalog is region-scoped: Audnexus answers 404 REGION_UNAVAILABLE
// for a book not sold in the store it is asked about, including titles that are
// perfectly ordinary elsewhere. Without a way to say which store a library came
// from, those books simply never resolve.
const AUDIBLE_REGIONS = [
  { value: 'us', label: 'United States' },
  { value: 'uk', label: 'United Kingdom' },
  { value: 'ca', label: 'Canada' },
  { value: 'au', label: 'Australia' },
  { value: 'de', label: 'Germany' },
  { value: 'fr', label: 'France' },
  { value: 'es', label: 'Spain' },
  { value: 'it', label: 'Italy' },
  { value: 'in', label: 'India' },
  { value: 'jp', label: 'Japan' },
  { value: 'br', label: 'Brazil' },
]

const audiobooks = {
  id: 'audiobooks',
  label: 'Audiobooks',
  // The uppercase line across the top of the home card: whose conventions this
  // library is being tidied into.
  kind: 'AudioBookshelf',
  service: 'Audible metadata',
  status: 'ready',
  // What one item is called, for the first card metric.
  unit: 'Books',
  // The fourth card metric — the one that differs per type.
  metric: { id: 'cachedLookups', label: 'Cached lookups' },
  provider: 'audnexus',
  // What this provider's id is called, and which metadata field holds it, for
  // the parts of the UI that mention it.
  idLabel: 'Audible ID',
  idField: 'asin',
  icon: '<path d="M9 27v-3a15 15 0 0 1 30 0v3M9 27h5a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H12a3 3 0 0 1-3-3v-10ZM39 27h-5a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h2a3 3 0 0 0 3-3V27Z"/>',

  // What the add-library flow and the settings screen ask for. A field marked
  // `credential` being empty is what "not configured" means.
  settings: [
    {
      id: 'region',
      label: 'Audible region',
      type: 'select',
      options: AUDIBLE_REGIONS,
      default: 'us',
      help: 'Where your books were bought. Lookups for titles sold only in another store come back empty.',
    },
  ],

  // What each level of the path means. The last role is the item folder; the
  // ones before it are its containers, outermost first.
  roles: [
    { id: 'author', label: 'author folder' },
    { id: 'series', label: 'series folder' },
    { id: 'book', label: 'book folder' },
  ],
  // How the item folder's own name is read and compared.
  names,

  // What the review card shows in each of its three slots, by metadata field.
  // The card renders a film without being changed because it reads this rather
  // than reaching for `seriesName`.
  card: {
    placeholder: '📚',
    pill: 'seriesName',
    pillDetail: { field: 'seriesPosition', prefix: '#' },
    byline: 'authors.0',
  },

  // The edit drawer's form. `from` is the metadata field the value starts at
  // when it differs from the field's own name; `requires` is a field that has
  // to be filled in for this one to mean anything.
  editFields: [
    { id: 'author', label: 'Author', from: 'authors.0' },
    { id: 'title', label: 'Title', required: true },
    { id: 'seriesName', label: 'Series', placeholder: '(none)' },
    {
      id: 'seriesPosition', label: 'Series #', placeholder: '(none)',
      pattern: '^\\d+(\\.\\d+)?$', patternHelp: 'Must be a number, e.g. 1 or 2.5',
      requires: 'seriesName', requiresHelp: 'Needed for a numbered item',
    },
    {
      id: 'asin', label: 'ASIN', placeholder: '(none)',
      // Both B-prefixed and numeric (ISBN-style) Audible IDs are valid.
      pattern: '^(B[A-Z0-9]{9}|\\d{9}[\\dX])$', patternHelp: 'Looks like B003P2WO5E or 1478948000',
    },
  ],
  // Which edit field narrows a search, beside the title.
  searchWith: 'author',

  // What identifies one book when no Audible ID is known, for duplicate
  // grouping, and which metadata a person would search their library by.
  dupeFields: ['authors.0', 'title'],
  searchFields: ['title', 'seriesName', 'authors'],

  capabilities: {
    // What this type moves. Audiobooks move whole folders and never touch a
    // file inside one: AudioBookshelf re-identifies moved folders by content
    // hash, so renaming their contents breaks re-identification.
    moves: 'folder',
    // Phase 7's hard guard, enforced in preflight and the executor.
    renamesFiles: false,
  },

  // The review screen's tabs, as SQL fragments over the `item` table. One
  // fragment answers both a tab's count and its list, so the two cannot
  // disagree.
  filters: FILTERS,

  // The layout presets a library of this type can be pointed at, and the
  // tokens a hand-written pattern may use. `templates[0]` is what a library
  // that has never chosen gets.
  templates: TEMPLATES,
  tokens: TOKENS,

  // --- behaviour ----------------------------------------------------------

  detectItem: detect.detectItem,
  looksLikeItemFolder: detect.looksLikeItemFolder,

  // The fields this type reads off a folder name — the same shape
  // `detectItem` puts on a freshly scanned item, so an item rebuilt from its
  // stored row carries them too. The core merges them without knowing that
  // `asin` is what an Audible ID is called.
  fieldsFromName: name => ({ asin: extractAsin(name) }),

  // How this type recognises the same item across two scans, so a rescan does
  // not re-fetch a book it already resolved.
  identityOf: item => item.asin ?? null,

  // Which field of this provider's metadata is the id stored in
  // `item.external_id`.
  externalIdOf: metadata => metadata?.asin ?? null,

  // The scan facts this type keeps that have no column of their own.
  extraFor: item => ({
    ...(item.notInAuthorFolder ? { notInAuthorFolder: true } : {}),
    ...(item.multiDisc ? { multiDisc: true, discCount: item.discCount ?? null } : {}),
  }),

  classifyAll: classifier.classifyAll,
  computeIssues,

  identify: (item, cache, options) => audnexus.fetchMetadata(item, cache, options),
  search: (title, author, options) => audnexus.searchTitleMulti(title, author, options),
  fetchById: (id, options) => audnexus.fetchOneByAsin(id, options),

  // Re-fetch one id and write it back to the cache. Used to refresh entries
  // that were served stale, after the visible pass is done.
  async refreshById(id, cache, { region } = {}) {
    const res = await audnexus.fetchByAsin(id, region)
    if (res.data) {
      cache.setById(id, { metadata: audnexus.normalize(res.data) })
      return true
    }
    // A region miss is a property of the configured region, not of the book,
    // so it is not written as a permanent negative. A network error leaves the
    // stale entry in place to be retried later.
    if (res.notFound && res.reason !== 'region_unavailable') {
      cache.setById(id, { metadata: null, notFound: true, reason: res.reason })
    }
    return false
  },

  // Where this item would go, and how that differs from where it is.
  //
  // Both the short title and the full official one are legitimate names. If the
  // folder already uses either, keep what it has rather than renaming it to the
  // other — the job is fixing bad names, not churning good ones. "The Lion: Son
  // of the Forest" should not become "The Lion".
  propose(item, metadata, root, { matchScore, pattern } = {}) {
    const build = options => {
      const proposal = audnexus.buildProposal(item, metadata, root, { matchScore, pattern, ...options })
      const proposedRelativePath = path.relative(root, proposal.proposedPath)
      return { proposal, proposedRelativePath, diff: diffLocation(item.relativePath, proposedRelativePath, audiobooks) }
    }

    const first = build()
    if (!first.diff.title) return first

    const current = parseBookFolder(item.folderName).title
    const accepted = audnexus.acceptableTitles(metadata).some(t => compact(t) === compact(current))
    return accepted ? build({ keepTitle: current }) : first
  },

  // What the edit drawer's fields mean, laid over whatever the item already
  // has. The drawer's inputs are this type's — an ASIN, a series position — so
  // reading them is this type's job too.
  mergeOverrides(item, overrides = {}) {
    const current = item.metadata ?? {}
    return {
      asin: overrides.asin ?? current.asin ?? null,
      title: overrides.title ?? current.title ?? item.folderName,
      authors: overrides.author ? [overrides.author] : (current.authors ?? []),
      seriesName: overrides.seriesName !== undefined
        ? (overrides.seriesName || null)
        : current.seriesName ?? null,
      seriesPosition: overrides.seriesPosition !== undefined
        ? (overrides.seriesPosition === '' ? null : overrides.seriesPosition)
        : current.seriesPosition ?? null,
      coverUrl: overrides.coverUrl ?? current.coverUrl ?? null,
    }
  },

  // The edit drawer's version: a hand-entered match is an explicit
  // instruction, so no title is kept back from it.
  rebuild(item, metadata, root, { pattern } = {}) {
    const proposal = audnexus.buildProposal(item, metadata, root, { pattern })
    const proposedRelativePath = path.relative(root, proposal.proposedPath)
    return { proposal, proposedRelativePath, diff: diffLocation(item.relativePath, proposedRelativePath, audiobooks) }
  },

  // Lookups are rate-limited process-wide, so cancelling reaches into the
  // provider rather than just dropping results on the floor.
  cancel: audnexus.cancel,
  resetCancel: audnexus.resetCancel,
}

module.exports = audiobooks
