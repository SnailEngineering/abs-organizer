// The music review screen's filters, as SQL fragments over the `item` table
// and its `issue` rows.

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
    help: 'Every track found, including the ones already named correctly.',
    where: '1',
  },
  {
    id: 'file_name',
    label: 'Badly named',
    help: 'The file is not named for its track — "Track 04.mp3", or a number and nothing else.',
    where: anyIssue(['file_name']),
  },
  {
    id: 'album_folder',
    label: 'Album folder',
    help: 'The album folder disagrees with the record. Fixing it moves every track on it.',
    where: anyIssue(['album_folder']),
  },
  {
    id: 'wrong_artist',
    label: 'Artist folder',
    help: 'The artist folder disagrees. Fixing it moves an entire discography.',
    where: anyIssue(['wrong_artist']),
  },
  {
    id: 'untagged',
    label: 'No tags',
    help: 'Nothing was written inside these files, so everything comes from the path.',
    where: anyIssue(['untagged', 'unreadable']),
  },
  {
    id: 'unnumbered',
    label: "Can't place",
    help: 'Nothing says which track this is. Never guessed.',
    where: anyIssue(['unnumbered', 'no_album_folder']),
  },
  {
    id: 'various_artists',
    label: 'Compilations',
    help: 'Records by more than one artist, filed under Various Artists.',
    where: anyIssue(['various_artists']),
  },
  {
    id: 'multi_disc',
    label: 'Multi-disc',
    help: 'Sets and box sets. The disc folders are flattened into the track names.',
    where: anyIssue(['multi_disc', 'box_set']),
  },
  {
    id: 'no_match',
    label: 'No match found',
    help: 'Nothing on MusicBrainz matched and the tags said too little. Use Edit to search by hand.',
    where: 'item.pending = 0 AND item.metadata IS NULL',
  },
  {
    id: 'title_differs',
    label: 'Title differs',
    help: "Correctly placed, but the track title differs from the provider's.",
    where: `item.cosmetic = 1 AND ${diffFlag('trackTitle')} = 1`,
  },
  {
    id: 'pending',
    label: 'Still looking up',
    help: 'Metadata lookup has not reached these yet.',
    where: 'item.pending = 1',
  },
]

module.exports = { FILTERS }
