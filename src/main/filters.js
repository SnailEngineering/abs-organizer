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

// The text a search matches against: the path, the folder name, and the
// metadata a person would search by. `authors` is a JSON array, so it matches
// as its own text — a substring of a name still finds the item, and the
// brackets and quotes around it are not something anyone types.
const SEARCH_TEXT = `lower(
  item.rel_path || ' ' || item.name || ' ' ||
  COALESCE(json_extract(item.metadata, '$.title'), '') || ' ' ||
  COALESCE(json_extract(item.metadata, '$.seriesName'), '') || ' ' ||
  COALESCE(json_extract(item.metadata, '$.authors'), '')
)`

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

module.exports = { whereFor, describe, diffFlag, anyIssue, SEARCH_TEXT, likePattern, ALL }
