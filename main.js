// Silkloop pour ordinateur : fenêtre native qui ouvre l'application en ligne.
// Aucune donnée n'est stockée par cette coquille, hormis la session de connexion (cookies) et la taille de la fenêtre.
const { app, BrowserWindow, Menu, Tray, Notification, shell, nativeImage, session, net, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

// Mises à jour de la coquille (Windows) : vérifiées au lancement puis toutes les 4 h, téléchargées en arrière-plan
// et installées à la fermeture. Le contenu (le logiciel lui-même) vient du site : il est toujours à jour.
function startUpdates () {
  if (!app.isPackaged || process.platform !== 'win32') return
  try {
    const { autoUpdater } = require('electron-updater')
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.on('error', () => {})
    const check = () => autoUpdater.checkForUpdatesAndNotify().catch(() => {})
    check()
    setInterval(check, 4 * 60 * 60 * 1000).unref()
  } catch { /* module absent : pas de mise à jour automatique */ }
}

const ORIGIN = process.env.SILKLOOP_DESKTOP_ORIGIN || 'https://silkloop.vercel.app'
// Ouverture directe : déjà connecté et une seule entreprise → tableau de bord.
const HOME = ORIGIN + '/compte?apres=connexion'
// Domaines autorisés dans la fenêtre : Silkloop, l'authentification Supabase et la connexion Google / paiement Stripe.
const INSIDE = [new URL(ORIGIN).host, 'zpnxkccedolctvhefqzp.supabase.co', 'accounts.google.com', 'checkout.stripe.com', 'billing.stripe.com']
const ICON = path.join(__dirname, 'build', 'icon.png')
const STATE = () => path.join(app.getPath('userData'), 'fenetre.json')

let win = null
let tray = null
let quitting = false

// Filet de sécurité des mises à jour du logiciel : la coquille compare la version en ligne (/version.json) à celle
// chargée dans la fenêtre. Fenêtre cachée (zone de notification) ou réduite : rechargement direct, personne n'est en
// train de saisir. Fenêtre visible : la page s'en charge elle-même (message « Silkloop vient d'être mis à jour »).
let loadedBuild = ''
let staleSince = 0
async function onlineBuild() {
  try {
    const response = await net.fetch(ORIGIN + '/version.json?t=' + Date.now(), { cache: 'no-store' })
    return response.ok ? String((await response.json()).build || '') : ''
  } catch { return '' }
}
async function checkBuild() {
  if (!win || win.isDestroyed() || !win.webContents.getURL().startsWith(ORIGIN)) return
  const latest = await onlineBuild()
  if (!latest || !loadedBuild || latest === loadedBuild) { staleSince = 0; return }
  if (!win.isVisible() || win.isMinimized()) { win.webContents.reload(); return }
  // Fenêtre visible : la page se met normalement à jour seule en moins de 20 s. Si elle ne l'a pas fait après
  // 2 minutes (page trop ancienne), la coquille recharge, mais jamais pendant une saisie.
  if (!staleSince) { staleSince = Date.now(); return }
  if (Date.now() - staleSince < 2 * 60 * 1000) return
  const typing = await win.webContents.executeJavaScript(`(() => { const e = document.activeElement; if (!e) return false;
    if (e.isContentEditable || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT') return true;
    return e.tagName === 'INPUT' && !['button','submit','reset','checkbox','radio','file','range','color'].includes(e.type) })()`).catch(() => true)
  if (!typing) win.webContents.reload()
}

const inside = (url) => {
  try { const u = new URL(url); return u.protocol === 'https:' && INSIDE.some((h) => u.host === h || u.host.endsWith('.' + h)) }
  catch { return false }
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE(), 'utf8')) } catch { return { width: 1360, height: 860 } }
}
function saveState() {
  if (!win || win.isDestroyed()) return
  try { fs.writeFileSync(STATE(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() })) } catch { /* sans gravité */ }
}

