const { getJson, rateLimiter } = require('../../http')
const { cleanAuthorNames } = require('./names')

// Audnexus is an ASIN-keyed enrichment API with no search route
// (GET /books?title=… returns 404 "Route not found"). Title search therefore
// goes to Audible's public catalog endpoint — the same source AudioBookshelf
// searches — which returns everything a proposal needs: ASIN, title,
// subtitle, authors, series name and sequence, and cover art.
//
// Audible's search is also fuzzy enough to recover run-together folder names
// ("theemporersblades" → The Emperor's Blades), which is why the messy-export
// patterns are worth sending to it verbatim as well as cleaned.

const DOMAINS = {
  us: 'api.audible.com',
  ca: 'api.audible.ca',
  uk: 'api.audible.co.uk',
  au: 'api.audible.com.au',
  fr: 'api.audible.fr',
  de: 'api.audible.de',
  jp: 'api.audible.co.jp',
  it: 'api.audible.it',
  in: 'api.audible.in',
  es: 'api.audible.es',
  br: 'api.audible.com.br',
}

const RESPONSE_GROUPS = 'contributors,series,product_desc,media'
const IMAGE_SIZE = '500'
const DEFAULT_LIMIT = 10

const throttle = rateLimiter(1000)

function domainFor(region) {
  return DOMAINS[region] ?? DOMAINS.us
}

function isSupportedRegion(region) {
  return Object.prototype.hasOwnProperty.call(DOMAINS, region)
}

// Map an Audible catalog product onto the same normalized shape the rest of
// the app uses for Audnexus records, so proposals are built identically
// regardless of which source resolved the book.
function normalizeProduct(p) {
  const series = Array.isArray(p.series) && p.series.length > 0 ? p.series[0] : null
  const sequence = series?.sequence
  return {
    asin: p.asin ?? null,
    title: p.title ?? 'Unknown Title',
    subtitle: p.subtitle ?? null,
    authors: cleanAuthorNames((p.authors ?? []).map(a => a.name)),
    narrators: (p.narrators ?? []).map(n => n.name).filter(Boolean),
    seriesName: series?.title ?? null,
    seriesPosition: sequence ? String(sequence) : null,
    coverUrl: p.product_images?.[IMAGE_SIZE] ?? null,
    source: 'audible',
  }
}

// Returns { results, error }. `results` is always an array; a search that
// legitimately matched nothing yields an empty array with a null error.
async function searchBooks(keywords, { author = null, region = 'us', limit = DEFAULT_LIMIT } = {}) {
  const query = String(keywords ?? '').trim()
  if (!query) return { results: [], error: null }

  const params = new URLSearchParams({
    keywords: author ? `${query} ${author}` : query,
    num_results: String(Math.min(Math.max(limit, 1), 50)),
    products_sort_by: 'Relevance',
    response_groups: RESPONSE_GROUPS,
    image_sizes: IMAGE_SIZE,
  })

  await throttle()
  const res = await getJson(`https://${domainFor(region)}/1.0/catalog/products?${params}`, { throttle })

  if (res.error) return { results: [], error: res.error }
  if (res.notFound) return { results: [], error: null }

  const products = Array.isArray(res.data?.products) ? res.data.products : []
  return { results: products.map(normalizeProduct), error: null }
}

module.exports = { searchBooks, normalizeProduct, isSupportedRegion, DOMAINS }
