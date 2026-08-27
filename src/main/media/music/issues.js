const { compact } = require('../../match')

// What is wrong with a track's name and place. The richer layer above
// classification: this one has metadata in hand and may report several things
// at once.

function computeIssues(item, metadata, diff = null) {
  const issues = []
  const has = code => issues.some(i => i.code === code)
  const album = item.album ?? {}

  switch (item.classification) {
    case 'unnumbered':
      // Unless the record answered it. A file nothing numbered can still be
      // placed when the release has exactly one track by that name, and once
      // it has been, saying "can't tell which track this is" is a lie about an
      // item that now has a proposal.
      if (metadata?.track == null) {
        issues.push({ code: 'unnumbered', label: "Can't tell which track this is", severity: 'warning' })
      }
      break
    case 'no_album_folder':
      issues.push({ code: 'no_album_folder', label: 'Not inside an album folder', severity: 'warning' })
      break
    case 'untagged':
      issues.push({ code: 'untagged', label: 'No tags — read from the path alone', severity: 'warning' })
      break
    case 'box_set':
      issues.push({ code: 'box_set', label: `Part of "${album.album}"`, severity: 'info' })
      break
    case 'multi_disc':
      issues.push({ code: 'multi_disc', label: `Disc ${item.disc ?? '?'} of ${album.discTotal ?? '?'}`, severity: 'info' })
      break
    case 'various_artists':
      issues.push({ code: 'various_artists', label: 'Compilation', severity: 'info' })
      break
    case 'live':
      issues.push({ code: 'live', label: 'Live album', severity: 'info' })
      break
    case 'remaster':
      issues.push({ code: 'remaster', label: 'Remaster', severity: 'info' })
      break
  }

  // A track that was read but had nothing readable in it — a truncated
  // download, or an HTML error page named `.mp3`. Worth saying plainly,
  // because the file itself is what is broken and no rename will fix it.
  if (item.tagError && !has('untagged')) {
    issues.push({ code: 'unreadable', label: `Tags could not be read: ${item.tagError}`, severity: 'error' })
  }

  if (metadata) {
    // The artist folder disagreeing is the one that moves an entire
    // discography, so it is worth saying in its own words.
    const artistFolder = item.segments?.[0]
    if (artistFolder && metadata.albumArtist && compact(artistFolder) !== compact(metadata.albumArtist)) {
      issues.push({
        code: 'wrong_artist',
        label: `Artist folder should be "${metadata.albumArtist}"`,
        severity: 'warning',
      })
    }
    if (!metadata.year) {
      // A media server tells two records of one name apart by their year, and
      // an artist who re-recorded an album has two.
      issues.push({ code: 'no_year', label: 'No year for this record', severity: 'info' })
    }
    if (!metadata.title) {
      issues.push({ code: 'no_track_title', label: 'Nothing knows what this track is called', severity: 'info' })
    }
    if (metadata.source === 'tags' && !metadata.releaseId) {
      issues.push({
        code: 'tags_only',
        label: 'Filed from its tags — no provider match',
        severity: 'info',
      })
    }
  }

  if (diff) {
    if (diff.albumArtist && !has('wrong_artist')) {
      issues.push({ code: 'wrong_artist', label: 'Wrong artist folder', severity: 'warning' })
    }
    if (diff.album) {
      issues.push({ code: 'album_folder', label: `Album folder should be "${diff.proposed?.album ?? ''}"`, severity: 'warning' })
    }
    if (diff.discNumber && !has('multi_disc')) {
      issues.push({ code: 'wrong_disc', label: 'Wrong disc number', severity: 'warning' })
    }
    if (diff.trackNumber && !has('unnumbered')) {
      issues.push({ code: 'wrong_track', label: 'Wrong track number', severity: 'warning' })
    }
    // The file is called something else and no parsed part says why — a rip
    // named "Track 04.mp3", or one carrying the artist in front of everything.
    if (diff.name && !has('unnumbered')) {
      issues.push({ code: 'file_name', label: 'File is not named for its track', severity: 'warning' })
    }
  }

  return issues
}

module.exports = { computeIssues }
