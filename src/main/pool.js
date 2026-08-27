// Run an async function over a list, a bounded number at a time.
//
// The metadata lookups every media type makes are deliberately serial — a
// provider's rate limit is a politeness the app keeps. This is for the other
// kind of work: reading the tags out of eighteen thousand local files, where
// serial means waiting on one disk seek at a time and the only limit is how
// many the mount will answer at once.
//
// Results come back in the order they went in, whatever order they finished.

async function mapPool(items, limit, fn, { onProgress, isCancelled } = {}) {
  const list = [...items]
  const out = new Array(list.length)
  const width = Math.max(1, Math.min(Math.trunc(limit) || 1, list.length))
  let next = 0
  let done = 0

  async function worker() {
    while (next < list.length) {
      if (isCancelled?.()) return
      const i = next++
      out[i] = await fn(list[i], i)
      done++
      onProgress?.(done, list.length)
    }
  }

  await Promise.all(Array.from({ length: width }, worker))
  return out
}

module.exports = { mapPool }
