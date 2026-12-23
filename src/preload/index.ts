import { contextBridge, ipcRenderer } from 'electron'
import type { KnotchAPI } from '@shared/types'

// The main process sends one hint when the pointer approaches from below.
// No timer or animation is left running after that frame.
ipcRenderer.on('prepare', () => requestAnimationFrame(() => {}))

const listen = <T,>(channel: string) => (listener: (value: T) => void) => {
  const wrapped = (_: unknown, value: T) => listener(value)
  ipcRenderer.on(channel, wrapped)
  return () => { ipcRenderer.off(channel, wrapped) }
}
const api: KnotchAPI = {
  snapshot: () => ipcRenderer.invoke('snapshot'),
  onPatch: listen('patch'), onSound: listen('sound'), onPane: listen('pane'),
  send: command => ipcRenderer.send('command', command),
  setPrefs: patch => ipcRenderer.invoke('setPrefs', patch),
  setHook: (provider, on) => ipcRenderer.invoke('setHook', provider, on),
  hooks: () => ipcRenderer.invoke('hooks'),
  displays: () => ipcRenderer.invoke('displays'),
  sounds: () => ipcRenderer.invoke('sounds')
}
contextBridge.exposeInMainWorld('knotch', api)
