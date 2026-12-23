import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { KnotchAPI } from '@shared/types'

const listen = <T,>(channel: string) => (listener: (value: T) => void) => {
  const wrapped = (_: unknown, value: T) => listener(value)
  ipcRenderer.on(channel, wrapped)
  return () => { ipcRenderer.off(channel, wrapped) }
}
const api: KnotchAPI = {
  update: action => ipcRenderer.invoke('update', action),
  snapshot: () => ipcRenderer.invoke('snapshot'),
  onPatch: listen('patch'), onPrepare: listen<void>('prepare'), onSound: listen('sound'), onPane: listen('pane'),
  send: command => ipcRenderer.send('command', command),
  pathFor: file => webUtils.getPathForFile(file),
  drag: path => ipcRenderer.send('drag', path),
  setPrefs: patch => ipcRenderer.invoke('setPrefs', patch),
  setHook: (provider, on) => ipcRenderer.invoke('setHook', provider, on),
  hooks: () => ipcRenderer.invoke('hooks'),
  displays: () => ipcRenderer.invoke('displays'),
  sounds: () => ipcRenderer.invoke('sounds')
}
contextBridge.exposeInMainWorld('knotch', api)
