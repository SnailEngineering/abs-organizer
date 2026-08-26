// The machinery every media type's filters run through. The filters themselves
// belong to the type — what `missing_asin` means is not something the review
// screen or the item repo can know — and arrive here as a list of
// `{ id, label, help, where }`, where `where` is a SQL fragment over the `item`
// table and its `issue` rows.

// `diff` is stored as JSON and its component flags are booleans, so json_extract
// gives back 1 or 0 — and NULL for an item that has no diff at all.
const diffFlag = key => `COALESCE(json_extract(item.diff, '$.${key}'), 0)`

const quote = code => `'${String(code).replace(/'/g, "''")}'`
const anyIssue = codes =>
  `EXISTS (SELECT 1 FROM issue WHERE issue.item_id = item.id AND issue.code IN (${codes.map(quote).join(', ')}))`

// Every type needs an "everything" tab, and the repo needs something safe to
// fall back on when asked for a filter that is not in the list.
const ALL = { id: 'all', label: 'All', help: 'Everything found, including what is already filed correctly.', where: '1' }

function whereFor(filters, filterId) {
  const found = (filters ?? []).find(f => f.id === filterId)
  if (found) return found.where
  return (filters ?? []).find(f => f.id === 'all')?.where ?? ALL.where
}

// The metadata fields a search looks through when the type does not say. The
// audiobook set, because they were the only type when this was written.
const DEFAULT_SEARCH_FIELDS = ['title', 'seriesName', 'authors']

// The text a search matches against: the path, the folder name, and whichever
// metadata fields the type says a person would search its items by — a series
// and an author for a book, a year and a director for a film. A field holding
// a JSON array matches as its own text, so a substring of a name still finds
// the item and the brackets around it are not something anyone types.
function searchText(fields = DEFAULT_SEARCH_FIELDS) {
  // The names come from a type's own declaration rather than from anything
  // typed, but they are being spliced into SQL, so they are held to the shape
  // a field name has.
  const safe = (fields ?? []).filter(f => /^[A-Za-z0-9_.]+$/.test(f))
  const columns = [
    'item.rel_path',
    'item.name',
    ...safe.map(f => `COALESCE(json_extract(item.metadata, '$.${f}'), '')`),
  ]
  return `lower(${columns.join(" || ' ' || ")})`
}

// LIKE treats % and _ as wildcards, so a search for "50%" or "Vol_1" would
// otherwise match far more than the user asked for.
function likePattern(query) {
  const escaped = String(query ?? '').trim().toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)
  return `%${escaped}%`
}

// The filters the UI offers, without the SQL — what goes over IPC.
function describe(filters) {
  return (filters ?? []).map(({ id, label, help }) => ({ id, label, help }))
}

module.exports = { whereFor, describe, diffFlag, anyIssue, searchText, DEFAULT_SEARCH_FIELDS, likePattern, ALL }
