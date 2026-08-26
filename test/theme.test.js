const test = require('node:test')
const assert = require('node:assert')
const { THEMES, BACKGROUND, resolveTheme, backgroundFor } = require('../src/shared/theme.mjs')

test('theme: an explicit choice is taken as given, whatever the OS says', () => {
  assert.equal(resolveTheme('light', true), 'light')
  assert.equal(resolveTheme('dark', false), 'dark')
})

test('theme: system defers to the OS', () => {
  assert.equal(resolveTheme('system', true), 'dark')
  assert.equal(resolveTheme('system', false), 'light')
})

test('theme: an unknown setting falls back to the OS rather than to nothing', () => {
  assert.equal(resolveTheme(undefined, true), 'dark')
  assert.equal(resolveTheme('sepia', false), 'light')
})

test('theme: every theme has a window background to paint before the first frame', () => {
  for (const setting of THEMES) {
    assert.match(backgroundFor(setting, true), /^#[0-9a-f]{6}$/)
    assert.match(backgroundFor(setting, false), /^#[0-9a-f]{6}$/)
  }
  assert.notEqual(BACKGROUND.dark, BACKGROUND.light)
})
