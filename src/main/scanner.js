const fs = require('fs')
const path = require('path')

const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4b', '.m4a', '.mp4', '.aac', '.ogg', '.flac', '.wav', '.opus'])
const ASIN_RE = /\[([B][A-Z0-9]{9})\]/

function extractAsin(name) {
  const match = name.match(ASIN_RE)
  return match ? match[1] : null
}

async function scan(libraryPath) {
  const results = []
  walkDir(libraryPath, libraryPath, results, 0)
  return results
}

function walkDir(rootPath, dirPath, results, depth) {
  let entries
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return
  }

  const subdirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.'))
  const files = entries.filter(e => e.isFile())
  const hasAudio = files.some(f => AUDIO_EXTENSIONS.has(path.extname(f.name).toLowerCase()))

  if (depth > 0 && (hasAudio || subdirs.length === 0)) {
    const relativePath = path.relative(rootPath, dirPath)
    const segments = relativePath.split(path.sep)
    results.push({
      path: dirPath,
      relativePath,
      depth: segments.length - 1,
      segments,
      folderName: path.basename(dirPath),
      asin: extractAsin(path.basename(dirPath)),
    })
    return
  }

  if (depth < 4) {
    for (const subdir of subdirs) {
      walkDir(rootPath, path.join(dirPath, subdir.name), results, depth + 1)
    }
  }
}

module.exports = { scan, extractAsin }
