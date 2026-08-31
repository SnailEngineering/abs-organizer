const test = require('node:test')
const assert = require('node:assert/strict')
const { mapPool } = require('../src/main/pool')

const tick = ms => new Promise(r => setTimeout(r, ms))

test('pool: results come back in the order they went in', async () => {
  // Whatever order they finished in. A library's items are written in scan
  // order, and shuffling them would shuffle the review screen.
  const out = await mapPool([30, 5, 20, 1], 4, async ms => { await tick(ms); return ms })
  assert.deepEqual(out, [30, 5, 20, 1])
})

test('pool: no more than the limit are ever in flight', async () => {
  let live = 0
  let peak = 0
  await mapPool(Array.from({ length: 40 }, (_, i) => i), 5, async () => {
    peak = Math.max(peak, ++live)
    await tick(1)
    live--
  })
  assert.equal(peak, 5)
})

test('pool: a list shorter than the limit does not spin up idle workers', async () => {
  let peak = 0
  let live = 0
  await mapPool([1, 2], 16, async () => {
    peak = Math.max(peak, ++live)
    await tick(1)
    live--
  })
  assert.ok(peak <= 2)
})

test('pool: cancelling stops handing out work', async () => {
  let started = 0
  let cancelled = false
  const out = await mapPool(Array.from({ length: 100 }, (_, i) => i), 2, async i => {
    started++
    if (started >= 4) cancelled = true
    await tick(1)
    return i
  }, { isCancelled: () => cancelled })

  assert.ok(started < 100, 'the rest were never started')
  // Not a hole-filled array of length 100: a caller iterating the result with
  // a plain `for...of` or `.map()` should never have to know cancellation
  // happened at all, so the unstarted tail is dropped rather than left empty.
  assert.ok(out.length < 100, 'the unstarted tail is dropped, not left as holes')
  assert.ok(out.every(v => v !== undefined), 'nothing in the result is a hole')
})

test('pool: progress is reported as each one lands', async () => {
  const seen = []
  await mapPool([1, 2, 3], 2, async () => {}, { onProgress: (done, total) => seen.push([done, total]) })
  assert.deepEqual(seen.map(s => s[0]), [1, 2, 3])
  assert.ok(seen.every(s => s[1] === 3))
})

test('pool: an empty list is not an error', async () => {
  assert.deepEqual(await mapPool([], 8, async () => 1), [])
})
