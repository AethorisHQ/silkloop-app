// Pont minimal et sûr entre le site Silkloop et l'application de bureau : notifications, pastille, navigation ; aucune donnée lue.
// La coquille vérifie de son côté que l'appel vient bien du site Silkloop.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('silkloopDesktop', {
  // id (facultatif) : une même notification n'est jamais affichée deux fois.
  notify: (title, body, path, id) => ipcRenderer.send('silkloop:notify', { title: String(title), body: String(body), path: String(path), id: id == null ? '' : String(id) }),
  setUnread: (count) => ipcRenderer.send('silkloop:unread', Number(count) || 0),
  // Barre de titre : Précédent / Suivant et leur état (possible ou non), mis à jour à chaque navigation.
  back: () => ipcRenderer.send('silkloop:go', 'back'),
  forward: () => ipcRenderer.send('silkloop:go', 'forward'),
  navigation: () => ipcRenderer.invoke('silkloop:navigation'),
  onNavigation: (callback) => {
    const listener = (_event, state) => callback({ back: Boolean(state?.back), forward: Boolean(state?.forward) })
    ipcRenderer.on('silkloop:navigation', listener)
    return () => { ipcRenderer.removeListener('silkloop:navigation', listener) }
  },
})

// Mac : double-clic sur une zone vide de la barre de titre Silkloop = zoom (ou Dock, selon le réglage système).
// Les boutons, liens et menus de la barre ne sont pas concernés.
if (process.platform === 'darwin') {
  window.addEventListener('dblclick', (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (!target || !target.closest('.app-titlebar, .app-titlebar-info')) return
    if (target.closest('a, button, summary, details, input, select, textarea, form, [role="menu"]')) return
    ipcRenderer.send('silkloop:titlebar-double-click')
  })
}

// Écran local « Mettez Silkloop à jour pour continuer » (update.html) : lancer la mise à jour et suivre sa progression.
if (location.protocol === 'file:' && location.pathname.endsWith('/update.html')) {
  contextBridge.exposeInMainWorld('silkloopUpdate', {
    start: () => ipcRenderer.send('silkloop:update-start'),
    // Mac : 'quit' (quitter pour remplacer l'application) ou 'browser' (télécharger avec le navigateur).
    action: (name) => ipcRenderer.send('silkloop:update-action', String(name)),
    // Téléchargement impossible : ouvrir l'installateur complet dans le navigateur.
    manual: () => ipcRenderer.send('silkloop:update-manual'),
    onState: (callback) => { ipcRenderer.on('silkloop:update-state', (_event, state) => callback({ ...state })) },
  })
}
