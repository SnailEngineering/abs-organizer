// The television review screen's filters, as SQL fragments over the `item`
// table and its `issue` rows.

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
    help: 'Every episode found, including the ones already named correctly.',
    where: '1',
  },
  {
    id: 'file_name',
    label: 'Badly named',
    help: 'The file is not named for its episode — a scene release, or a bare S01E03.mkv.',
    where: anyIssue(['file_name']),
  },
  {
    id: 'season_folder',
    label: 'Season folder',
    help: 'Season1, S01, season 01 — anything that is not "Season 01".',
    where: anyIssue(['season_folder', 'no_season_folder']),
  },
  {
    id: 'wrong_show',
    label: 'Show name',
    help: "The show folder disagrees with the provider. Fixing it moves every episode of the series.",
    where: anyIssue(['wrong_show']),
  },
  {
    id: 'unnumbered',
    label: "Can't place",
    help: 'Nothing in the name or the folder says which episode this is. Never guessed.',
    where: anyIssue(['unnumbered']),
  },
  {
    id: 'special',
    label: 'Specials',
    help: 'Season zero. Individually approvable, never swept up in a bulk action.',
    where: anyIssue(['special']),
  },
  {
    id: 'multi_episode',
    label: 'Multi-episode',
    help: 'Two or more episodes in one file. Individually approvable, never bulk-selected.',
    where: anyIssue(['multi_episode']),
  },
  {
    id: 'no_match',
    label: 'No match found',
    help: 'Nothing on TMDB matched, so there is no proposal. Use Edit to search by hand.',
    where: 'item.pending = 0 AND item.metadata IS NULL',
  },
  {
    id: 'title_differs',
    label: 'Title differs',
    help: "Correctly placed, but the episode title differs from the provider's.",
    where: `item.cosmetic = 1 AND ${diffFlag('episodeTitle')} = 1`,
  },
  {
    id: 'pending',
    label: 'Still looking up',
    help: 'Metadata lookup has not reached these yet.',
    where: 'item.pending = 1',
  },
]

module.exports = { FILTERS }
