const SERIES_NUMBER_RE = /^\d+(\.\d+)?\s*-\s/
const EP_EXPORT_RE = /_ep\d+$/i
const ASIN_IN_NAME_RE = /\[[B][A-Z0-9]{9}\]/
const CAMEL_JUNCTION_RE = /[a-z][A-Z]/
const BOOKS_FLAT_RE = /^books$/i

function classify(folder) {
  const { folderName, segments } = folder
  const parentName = segments.length >= 2 ? segments[segments.length - 2] : ''

  if (BOOKS_FLAT_RE.test(parentName)) return 'flat_books'

  if (EP_EXPORT_RE.test(folderName)) return 'ep_export'

  if (
    (folderName === folderName.toLowerCase() && /[a-z]{8,}/.test(folderName)) ||
    (CAMEL_JUNCTION_RE.test(folderName) && !folderName.includes(' '))
  ) {
    return 'anomaly'
  }

  const depth = segments.length - 1

  if (depth === 2) {
    return SERIES_NUMBER_RE.test(folderName) ? 'clean' : 'needs_number'
  }

  if (depth === 1) {
    // author/book — clean if it has an ASIN; otherwise anomaly until metadata can confirm
    return ASIN_IN_NAME_RE.test(folderName) ? 'clean' : 'anomaly'
  }

  return 'anomaly'
}

function classifyAll(folders) {
  const asinIndex = new Map()

  for (const folder of folders) {
    if (folder.asin) {
      const list = asinIndex.get(folder.asin) ?? []
      list.push(folder)
      asinIndex.set(folder.asin, list)
    }
  }

  return folders.map(folder => {
    if (folder.asin && (asinIndex.get(folder.asin)?.length ?? 0) > 1) {
      return { ...folder, classification: 'duplicate' }
    }
    return { ...folder, classification: classify(folder) }
  })
}

module.exports = { classify, classifyAll }
