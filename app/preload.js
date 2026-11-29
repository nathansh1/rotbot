'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rotbot', {
  hide: () => ipcRenderer.send('rotbot:hide'),
});
