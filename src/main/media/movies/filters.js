// The movie review screen's filters, as SQL fragments over the `item` table and
// its `issue` rows. One fragment answers both a tab's count and its list, so
// the two cannot disagree.

const { diffFlag, anyIssue } = require('../../filters')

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
    help: 'Every film found, including the ones already filed correctly.',
    where: '1',
  },
  {
    id: 'missing_year',
    label: 'Missing year',
    help: "No year in the folder name. Two films share a title more often than you'd think.",
    where: anyIssue(['missing_year']),
  },
  {
    id: 'wrong_year',
    label: 'Wrong year',
    help: 'The year in the folder name disagrees with TMDB — a server will match the wrong film.',
    where: anyIssue(['wrong_year']),
  },
  {
    id: 'no_folder',
    label: 'No folder',
    help: 'A film sitting loose in the library. Fixing one moves files, so it is off until switched on.',
    where: anyIssue(['no_folder']),
  },
  {
    id: 'release_noise',
    label: 'Release junk',
    help: 'The folder is named for the file — resolution, source, codec, release group.',
    where: anyIssue(['release_noise']),
  },
  {
    id: 'shelved',
    label: 'On a shelf',
    help: 'Inside a genre or downloads folder rather than directly under the library root.',
    where: anyIssue(['shelved']),
  },
  {
    id: 'edition_in_title',
    label: 'Edition in title',
    help: "The cut is part of the title rather than written as {edition-…}.",
    where: anyIssue(['edition_in_title']),
  },
  {
    id: 'missing_id',
    label: 'Missing ID',
    help: 'The layout asks for a provider ID and the folder name carries none.',
    where: anyIssue(['missing_id']),
  },
  {
    id: 'bad_name',
    label: "Can't read the name",
    help: 'Nothing but resolution, codec and release group — no title to search on.',
    where: anyIssue(['anomaly']),
  },
  {
    id: 'duplicate',
    label: 'Duplicate',
    help: 'The same film found in more than one place. Pick which copy to keep.',
    where: anyIssue(['duplicate']),
  },
  {
    id: 'no_match',
    label: 'No match found',
    help: 'Nothing on TMDB matched confidently, so there is no proposal. Use Edit to search by hand.',
    where: 'item.pending = 0 AND item.metadata IS NULL',
  },
  {
    id: 'title_differs',
    label: 'Title differs',
    help: "Correctly filed, but the folder title differs from TMDB's. Never bulk-selected.",
    where: `item.cosmetic = 1 AND ${diffFlag('title')} = 1`,
  },
  {
    id: 'pending',
    label: 'Still looking up',
    help: 'Metadata lookup has not reached these yet.',
    where: 'item.pending = 1',
  },
]

module.exports = { FILTERS }
