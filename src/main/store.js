const fs = require('fs')
const path = require('path')
const { app } = require('electron')
const { writeFileAtomic } = require('./atomic')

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
  writeFileAtomic(storePath(), JSON.stringify({ version: SESSION_VERSION, ...data }))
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
