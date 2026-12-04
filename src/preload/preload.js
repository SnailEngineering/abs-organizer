const { contextBridge, ipcRenderer, webUtils } = require('electron')

// Everything the renderer can reach. Nothing here does any work of its own —
// each call is one IPC channel, and the main process owns the database.
//
// Since the library moved into SQL, calls that used to hand the whole library
// across take a scan id and a filter instead, and answer with a page.

// Electron hands a rejected invoke back as "Error invoking remote method
// 'library:scan': Error: <the message>". The renderer shows messages to
// people, so it gets the message the main process actually wrote.
const IPC_PREFIX = /^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/
const invoke = (channel, ...args) =>
  ipcRenderer.invoke(channel, ...args).catch(err => {
    throw new Error(String(err?.message ?? err).replace(IPC_PREFIX, ''))
  })

const on = channel => callback => {
  const handler = (_, data) => callback(data)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('electron', {
  // Global settings: theme, concurrency. Per-library settings live on the
  // library itself.
  getSettings: () => invoke('settings:get'),
  saveSettings: patch => invoke('settings:set', patch),

  // What kinds of library exist at all, and which of them the app can actually
  // organise yet — the home screen's "coming soon" cards read `status` here.
  getMediaTypes: () => invoke('media:types'),
  // One library's type: its path roles, the words for a diff, what its id is called.
  getMediaType: libraryId => invoke('media:type', libraryId),

  listLibraries: () => invoke('libraries:list'),
  getActiveLibrary: () => invoke('libraries:active'),
  setActiveLibrary: libraryId => invoke('libraries:set-active', libraryId),
  // The home screen in one call: every library with its card's numbers.
  getLibraryCards: () => invoke('libraries:cards'),
  inspectRoot: (rootPath, mediaType) => invoke('libraries:inspect-root', rootPath, mediaType),
  addLibrary: options => invoke('libraries:add', options),
  // Forgets the library. Never touches a file on disk.
  removeLibrary: libraryId => invoke('libraries:remove', libraryId),
  ensureLibrary: options => invoke('libraries:ensure', options),
  updateLibrary: (libraryId, patch) => invoke('libraries:update', libraryId, patch),
  previewLayout: (libraryId, layout) => invoke('layout:preview', libraryId, layout),

  openFolderDialog: () => invoke('dialog:open-folder'),

  scanLibrary: libraryId => invoke('library:scan', libraryId),
  // A partial scan: the top-level folder the given path is in, and nothing else.
  scanFolder: (libraryId, folder) => invoke('library:scan-folder', libraryId, folder),
  // Where a file dragged in from Finder or Explorer lives. The renderer is
  // never told a dropped file's path on its own any more; this is the one
  // sanctioned way to ask.
  pathForFile: file => webUtils.getPathForFile(file),
  cancelScan: libraryId => invoke('library:cancel', libraryId),

  getScan: libraryId => invoke('scan:current', libraryId),
  clearScan: libraryId => invoke('scan:clear', libraryId),

  getFilters: libraryId => invoke('items:filters', libraryId),
  getCounts: scanId => invoke('items:counts', scanId),
  getPage: (scanId, options) => invoke('items:page', scanId, options),
  getActionCounts: (scanId, options) => invoke('items:action-counts', scanId, options),
  approveItem: (scanId, itemPath, approved) => invoke('items:approve', scanId, itemPath, approved),
  approveMatching: (scanId, options) => invoke('items:approve-matching', scanId, options),
  getApproved: scanId => invoke('items:approved', scanId),
  getDuplicates: scanId => invoke('items:duplicates', scanId),

  executeProposals: (scanId, approved) => invoke('proposals:execute', { scanId, approved }),
  previewProposal: (scanId, itemPath, overrides) =>
    invoke('proposals:preview', { scanId, itemPath, overrides }),
  rebuildProposal: (scanId, itemPath, overrides) =>
    invoke('proposals:rebuild', { scanId, itemPath, overrides }),

  exportPlan: (scanId, options) => invoke('plan:export', { scanId, ...options }),

  getCacheStats: libraryId => invoke('cache:stats', libraryId),
  clearCache: libraryId => invoke('cache:clear', libraryId),

  listHistory: libraryId => invoke('history:list', libraryId),
  planUndo: (libraryId, batchId) => invoke('history:plan-undo', libraryId, batchId),
  undoBatch: (libraryId, batchId) => invoke('history:undo', libraryId, batchId),

  // The provider behind these is whichever one the library's media type uses.
  // `narrow` is whatever the type says a search is narrowed by beside the
  // title — an author for a book, a year for a film.
  searchMetadata: (libraryId, title, narrow) =>
    invoke('metadata:search', { libraryId, title, narrow }),
  fetchMetadataById: (libraryId, id) => invoke('metadata:fetch-by-id', { libraryId, id }),

  onScanProgress: on('scan:progress'),
  onMetadataItem: on('metadata:item'),
  onMetadataDone: on('metadata:done'),
  onExecuteProgress: on('execute:progress'),
  onUndoProgress: on('undo:progress'),
})
