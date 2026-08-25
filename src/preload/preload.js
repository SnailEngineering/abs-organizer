const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electron', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: settings => ipcRenderer.invoke('settings:set', settings),

  openFolderDialog: () => ipcRenderer.invoke('dialog:open-folder'),

  scanLibrary: libraryPath => ipcRenderer.invoke('library:scan', libraryPath),
  cancelScan: () => ipcRenderer.invoke('library:cancel'),

  executeProposals: approved => ipcRenderer.invoke('proposals:execute', approved),

  onScanProgress: callback => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('scan:progress', handler)
    return () => ipcRenderer.removeListener('scan:progress', handler)
  },
  onMetadataBook: callback => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('metadata:book', handler)
    return () => ipcRenderer.removeListener('metadata:book', handler)
  },
  onMetadataDone: callback => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('metadata:done', handler)
    return () => ipcRenderer.removeListener('metadata:done', handler)
  },
  onExecuteProgress: callback => {
    const handler = (_, data) => callback(data)
    ipcRenderer.on('execute:progress', handler)
    return () => ipcRenderer.removeListener('execute:progress', handler)
  },

  exportPlan: books => ipcRenderer.invoke('plan:export', books),
  getCacheStats: () => ipcRenderer.invoke('cache:stats'),
  clearCache: () => ipcRenderer.invoke('cache:clear'),

  getSession: () => ipcRenderer.invoke('session:get'),
  clearSession: () => ipcRenderer.invoke('session:clear'),
  saveApproved: paths => ipcRenderer.invoke('session:save-approved', paths),

  listHistory: () => ipcRenderer.invoke('history:list'),
  planUndo: batchId => ipcRenderer.invoke('history:plan-undo', batchId),
  undoBatch: batchId => ipcRenderer.invoke('history:undo', batchId),

  searchAudnexus: (title, author) => ipcRenderer.invoke('audnexus:search', { title, author }),
  fetchByAsin: asin => ipcRenderer.invoke('audnexus:fetch-by-asin', asin),
  previewProposal: (bookPath, overrides) => ipcRenderer.invoke('proposals:preview', { bookPath, overrides }),
  rebuildProposal: (bookPath, overrides) => ipcRenderer.invoke('proposals:rebuild', { bookPath, overrides }),
})
