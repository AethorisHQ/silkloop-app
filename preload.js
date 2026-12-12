// Pont minimal et sûr entre le site Silkloop et l'application de bureau : deux fonctions, aucune donnée lue.
// La coquille vérifie de son côté que l'appel vient bien du site Silkloop.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('silkloopDesktop', {
  notify: (title, body, path) => ipcRenderer.send('silkloop:notify', { title: String(title), body: String(body), path: String(path) }),
  setUnread: (count) => ipcRenderer.send('silkloop:unread', Number(count) || 0),
})
