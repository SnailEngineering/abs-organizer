const fs = require('fs')
const path = require('path')
const { app } = require('electron')

const SESSION_VERSION = 2

function storePath() {
  return path.join(app.getPath('userData'), 'session.json')
}

function readSession() {
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(), 'utf8'))
    if (raw?.version !== SESSION_VERSION) return null
    return raw
  } catch {
    return null
  }
}

function writeSession(data) {
  const p = storePath()
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, JSON.stringify({ version: SESSION_VERSION, ...data }, null, 2))
}

function updateApproved(approvedPaths) {
  const session = readSession()
  if (!session) return
  writeSession({ ...session, approvedPaths })
}

function clearSession() {
  try { fs.unlinkSync(storePath()) } catch {}
}

module.exports = { readSession, writeSession, updateApproved, clearSession }
