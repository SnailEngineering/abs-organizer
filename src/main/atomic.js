const fs = require('fs')
const path = require('path')

// Write a file so that a crash cannot leave it half-written.
//
// fs.writeFileSync truncates the target and then writes into it, so losing
// power or being force-quit partway through leaves a truncated file where the
// complete one used to be. For the metadata cache that costs a long re-fetch;
// for the session it costs the scan. Writing to a temporary file in the same
// directory and renaming over the target makes the replacement atomic —
// readers see either the old file or the new one, never a partial one.
//
// The temporary file is fsynced before the rename, so the data is on disk
// rather than only in the page cache when the directory entry starts pointing
// at it.
function writeFileAtomic(filePath, contents) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })

  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`)
  let fd
  try {
    fd = fs.openSync(tmp, 'w')
    fs.writeFileSync(fd, contents)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(tmp, filePath)
  } catch (err) {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch { /* already closed */ } }
    try { fs.unlinkSync(tmp) } catch { /* nothing to clean up */ }
    throw err
  }
}

module.exports = { writeFileAtomic }
