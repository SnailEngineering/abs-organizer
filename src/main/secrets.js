// A library's credentials (a TMDB key) at rest.
//
// Sealed with the OS keychain through Electron's `safeStorage` where there is
// one. Where there is not — Linux with no secret service running, or the test
// suite, which has no Electron at all — a value is stored as it was given
// rather than refused: a key the app cannot save is a library that cannot
// scan, and the database is already in the user's own profile.
//
// A sealed value that will not open (the database was copied to another
// machine, or the keychain was reset) reads as no value. The card then says
// "Not configured" and asks for the key again, which is the honest answer.

const PREFIX = 'sealed:v1:'

let backend = null

// Electron's `safeStorage`, handed over once the app is ready. Anything with
// the same three methods will do, which is how the tests exercise this.
function useBackend(next) {
  backend = next ?? null
}

const canSeal = () => {
  try { return !!backend?.isEncryptionAvailable() } catch { return false }
}

const isSealed = value => typeof value === 'string' && value.startsWith(PREFIX)

function seal(value) {
  if (typeof value !== 'string' || value === '' || isSealed(value) || !canSeal()) return value
  return PREFIX + backend.encryptString(value).toString('base64')
}

function unseal(value) {
  if (!isSealed(value)) return value
  try {
    return backend.decryptString(Buffer.from(value.slice(PREFIX.length), 'base64'))
  } catch {
    return ''
  }
}

module.exports = { useBackend, seal, unseal, isSealed }
