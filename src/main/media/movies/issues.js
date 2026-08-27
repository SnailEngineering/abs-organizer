const { parseMovieFolder } = require('./folder-name')
const { compact } = require('../../match')

// What is wrong with a movie folder's current name and place. These drive the
// filters, the badges and — through `structural` on the diff — whether a
// proposal is offered as a fix at all.

function computeIssues(item, metadata, diff = null) {
  const issues = []
  const has = code => issues.some(i => i.code === code)

  switch (item.classification) {
    case 'missing_year':
      issues.push({ code: 'missing_year', label: 'No year in the folder name', severity: 'warning' })
      break
    case 'edition_in_title':
      issues.push({ code: 'edition_in_title', label: 'Edition written into the title', severity: 'info' })
      break
    case 'no_folder':
      issues.push({ code: 'no_folder', label: 'Not in a folder of its own', severity: 'warning' })
      break
    case 'duplicate':
      issues.push({ code: 'duplicate', label: 'Duplicate entry', severity: 'error' })
      break
    case 'anomaly':
      issues.push({ code: 'anomaly', label: "Can't read this folder name", severity: 'warning' })
      break
  }

  // Where it sits is independent of what it is called: a scene-named film on a
  // genre shelf has both problems and neither label should hide the other.
  if (item.shelved) {
    issues.push({ code: 'shelved', label: 'Not at the library root', severity: 'info' })
  }

  if (metadata) {
    const parsed = parseMovieFolder(item.folderName)

    // A year that disagrees is worse than one that is missing: a media server
    // will confidently match the wrong film.
    if (parsed.year && metadata.year && parsed.year !== metadata.year) {
      issues.push({
        code: 'wrong_year',
        label: `Year disagrees — TMDB says ${metadata.year}`,
        severity: 'warning',
      })
    }
    if (parsed.title && metadata.title && compact(parsed.title) !== compact(metadata.title)) {
      issues.push({ code: 'wrong_title', label: 'Title differs from TMDB', severity: 'info' })
    }
  }

  // Only visible once the proposed name is known. The id is reported as
  // missing only when the library's layout actually asks for one — under the
  // plain preset there is nothing missing.
  if (diff) {
    if (diff.year && !has('missing_year') && !has('wrong_year') && diff.proposed.year) {
      issues.push({
        code: diff.current.year ? 'wrong_year' : 'missing_year',
        label: diff.current.year ? 'Wrong year' : 'No year in the folder name',
        severity: 'warning',
      })
    }
    if (diff.id && !diff.current.imdbId && !diff.current.tmdbId) {
      issues.push({ code: 'missing_id', label: 'Missing provider ID', severity: 'info' })
    }
    // The folder is called something else and no parsed part says why, which
    // for a film means the name is resolution, source and release group. It
    // parses to the right title and year, so nothing above catches it — and it
    // is the single most obvious thing wrong with a downloaded library.
    //
    // Unless something above did catch it: an edition in the title and an
    // unreadable name are both renames with a reason already given, and saying
    // it twice tells the user nothing new.
    if (diff.name && !has('edition_in_title') && !has('anomaly') && !has('no_folder')) {
      issues.push({ code: 'release_noise', label: 'Release junk in the folder name', severity: 'warning' })
    }
  }

  return issues
}

module.exports = { computeIssues }
