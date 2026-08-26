// The review list's filters, as SQL.
//
// These used to be a JS predicate per filter, evaluated in the renderer over
// every book in the library — which meant the renderer held every book, and
// the counts on the filter tabs were a full pass over all of them on every
// keystroke. Both are the same fragment now: the tab count is
// `SUM(CASE WHEN <where> THEN 1 ELSE 0 END)` and the list is
// `WHERE <where>`, so a count can never disagree with what clicking it shows.
//
// Phase 4 moves this array into the audiobook media type; the shape is already
// what the registry will ask for.

// Names whose word boundaries are gone, books outside any author folder, old
// exports, and folders nested past the walk limit. Grouped because they are
// all "this folder name or location is broken" rather than a metadata
// disagreement, and a book usually has more than one of them at once.
const BAD_STRUCTURE = ['ep_export', 'flat_books', 'anomaly', 'deep_nesting']

const quote = code => `'${String(code).replace(/'/g, "''")}'`
const anyIssue = codes =>
  `EXISTS (SELECT 1 FROM issue WHERE issue.item_id = item.id AND issue.code IN (${codes.map(quote).join(', ')}))`

// `diff` is stored as JSON and its component flags are booleans, so json_extract
// gives back 1 or 0 — and NULL for an item that has no diff at all.
const diffFlag = key => `COALESCE(json_extract(item.diff, '$.${key}'), 0)`

const FILTERS = [
  {
    id: 'issues',
    label: 'Needs attention',
    help: 'Everything with something wrong. The default working list.',
    where: 'EXISTS (SELECT 1 FROM issue WHERE issue.item_id = item.id)',
  },
  {
    id: 'all',
    label: 'All',
    help: 'Every book found, including the ones already filed correctly.',
    where: '1',
  },
  {
    id: 'location',
    label: 'Wrong location',
    help: 'Would end up in a different author or series folder. The broadest placement filter.',
    // The question the other structural filters only answer in pieces:
    // whichever issue caused it, would this book end up somewhere else?
    where: `${diffFlag('author')} = 1 OR ${diffFlag('series')} = 1`,
  },
  {
    id: 'missing_asin',
    label: 'Missing ASIN',
    help: 'No Audible ID in the folder name, though one was found for the book.',
    where: anyIssue(['missing_asin']),
  },
  {
    id: 'wrong_author',
    label: 'Wrong author',
    help: "The author folder doesn't match the book's first credited author.",
    where: anyIssue(['wrong_author']),
  },
  {
    id: 'multi_author',
    label: 'Multi-author path',
    help: 'Folder names two or more authors. The target layout files under the first.',
    where: anyIssue(['multi_author']),
  },
  {
    id: 'needs_number',
    label: 'Missing series #',
    help: 'Part of a series, but the folder carries no position number.',
    where: anyIssue(['needs_number']),
  },
  {
    id: 'wrong_number',
    label: 'Wrong series #',
    help: 'The position in the folder name disagrees with the series.',
    where: anyIssue(['wrong_number']),
  },
  {
    id: 'root_level_series_book',
    label: 'Belongs in series',
    help: 'Sits directly under the author but belongs inside a series folder.',
    where: anyIssue(['root_level_series_book']),
  },
  {
    id: 'bad_structure',
    label: 'Bad structure',
    help: 'Old _ep# exports, books outside any author folder, names with no word breaks, and folders nested too deep.',
    where: anyIssue(BAD_STRUCTURE),
  },
  {
    id: 'duplicate',
    label: 'Duplicate',
    help: 'The same book found in more than one place. Pick which copy to keep.',
    where: anyIssue(['duplicate']),
  },
  {
    id: 'no_match',
    label: 'No match found',
    help: 'Nothing on Audible matched confidently, so there is no proposal. Use Edit to search by hand.',
    where: 'item.pending = 0 AND item.metadata IS NULL',
  },
  {
    // Split from `number_style` because they are different decisions. Changing
    // a title is a judgement about one book; restyling a number is a
    // convention across a series. Bundled, approving one meant approving both.
    id: 'title_differs',
    label: 'Title differs',
    help: "Correctly filed, but the folder title differs from Audible's. Never bulk-selected.",
    where: `item.cosmetic = 1 AND ${diffFlag('title')} = 1`,
  },
  {
    id: 'number_style',
    label: 'Number style',
    help: 'Right position, different formatting — 1 versus 01, or [01] versus 01 -.',
    where: `item.cosmetic = 1 AND ${diffFlag('title')} = 0 AND ${diffFlag('padding')} = 1`,
  },
  {
    id: 'pending',
    label: 'Still looking up',
    help: 'Metadata lookup has not reached these yet.',
    where: 'item.pending = 1',
  },
]

const BY_ID = new Map(FILTERS.map(f => [f.id, f]))

function whereFor(filterId) {
  return (BY_ID.get(filterId) ?? BY_ID.get('all')).where
}

// The text a search matches against: the path, the folder name, and the
// metadata a person would search by. `authors` is a JSON array, so it matches
// as its own text — a substring of a name still finds the book, and the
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
function describe() {
  return FILTERS.map(({ id, label, help }) => ({ id, label, help }))
}

module.exports = { FILTERS, BAD_STRUCTURE, whereFor, describe, SEARCH_TEXT, likePattern }
