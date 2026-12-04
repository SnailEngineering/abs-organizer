const test = require('node:test')
const assert = require('node:assert/strict')
const { rateLimiter, retryAfterMs } = require('../src/main/http')

// Four callers arriving at once used to compute their wait from the same
// "last request" and fire together after one interval.
test('rate limiter: callers arriving together are spaced out, one interval apart', async () => {
  const start = Date.now()
  const fired = []
  // A shorter interval would make this a slow test; real time keeps it honest.
  const quick = rateLimiter(50)
  await Promise.all([0, 1, 2, 3].map(async () => { await quick(); fired.push(Date.now() - start) }))
  fired.sort((a, b) => a - b)
  for (let i = 1; i < fired.length; i++) {
    assert.ok(fired[i] - fired[i - 1] >= 45, `call ${i} came ${fired[i] - fired[i - 1]} ms after the one before`)
  }
})

test('rate limiter: the first call is not made to wait', async () => {
  const start = Date.now()
  await rateLimiter(1000)()
  assert.ok(Date.now() - start < 50)
})

test('retry-after: seconds, a date, or a short default', () => {
  assert.equal(retryAfterMs('3'), 3000)
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(), 4_000), 6000)
  assert.equal(retryAfterMs(undefined), 2000)
  assert.equal(retryAfterMs('soon'), 2000)
  assert.equal(retryAfterMs('-5'), 2000)
  assert.equal(retryAfterMs('3600'), 60000, 'never longer than a minute')
})
