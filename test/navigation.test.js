const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { allowedNavigation } = require('../src/main/navigation')

const indexPath = path.resolve('/Applications/Snail Wrangler.app/Contents/Resources/app.asar/dist/index.html')
const packaged = allowedNavigation({ isDev: false, devOrigin: 'http://localhost:5173', indexPath })
const dev = allowedNavigation({ isDev: true, devOrigin: 'http://localhost:5173', indexPath })

test('navigation: the packaged app may load its own page, and nothing else', () => {
  assert.equal(packaged(pathToFileURL(indexPath).href), true)
  assert.equal(packaged(pathToFileURL(indexPath).href + '#/settings'), true)
})

test('navigation: a file dropped on the window is not the app', () => {
  assert.equal(packaged(pathToFileURL('/Users/someone/Downloads/evil.html').href), false)
  assert.equal(packaged(pathToFileURL('/Volumes/Media/Books').href), false)
  assert.equal(packaged(pathToFileURL(path.join(path.dirname(indexPath), 'other.html')).href), false)
})

test('navigation: the web is never the app', () => {
  assert.equal(packaged('https://example.com/'), false)
  assert.equal(packaged('not a url'), false)
})

test('navigation: in development, only the dev server', () => {
  assert.equal(dev('http://localhost:5173/'), true)
  assert.equal(dev('http://localhost:51730/'), false, 'a prefix match would have let this through')
  assert.equal(dev(pathToFileURL(indexPath).href), false)
})
