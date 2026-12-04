const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  showItem: (filePath) => ipcRenderer.invoke('shell:showItem', filePath),
  openFile: (filters) => ipcRenderer.invoke('dialog:openFile', filters),
  copyText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  startDrag: (payload) => ipcRenderer.invoke('drag:start', payload),
  setTrayState: (state) => ipcRenderer.send('tray:state', state),
  onPlayerCommand: (callback) => {
    const listener = (_event, command) => callback(command)
    ipcRenderer.on('player:command', listener)
    return () => ipcRenderer.removeListener('player:command', listener)
  },
})
