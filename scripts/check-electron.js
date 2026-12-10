// Runs before `npm start`. npm can skip a package's install script (an
// install-script approval left unanswered, `--ignore-scripts`, a CI cache),
// and Electron's is the one that downloads the binary. Skipped, `npm install`
// still reports success and the first sign of trouble is `npm start` failing
// somewhere inside concurrently, after Vite has already started.
//
// Requiring `electron` resolves the binary's path and, in Electron 44, tries
// to download it if it is missing. Whatever happens, this says plainly what
// to run, before anything else starts.
const fs = require('fs')

function fail(detail) {
  console.error([
    '',
    "Electron's binary isn't installed, so the app can't start.",
    detail ? `  (${detail})` : null,
    '',
    'Fetch it with:',
    '',
    '  node node_modules/electron/install.js',
    '',
    'This happens when npm skipped install scripts during `npm install`.',
    '',
  ].filter(line => line !== null).join('\n'))
  process.exit(1)
}

let binary
try {
  binary = require('electron')
} catch (err) {
  fail(err.message)
}
if (typeof binary !== 'string' || !fs.existsSync(binary)) fail(binary ? `nothing at ${binary}` : null)
