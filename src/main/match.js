// Fuzzy matching between a folder name and a metadata candidate.
//
// Folder names in a messy library lose spaces and punctuation
// ("theemporersblades", "FreetheDarkness"), so comparison happens on a
// compacted alphanumeric-only form using character bigrams. That is robust
// to exactly the damage these folder names have suffered, where token-based
// comparison scores them at zero.

function compact(s) {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')  // strip combining accents
    .replace(/[^a-z0-9]/g, '')
}

function bigrams(s) {
  const out = new Map()
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2)
    out.set(g, (out.get(g) ?? 0) + 1)
  }
  return out
}

// Sørensen–Dice coefficient over character bigrams. 0 → nothing in common,
// 1 → identical once compacted.
function similarity(a, b) {
  const x = compact(a)
  const y = compact(b)
  if (!x || !y) return 0
  if (x === y) return 1
  if (x.length < 2 || y.length < 2) return x === y ? 1 : 0

  const bx = bigrams(x)
  const by = bigrams(y)
  let overlap = 0
  for (const [g, n] of bx) {
    const m = by.get(g)
    if (m) overlap += Math.min(n, m)
  }
  return (2 * overlap) / (x.length - 1 + y.length - 1)
}

// True when one compacted string begins the other. A folder name and the
// official title agree at the *start* ("Oathbringer" vs "Oathbringer: Book
// Three of the Stormlight Archive"), so the boost is anchored to the front.
// An unanchored substring test would reward coincidence — "Dark Tidings"
// sits inside "FreetheDarknessKingsDarkTidingsBook1" without being its title.
const MIN_PREFIX_LEN = 6

function sharesPrefix(a, b) {
  const x = compact(a)
  const y = compact(b)
  if (x.length < MIN_PREFIX_LEN || y.length < MIN_PREFIX_LEN) return false
  return x.startsWith(y) || y.startsWith(x)
}

// Score a metadata candidate against what we know about the folder.
// Returns 0..1. Title carries most of the weight; a matching author is a
// strong corroborating signal, a mismatched one is only a mild penalty
// (folder authors are frequently wrong — that is often why we are here).
function scoreCandidate({ title, author }, candidate) {
  const full = candidate.subtitle
    ? `${candidate.title} ${candidate.subtitle}`
    : candidate.title

  let titleScore = Math.max(
    similarity(title, candidate.title),
    similarity(title, full)
  )
  if (titleScore < 1 && (sharesPrefix(title, candidate.title) || sharesPrefix(title, full))) {
    titleScore = Math.max(titleScore, 0.85)
  }

  const candAuthor = candidate.authors?.[0]
  if (!author || !candAuthor) return round(titleScore * 0.9)

  const authorScore = similarity(author, candAuthor)
  if (authorScore >= 0.7) return round(Math.min(1, titleScore * 0.8 + 0.2))
  return round(titleScore * 0.75)
}

function round(n) {
  return Math.max(0, Math.min(1, Math.round(n * 1000) / 1000))
}

// Rank candidates best-first, annotating each with its score.
function rankCandidates(query, candidates) {
  return candidates
    .map(c => ({ ...c, matchScore: scoreCandidate(query, c) }))
    .sort((a, b) => b.matchScore - a.matchScore)
}

module.exports = { similarity, sharesPrefix, scoreCandidate, rankCandidates, compact, round }
