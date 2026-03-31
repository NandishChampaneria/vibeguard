import * as electronRenderer from 'electron/renderer';
import type { StatePayload } from './types.js';

type StateListener = (payload: StatePayload) => void;
const { contextBridge, ipcRenderer } = electronRenderer;

contextBridge.exposeInMainWorld('vibeGuard', {
  onStateChange: (listener: StateListener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: StatePayload) => listener(payload);
    ipcRenderer.on('state:change', wrapped);
    return () => ipcRenderer.removeListener('state:change', wrapped);
  },
  getInitialState: () => ipcRenderer.invoke('state:get-initial'),
  showContextMenu: () => ipcRenderer.invoke('overlay:show-context-menu'),
  continueWelcome: () => ipcRenderer.invoke('welcome:continue')
});
