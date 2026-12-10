const test = require('node:test')
const assert = require('node:assert/strict')

const { menuTemplate, REPO } = require('../src/main/menu')

const roles = template => JSON.stringify(template, (k, v) => (k === 'click' ? undefined : v))

test('menu: a release build has no reload and no developer tools', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const json = roles(menuTemplate({ platform, isDev: false }))
    assert.ok(!json.includes('toggleDevTools'), platform)
    assert.ok(!/"reload"|forceReload/.test(json), platform)
  }
})

test('menu: npm start keeps them', () => {
  const json = roles(menuTemplate({ platform: 'darwin', isDev: true }))
  assert.ok(json.includes('toggleDevTools'))
  assert.ok(json.includes('"reload"'))
})

test('menu: every platform has an Edit menu, or copy and paste do nothing in a field on a Mac', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const edit = menuTemplate({ platform }).find(m => m.label === 'Edit')
    for (const role of ['copy', 'paste', 'cut', 'selectAll', 'undo']) {
      assert.ok(edit.submenu.some(i => i.role === role), `${platform}: ${role}`)
    }
  }
})

test('menu: the Mac gets an app menu, the rest a File menu with Quit', () => {
  assert.equal(menuTemplate({ platform: 'darwin', appName: 'Snail Wrangler' })[0].label, 'Snail Wrangler')
  const file = menuTemplate({ platform: 'win32' })[0]
  assert.equal(file.label, 'File')
  assert.ok(file.submenu.some(i => i.role === 'quit'))
})

test('menu: help links open in the browser', () => {
  const opened = []
  const help = menuTemplate({ openExternal: url => opened.push(url) }).find(m => m.role === 'help')
  for (const item of help.submenu) item.click()
  assert.deepEqual(opened, [REPO, `${REPO}/issues/new`])
})