function createWindow() {
  const state = readState()
  win = new BrowserWindow({
    ...state, minWidth: 380, minHeight: 560, show: false, title: 'Silkloop', icon: ICON,
    // Barre de titre Silkloop dessinée par l'application (logo, entreprise, offre, compte) ; seuls les boutons
    // Réduire / Agrandir / Fermer restent ceux du système, aux couleurs de Silkloop.
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 13 } } : { titleBarOverlay: { color: '#0e0f12', symbolColor: '#d5d8df', height: 40 } }),
    backgroundColor: '#08080a', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true, preload: path.join(__dirname, 'preload.js') },
  })
  if (state.maximized) win.maximize()
  // Écran de démarrage local, affiché aussitôt ; il reste visible jusqu'à ce que Silkloop soit prêt à s'afficher.
  win.once('ready-to-show', () => win.show())

  // Liens externes : navigateur par défaut ; jamais de nouvelle fenêtre Electron.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (inside(url)) win.loadURL(url)
    else if (/^(https?|mailto):/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('silkloop://')) { event.preventDefault(); win.loadURL(HOME); return }
    if (!inside(url)) { event.preventDefault(); if (/^(https?|mailto):/.test(url)) shell.openExternal(url) }
  })
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (isMain && code !== -3 && !url.startsWith('file:')) win.loadFile(path.join(__dirname, 'offline.html'))
  })
  win.webContents.on('page-title-updated', (event) => { event.preventDefault(); win.setTitle('Silkloop') })
  // Version chargée : relevée à chaque chargement complet de page.
  win.webContents.on('did-finish-load', async () => { if (win.webContents.getURL().startsWith(ORIGIN)) { staleSince = 0; loadedBuild = await onlineBuild() } })
  // Recharger : F5 ou Ctrl+R (Cmd+R sur Mac) ; Ctrl+Maj+R recharge sans aucun cache.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const key = input.key.toLowerCase()
    const command = input.control || input.meta
    if (key === 'f5' || (command && key === 'r')) {
      event.preventDefault()
      if (input.shift) win.webContents.reloadIgnoringCache(); else win.webContents.reload()
    }
  })

  // Fermer la fenêtre la garde dans la zone de notification (comme Discord) ; « Quitter » ferme vraiment.
  win.on('close', (event) => {
    saveState()
    if (!quitting && tray) { event.preventDefault(); win.hide() }
  })
  win.loadFile(path.join(__dirname, 'splash.html')).finally(() => { if (win && !win.isDestroyed()) win.loadURL(HOME) })
}

function show() {
  if (!win) createWindow()
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
  void checkBuild() // au retour sur la fenêtre, la page vérifie aussi de son côté
}

// Pastille des messages non lus : point rouge chiffré sur l'icône de la barre des tâches (Windows), badge (Mac).
let unread = 0
function badge(count) {
  const size = 32, scale = 1, data = Buffer.alloc(size * size * 4)
  const center = size / 2 - 0.5, radius = size / 2 - 1
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.hypot(x - center, y - center), a = Math.max(0, Math.min(1, radius - d + 0.5))
    const i = (y * size + x) * 4
    data[i] = 48 * a; data[i + 1] = 59 * a; data[i + 2] = 229 * a; data[i + 3] = 255 * a // BGRA prémultiplié : rouge
  }
  // Chiffre (1 à 9, « + » au-delà) dessiné en blanc, police 5×7 agrandie ×3.
  const glyphs = { 1: ['00100','01100','00100','00100','00100','00100','01110'], 2: ['01110','10001','00001','00010','00100','01000','11111'],
    3: ['11110','00001','00001','01110','00001','00001','11110'], 4: ['00010','00110','01010','10010','11111','00010','00010'],
    5: ['11111','10000','11110','00001','00001','10001','01110'], 6: ['00110','01000','10000','11110','10001','10001','01110'],
    7: ['11111','00001','00010','00100','01000','01000','01000'], 8: ['01110','10001','10001','01110','10001','10001','01110'],
    9: ['01110','10001','10001','01111','00001','00010','01100'], '+': ['00000','00100','00100','11111','00100','00100','00000'] }
  const glyph = glyphs[count > 9 ? '+' : count], px = 3, left = Math.round((size - 5 * px) / 2), top = Math.round((size - 7 * px) / 2)
  glyph.forEach((row, gy) => [...row].forEach((on, gx) => {
    if (on !== '1') return
    for (let dy = 0; dy < px; dy++) for (let dx = 0; dx < px; dx++) {
      const i = ((top + gy * px + dy) * size + left + gx * px + dx) * 4
      data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 255
    }
  }))
  return nativeImage.createFromBitmap(data, { width: size, height: size, scaleFactor: scale })
}
function setUnread(count) {
  count = Math.max(0, Math.min(999, Math.floor(count)))
  if (count === unread) return
  unread = count
  if (process.platform === 'win32' && win && !win.isDestroyed()) win.setOverlayIcon(count ? badge(count) : null, count ? count + ' message(s) non lu(s)' : '')
  else app.setBadgeCount(count)
  if (tray) tray.setToolTip(count ? 'Silkloop — ' + count + ' message' + (count > 1 ? 's' : '') + ' non lu' + (count > 1 ? 's' : '') : 'Silkloop')
}
// Appels du site : acceptés seulement depuis une page Silkloop chargée dans la fenêtre principale.
const fromSilkloop = (event) => win && event.sender === win.webContents && String(event.senderFrame?.url || '').startsWith(ORIGIN + '/')
function listen() {
  ipcMain.on('silkloop:unread', (event, count) => { if (fromSilkloop(event)) setUnread(Number(count) || 0) })
  ipcMain.on('silkloop:notify', (event, message) => {
    if (!fromSilkloop(event) || !Notification.isSupported() || (win.isVisible() && !win.isMinimized() && win.isFocused())) return
    const title = String(message?.title || 'Silkloop').slice(0, 80)
    const body = String(message?.body || '').slice(0, 200)
    const target = String(message?.path || '')
    const notification = new Notification({ title, body, icon: ICON, silent: false })
    notification.on('click', () => { show(); if (target.startsWith('/') && !target.startsWith('//')) win.loadURL(ORIGIN + target) })
    notification.show()
    win.flashFrame(true)
  })
}

