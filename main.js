// Silkloop pour ordinateur : fenêtre native qui ouvre l'application en ligne.
// Aucune donnée n'est stockée par cette coquille, hormis la session de connexion (cookies) et la taille de la fenêtre.
const { app, BrowserWindow, Menu, Tray, shell, nativeImage, session, net } = require('electron')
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
    backgroundColor: '#08080a', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  })
  if (state.maximized) win.maximize()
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
  win.loadURL(HOME)
}

function show() {
  if (!win) createWindow()
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
  void checkBuild() // au retour sur la fenêtre, la page vérifie aussi de son côté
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
  app.whenReady().then(() => {
    startUpdates()
    // Agent utilisateur sans « Electron » : la connexion Google refuse les navigateurs intégrés reconnus comme tels.
    const ua = session.defaultSession.getUserAgent().replace(/\sElectron\/\S+/, '').replace(/\ssilkloop\/\S+/i, '')
    session.defaultSession.setUserAgent(ua)
    // Autorisations demandées par le site : notifications, micro (messages vocaux), caméra (QR de pointage) ; rien d'autre.
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
      callback(inside(wc.getURL()) && ['notifications', 'media', 'clipboard-sanitized-write', 'fullscreen'].includes(permission))
    })
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]) : null)
    createWindow()
    createTray()
    setInterval(() => { void checkBuild() }, 60 * 1000).unref()
  })
  app.on('before-quit', () => { quitting = true })
  app.on('activate', show)
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
}
