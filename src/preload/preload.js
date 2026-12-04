const { contextBridge, ipcRenderer, webUtils } = require('electron')

// Everything the renderer can reach. Nothing here does any work of its own —
// each call is one IPC channel, and the main process owns the database.
//
// Since the library moved into SQL, calls that used to hand the whole library
// across take a scan id and a filter instead, and answer with a page.

const on = channel => callback => {
  const handler = (_, data) => callback(data)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('electron', {
  // Global settings: theme, concurrency. Per-library settings live on the
  // library itself.
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: patch => ipcRenderer.invoke('settings:set', patch),

  // What kinds of library exist at all, and which of them the app can actually
  // organise yet — the home screen's "coming soon" cards read `status` here.
  getMediaTypes: () => ipcRenderer.invoke('media:types'),
  // One library's type: its path roles, the words for a diff, what its id is called.
  getMediaType: libraryId => ipcRenderer.invoke('media:type', libraryId),

  listLibraries: () => ipcRenderer.invoke('libraries:list'),
  getActiveLibrary: () => ipcRenderer.invoke('libraries:active'),
  setActiveLibrary: libraryId => ipcRenderer.invoke('libraries:set-active', libraryId),
  // The home screen in one call: every library with its card's numbers.
  getLibraryCards: () => ipcRenderer.invoke('libraries:cards'),
  inspectRoot: (rootPath, mediaType) => ipcRenderer.invoke('libraries:inspect-root', rootPath, mediaType),
  addLibrary: options => ipcRenderer.invoke('libraries:add', options),
  // Forgets the library. Never touches a file on disk.
  removeLibrary: libraryId => ipcRenderer.invoke('libraries:remove', libraryId),
  ensureLibrary: options => ipcRenderer.invoke('libraries:ensure', options),
  updateLibrary: (libraryId, patch) => ipcRenderer.invoke('libraries:update', libraryId, patch),
  previewLayout: (libraryId, layout) => ipcRenderer.invoke('layout:preview', libraryId, layout),

  openFolderDialog: () => ipcRenderer.invoke('dialog:open-folder'),

  scanLibrary: libraryId => ipcRenderer.invoke('library:scan', libraryId),
  // A partial scan: the top-level folder the given path is in, and nothing else.
  scanFolder: (libraryId, folder) => ipcRenderer.invoke('library:scan-folder', libraryId, folder),
  // Where a file dragged in from Finder or Explorer lives. The renderer is
  // never told a dropped file's path on its own any more; this is the one
  // sanctioned way to ask.
  pathForFile: file => webUtils.getPathForFile(file),
  cancelScan: libraryId => ipcRenderer.invoke('library:cancel', libraryId),

  getScan: libraryId => ipcRenderer.invoke('scan:current', libraryId),
  clearScan: libraryId => ipcRenderer.invoke('scan:clear', libraryId),

  getFilters: libraryId => ipcRenderer.invoke('items:filters', libraryId),
  getCounts: scanId => ipcRenderer.invoke('items:counts', scanId),
  getPage: (scanId, options) => ipcRenderer.invoke('items:page', scanId, options),
  getActionCounts: (scanId, options) => ipcRenderer.invoke('items:action-counts', scanId, options),
  approveItem: (scanId, itemPath, approved) => ipcRenderer.invoke('items:approve', scanId, itemPath, approved),
  approveMatching: (scanId, options) => ipcRenderer.invoke('items:approve-matching', scanId, options),
  getApproved: scanId => ipcRenderer.invoke('items:approved', scanId),
  getDuplicates: scanId => ipcRenderer.invoke('items:duplicates', scanId),

  executeProposals: (scanId, approved) => ipcRenderer.invoke('proposals:execute', { scanId, approved }),
  previewProposal: (scanId, itemPath, overrides) =>
    ipcRenderer.invoke('proposals:preview', { scanId, itemPath, overrides }),
  rebuildProposal: (scanId, itemPath, overrides) =>
    ipcRenderer.invoke('proposals:rebuild', { scanId, itemPath, overrides }),

  exportPlan: (scanId, options) => ipcRenderer.invoke('plan:export', { scanId, ...options }),

  getCacheStats: libraryId => ipcRenderer.invoke('cache:stats', libraryId),
  clearCache: libraryId => ipcRenderer.invoke('cache:clear', libraryId),

  listHistory: libraryId => ipcRenderer.invoke('history:list', libraryId),
  planUndo: (libraryId, batchId) => ipcRenderer.invoke('history:plan-undo', libraryId, batchId),
  undoBatch: (libraryId, batchId) => ipcRenderer.invoke('history:undo', libraryId, batchId),

  // The provider behind these is whichever one the library's media type uses.
  // `narrow` is whatever the type says a search is narrowed by beside the
  // title — an author for a book, a year for a film.
  searchMetadata: (libraryId, title, narrow) =>
    ipcRenderer.invoke('metadata:search', { libraryId, title, narrow }),
  fetchMetadataById: (libraryId, id) => ipcRenderer.invoke('metadata:fetch-by-id', { libraryId, id }),

  onScanProgress: on('scan:progress'),
  onMetadataItem: on('metadata:item'),
  onMetadataDone: on('metadata:done'),
  onExecuteProgress: on('execute:progress'),
  onUndoProgress: on('undo:progress'),
})
