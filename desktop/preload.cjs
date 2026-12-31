// 화면에 주는 것은 이것 하나다. 브라우저로 열면 없다. 취소하면 null, 고르면 절대 경로
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('plenumDesktop', { pickFolder: () => ipcRenderer.invoke('pickFolder') });
