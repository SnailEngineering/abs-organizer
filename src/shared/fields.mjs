// Read one value out of a metadata record by a dotted path — `authors.0`.
//
// A media type says which of its fields fills a slot on the card, identifies a
// duplicate or seeds an edit field; this is what turns that name into a value
// without the renderer knowing what any of them mean.
export function valueAt(obj, path) {
  if (!path) return null
  const found = String(path).split('.').reduce((o, k) => (o == null ? o : o[k]), obj)
  return found ?? null
}
