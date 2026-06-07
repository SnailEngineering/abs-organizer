const MULTI_AUTHOR_RE = /\s*[&/]\s*|\s+and\s+/i

function computeIssues(folder, metadata) {
  const issues = []
  const { segments, classification, asin } = folder

  // Structural issues detected by classifier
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

  return issues
}

module.exports = { computeIssues }
