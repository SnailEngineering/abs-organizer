const { contextBridge, ipcRenderer } = require('electron')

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

  listLibraries: () => ipcRenderer.invoke('libraries:list'),
  getActiveLibrary: () => ipcRenderer.invoke('libraries:active'),
  ensureLibrary: options => ipcRenderer.invoke('libraries:ensure', options),
  updateLibrary: (libraryId, patch) => ipcRenderer.invoke('libraries:update', libraryId, patch),

  openFolderDialog: () => ipcRenderer.invoke('dialog:open-folder'),

  scanLibrary: libraryId => ipcRenderer.invoke('library:scan', libraryId),
  cancelScan: libraryId => ipcRenderer.invoke('library:cancel', libraryId),

  getScan: libraryId => ipcRenderer.invoke('scan:current', libraryId),
  clearScan: libraryId => ipcRenderer.invoke('scan:clear', libraryId),

  getFilters: () => ipcRenderer.invoke('items:filters'),
  getCounts: scanId => ipcRenderer.invoke('items:counts', scanId),
  getPage: (scanId, options) => ipcRenderer.invoke('items:page', scanId, options),
  getActionCounts: (scanId, options) => ipcRenderer.invoke('items:action-counts', scanId, options),
  approveItem: (scanId, bookPath, approved) => ipcRenderer.invoke('items:approve', scanId, bookPath, approved),
  approveMatching: (scanId, options) => ipcRenderer.invoke('items:approve-matching', scanId, options),
  getApproved: scanId => ipcRenderer.invoke('items:approved', scanId),
  getDuplicates: scanId => ipcRenderer.invoke('items:duplicates', scanId),

  executeProposals: (scanId, approved) => ipcRenderer.invoke('proposals:execute', { scanId, approved }),
  previewProposal: (scanId, bookPath, overrides) =>
    ipcRenderer.invoke('proposals:preview', { scanId, bookPath, overrides }),
  rebuildProposal: (scanId, bookPath, overrides) =>
    ipcRenderer.invoke('proposals:rebuild', { scanId, bookPath, overrides }),

  exportPlan: (scanId, options) => ipcRenderer.invoke('plan:export', { scanId, ...options }),

  getCacheStats: () => ipcRenderer.invoke('cache:stats'),
  clearCache: () => ipcRenderer.invoke('cache:clear'),

  listHistory: libraryId => ipcRenderer.invoke('history:list', libraryId),
  planUndo: (libraryId, batchId) => ipcRenderer.invoke('history:plan-undo', libraryId, batchId),
  undoBatch: (libraryId, batchId) => ipcRenderer.invoke('history:undo', libraryId, batchId),

  searchAudnexus: (libraryId, title, author) =>
    ipcRenderer.invoke('audnexus:search', { libraryId, title, author }),
  fetchByAsin: (libraryId, asin) => ipcRenderer.invoke('audnexus:fetch-by-asin', { libraryId, asin }),

  onScanProgress: on('scan:progress'),
  onMetadataBook: on('metadata:book'),
  onMetadataDone: on('metadata:done'),
  onExecuteProgress: on('execute:progress'),
})