// Menu natif (barre masquée, Alt l'affiche) : navigation, édition, zoom, plein écran.
function appMenu() {
  const go = (route) => () => { show(); win.loadURL(ORIGIN + route) }
  const mac = process.platform === 'darwin'
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: 'Silkloop', submenu: [
      { label: 'Tableau de bord', accelerator: 'CmdOrCtrl+1', click: go('/tableau-de-bord') },
      { label: 'Connect', accelerator: 'CmdOrCtrl+2', click: go('/connect') },
      { label: 'Planning', accelerator: 'CmdOrCtrl+3', click: go('/planning') },
      { label: 'Pointage', accelerator: 'CmdOrCtrl+4', click: go('/pointage') },
      { label: 'Tâches', accelerator: 'CmdOrCtrl+5', click: go('/taches') },
      { label: 'Paramètres', accelerator: 'CmdOrCtrl+,', click: go('/parametres') },
      { type: 'separator' },
      { label: 'Recharger', accelerator: 'F5', registerAccelerator: false, click: () => win.webContents.reload() },
      { label: 'Recharger sans cache', accelerator: 'CmdOrCtrl+Shift+R', registerAccelerator: false, click: () => win.webContents.reloadIgnoringCache() },
      { type: 'separator' },
      { label: 'Fermer la fenêtre', accelerator: 'CmdOrCtrl+W', click: () => win.close() },
      { label: 'Quitter Silkloop', accelerator: 'CmdOrCtrl+Q', click: () => { quitting = true; app.quit() } },
    ] },
    { label: 'Édition', submenu: [
      { role: 'undo', label: 'Annuler' }, { role: 'redo', label: 'Rétablir' }, { type: 'separator' },
      { role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' },
      { role: 'selectAll', label: 'Tout sélectionner' },
    ] },
    { label: 'Affichage', submenu: [
      { label: 'Précédent', accelerator: 'Alt+Left', click: () => win.webContents.navigationHistory.goBack() },
      { label: 'Suivant', accelerator: 'Alt+Right', click: () => win.webContents.navigationHistory.goForward() },
      { type: 'separator' },
      { role: 'zoomIn', label: 'Zoom avant', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut', label: 'Zoom arrière' },
      { role: 'resetZoom', label: 'Taille réelle' }, { type: 'separator' },
      { role: 'togglefullscreen', label: 'Plein écran', accelerator: 'F11' },
    ] },
    { label: 'Aide', submenu: [
      { label: 'Assistance Silkloop', click: go('/assistance') },
      { label: 'Version ' + app.getVersion(), enabled: false },
    ] },
  ])
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }))
  tray.setToolTip('Silkloop')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir Silkloop', click: show },
    { label: 'Tableau de bord', click: () => { show(); win.loadURL(ORIGIN + '/tableau-de-bord') } },
    { label: 'Connect', click: () => { show(); win.loadURL(ORIGIN + '/connect') } },
    { label: 'Pointage', click: () => { show(); win.loadURL(ORIGIN + '/pointage') } },
    { label: 'Recharger Silkloop', click: () => { show(); win.webContents.reloadIgnoringCache() } },
    { type: 'separator' },
    { label: 'Lancer au démarrage de l’ordinateur', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }) },
    { type: 'separator' },
    { label: 'Quitter Silkloop', click: () => { quitting = true; app.quit() } },
  ]))
  tray.on('click', show)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', show)
  app.setAppUserModelId('app.silkloop.desktop')
  app.whenReady().then(async () => {
    startUpdates()
    // Agent utilisateur sans « Electron » : la connexion Google refuse les navigateurs intégrés reconnus comme tels.
    const ua = session.defaultSession.getUserAgent().replace(/\sElectron\/\S+/, '').replace(/\ssilkloop\/\S+/i, '')
    session.defaultSession.setUserAgent(ua)
    // Autorisations demandées par le site : notifications, micro (messages vocaux), caméra (QR de pointage) ; rien d'autre.
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
      callback(inside(wc.getURL()) && ['notifications', 'media', 'clipboard-sanitized-write', 'fullscreen'].includes(permission))
    })
    Menu.setApplicationMenu(appMenu())
    // Signale au site qu'il s'affiche dans l'application (barre de titre Silkloop). Aucune donnée personnelle.
    await session.defaultSession.cookies.set({ url: ORIGIN, name: 'silkloop_app', value: process.platform === 'darwin' ? 'mac' : 'windows',
      expirationDate: Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 3600, sameSite: 'lax', secure: ORIGIN.startsWith('https:') }).catch(() => {})
    listen()
    createWindow()
    createTray()
    setInterval(() => { void checkBuild() }, 60 * 1000).unref()
  })
  app.on('before-quit', () => { quitting = true })
  app.on('activate', show)
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
}
