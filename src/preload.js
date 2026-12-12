'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('bc', {
  getState: () => ipcRenderer.invoke('state:get'),
  saveConfig: (patch) => ipcRenderer.invoke('config:save', patch),
  listProjects: () => ipcRenderer.invoke('projects:list'),
  forgetProject: (p) => ipcRenderer.invoke('projects:forget', p),
  pinProject: (p, pinned) => ipcRenderer.invoke('projects:pin', p, pinned),
  projectContext: (p) => ipcRenderer.invoke('project:context', p),
  createProject: (opts) => ipcRenderer.invoke('project:create', opts),
  launch: (opts) => ipcRenderer.invoke('launch', opts),
  assist: (input) => ipcRenderer.invoke('assist:start', input),
  cancelAssist: () => ipcRenderer.invoke('assist:cancel'),
  openAudit: (project) => ipcRenderer.invoke('audit:open', project),
  buildGraph: (p) => ipcRenderer.invoke('project:graph', p),
  setExplorerMenu: (on) => ipcRenderer.invoke('contextMenu:set', on),
  pickFolder: (opts) => ipcRenderer.invoke('dialog:pickFolder', opts),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onOpenPath: (cb) => ipcRenderer.on('open-path', (_e, p) => cb(p)),
});
