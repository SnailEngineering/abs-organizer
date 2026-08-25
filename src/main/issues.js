const MULTI_AUTHOR_RE = /\s*[&/]\s*|\s+and\s+/i

// Issues describe what is *wrong* with a book's current location. They drive
// the filters, the badges, and — via `structural` on the diff — whether a
// proposal is offered as a fix at all.
function computeIssues(folder, metadata, diff = null) {
  const issues = []
  const { segments, classification, asin } = folder

  // Structural issues detected by the classifier
  if (classification === 'ep_export') {
    issues.push({ code: 'ep_export', label: 'Old Audible export (_ep#)', severity: 'error' })
  }
  if (classification === 'flat_books') {
    issues.push({ code: 'flat_books', label: 'No author subfolder', severity: 'error' })
  }
  if (classification === 'needs_number') {
    issues.push({ code: 'needs_number', label: 'Missing series number', severity: 'warning' })
  }
  if (classification === 'duplicate') {
    issues.push({ code: 'duplicate', label: 'Duplicate entry', severity: 'error' })
  }
  if (classification === 'anomaly') {
    issues.push({ code: 'anomaly', label: 'Unrecognized format', severity: 'warning' })
  }

  if (metadata) {
    // Folder name is missing the Audible ID but we found one
    if (!asin && metadata.asin) {
      issues.push({ code: 'missing_asin', label: 'Missing Audible ID', severity: 'warning' })
    }

    // Author folder doesn't match the first Audnexus author
    if (metadata.authors?.length > 0 && segments.length > 1) {
      const folderAuthor = segments[0]
      const correctAuthor = metadata.authors[0]
      if (folderAuthor !== correctAuthor) {
        if (MULTI_AUTHOR_RE.test(folderAuthor)) {
          issues.push({ code: 'multi_author', label: 'Multiple authors in path', severity: 'warning' })
        } else {
          issues.push({ code: 'wrong_author', label: 'Wrong author folder', severity: 'warning' })
        }
      }
    }
  }

  // Issues only visible once the proposed location is known.
  if (diff) {
    // A book sitting directly under its author folder that metadata says
    // belongs to a series. Specified as a target pattern but previously
    // undetectable — the classifier calls these `clean` because they are
    // correctly named, just filed one level too high.
    const has = code => issues.some(i => i.code === code)
    if (diff.series && diff.current.series == null && diff.proposed.series != null && !has('flat_books')) {
      issues.push({
        code: 'root_level_series_book',
        label: 'Belongs in a series folder',
        severity: 'warning',
      })
    }

    if (diff.number && !has('needs_number') && diff.proposed.number != null) {
      issues.push({
        code: diff.current.number == null ? 'needs_number' : 'wrong_number',
        label: diff.current.number == null ? 'Missing series number' : 'Wrong series number',
        severity: 'warning',
      })
    }
  }

  return issues
}

module.exports = { computeIssues }
