const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { scan } = require('../src/main/scanner')
const detect = require('../src/main/media/tv/detect')

function fixture(tree) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-tv-'))
  for (const rel of tree) {
    const full = path.join(root, rel)
    if (path.extname(rel)) {
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, 'video')
    } else {
      fs.mkdirSync(full, { recursive: true })
    }
  }
  return root
}

const walk = root => scan(root, { detectItem: detect.detectItem, filesIn: detect.filesIn })
const found = result => result.items.map(i => i.relativePath).sort()
const rel = (...p) => p.join(path.sep)

test('tv: every video file under a show is an episode', async () => {
  const root = fixture([
    'The Bear/Season 01/The.Bear.S01E01.mkv',
    'The Bear/Season 01/The.Bear.S01E02.mkv',
    'Severance/Season 01/Severance.S01E01.mkv',
  ])
  const result = await walk(root)
  assert.deepEqual(found(result), [
    rel('Severance', 'Season 01', 'Severance.S01E01.mkv'),
    rel('The Bear', 'Season 01', 'The.Bear.S01E01.mkv'),
    rel('The Bear', 'Season 01', 'The.Bear.S01E02.mkv'),
  ])
  assert.ok(result.items.every(i => i.kind === 'file'), 'an episode is a file, not a folder')
})

test('tv: no folder is ever an episode', async () => {
  // A show folder and a season folder both hold video; neither is an item.
  const root = fixture(['The Bear/Season 01/ep.mkv'])
  assert.equal((await walk(root)).items.length, 1)
})

test('tv: a show with no season folders still has episodes', async () => {
  const root = fixture(['The Bear/The.Bear.S01E01.mkv', 'The Bear/The.Bear.S01E02.mkv'])
  assert.equal((await walk(root)).items.length, 2)
})

test('tv: the season comes from the folder when the name has none', async () => {
  const root = fixture(['The Bear/Season 02/03.mkv'])
  const [episode] = (await walk(root)).items
  assert.equal(episode.season, 2)
  assert.deepEqual(episode.episodes, [])
})

test('tv: a name that states its season beats the folder it sits in', async () => {
  // Both agree here; where they disagree the name is the more specific claim.
  const root = fixture(['The Bear/Season 02/The.Bear.S03E01.mkv'])
  const [episode] = (await walk(root)).items
  assert.equal(episode.season, 3)
})

test('tv: a specials folder is season zero, not an extras folder to skip', async () => {
  const root = fixture(['The Bear/Specials/The.Bear.S00E01.mkv'])
  const result = await walk(root)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].season, 0)
})

test('tv: extras are skipped rather than becoming episodes', async () => {
  const root = fixture([
    'The Bear/Season 01/ep.mkv',
    'The Bear/Featurettes/making-of.mkv',
    'The Bear/Behind The Scenes/bts.mkv',
  ])
  const result = await walk(root)
  assert.equal(result.items.length, 1)
  assert.ok(result.skipped.some(s => s.reason === 'extras folder'))
})

test('tv: a sample beside an episode is not an episode', async () => {
  const root = fixture(['The Bear/Season 01/The.Bear.S01E01.mkv', 'The Bear/Season 01/sample.mkv'])
  assert.equal((await walk(root)).items.length, 1)
})

test('tv: a file at the library root has no show, and is reported not guessed', async () => {
  // Guessing a show from a filename alone is how episodes end up under the
  // wrong series.
  const root = fixture(['The.Bear.S01E01.mkv', 'The Bear/Season 01/ep.mkv'])
  const result = await walk(root)
  assert.deepEqual(found(result), [rel('The Bear', 'Season 01', 'ep.mkv')])
  assert.ok(result.skipped.some(s => /not inside a show folder/.test(s.reason)))
})

test('tv: an episode carries the files named after it', async () => {
  const root = fixture([
    'The Bear/Season 01/The.Bear.S01E01.mkv',
    'The Bear/Season 01/The.Bear.S01E01.en.srt',
    'The Bear/Season 01/The.Bear.S01E02.mkv',
  ])
  const first = (await walk(root)).items.find(i => i.folderName.includes('S01E01'))
  assert.deepEqual(first.sidecars, ['The.Bear.S01E01.en.srt'])
})

test('tv: a folder with nothing in it is reported, not walked forever', async () => {
  const root = fixture(['The Bear/Season 01/', 'The Bear/Artwork/poster.jpg'])
  const result = await walk(root)
  assert.deepEqual(found(result), [])
  assert.ok(result.skipped.length > 0)
})
