// Silkloop pour ordinateur (Windows et Mac) : fenêtre native qui ouvre l'application en ligne.
// Aucune donnée n'est stockée par cette coquille, hormis la session de connexion (cookies) et la taille de la fenêtre.
const {
  app, BrowserWindow, Menu, Tray, Notification, shell, nativeImage, nativeTheme, session, net, ipcMain, screen,
  systemPreferences, dialog, clipboard,
} = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const mac = process.platform === 'darwin'
const windows = process.platform === 'win32'
const ORIGIN = process.env.SILKLOOP_DESKTOP_ORIGIN || 'https://silkloop.vercel.app'
// Ouverture directe : déjà connecté et une seule entreprise → tableau de bord.
const HOME = ORIGIN + '/compte?apres=connexion'
// Domaines autorisés dans la fenêtre : Silkloop, l'authentification Supabase et la connexion Google / paiement Stripe.
const INSIDE = [new URL(ORIGIN).host, 'zpnxkccedolctvhefqzp.supabase.co', 'accounts.google.com', 'checkout.stripe.com', 'billing.stripe.com']
const ICON = path.join(__dirname, 'build', 'icon.png')
const STATE = () => path.join(app.getPath('userData'), 'fenetre.json')
// Dépôt public des installateurs : page de téléchargement et dernière version publiée.
const RELEASES = 'https://github.com/GalaxiaC2S4/silkloop-app/releases/latest'
const RELEASES_API = 'https://api.github.com/repos/GalaxiaC2S4/silkloop-app/releases/latest'
// Lancement discret au démarrage de Windows : la fenêtre reste dans la zone de notification.
const AT_LOGIN = '--au-demarrage'

let win = null
let tray = null
let quitting = false

const inside = (url) => {
  try {
    const u = new URL(url)
    // Essai local (SILKLOOP_DESKTOP_ORIGIN en http://localhost…) : le site local lui-même est autorisé en http.
    if (u.protocol === 'http:') return ORIGIN.startsWith('http:') && u.host === new URL(ORIGIN).host
    return u.protocol === 'https:' && INSIDE.some((h) => u.host === h || u.host.endsWith('.' + h))
  } catch { return false }
}
const silkloopPage = (url) => String(url || '').startsWith(ORIGIN + '/')
const alive = () => win && !win.isDestroyed()

// ── Mises à jour de la coquille ────────────────────────────────────────────────────────────────────────────────────
// Le contenu (le logiciel lui-même) vient du site : il est toujours à jour. Seule la coquille a des versions.
// Windows : electron-updater vérifie au lancement puis toutes les 4 h, télécharge en arrière-plan et installe à la fermeture.
// Mac : sans certificat Apple, l'installation automatique est impossible ; la coquille compare la dernière version publiée
// sur GitHub et propose de la télécharger (notification, menu Silkloop, barre des menus).
let updater = null
let macUpdate = null // { version, url } quand une version plus récente est publiée
const newer = (a, b) => {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0)
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0)
  return false
}
async function latestRelease() {
  const response = await net.fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Silkloop-Desktop' }, cache: 'no-store' })
  if (!response.ok) throw new Error('GitHub ' + response.status)
  const release = await response.json()
  if (release.draft || release.prerelease) return null
  const dmg = (release.assets || []).find((asset) => /\.dmg$/i.test(asset.name))
  return { version: String(release.tag_name || '').replace(/^v/, ''), url: dmg?.browser_download_url || release.html_url || RELEASES }
}
let notifiedVersion = ''
async function checkMacRelease(manual = false) {
  let release = null
  try { release = await latestRelease() } catch {
    if (manual) void dialog.showMessageBox(alive() ? win : undefined, { type: 'warning', message: 'Impossible de vérifier les mises à jour', detail: 'Vérifiez votre connexion Internet, puis réessayez.', buttons: ['OK'] })
    return
  }
  if (release && release.version && newer(release.version, app.getVersion())) {
    const fresh = !macUpdate || macUpdate.version !== release.version
    macUpdate = release
    if (fresh) refreshMenus()
    if (manual) return askMacDownload()
    if (notifiedVersion !== release.version && Notification.isSupported()) {
      notifiedVersion = release.version
      const notification = new Notification({ title: 'Nouvelle version de Silkloop disponible', body: 'La version ' + release.version + ' est prête. Cliquez pour la télécharger.' })
      notification.on('click', () => shell.openExternal(release.url))
      notification.show()
    }
  } else if (manual) {
    void dialog.showMessageBox(alive() ? win : undefined, { type: 'info', message: 'Silkloop est à jour', detail: 'Vous utilisez la dernière version (' + app.getVersion() + ').', buttons: ['OK'] })
  }
}
async function askMacDownload() {
  if (!macUpdate) return
  const { response } = await dialog.showMessageBox(alive() ? win : undefined, {
    type: 'info', buttons: ['Télécharger', 'Plus tard'], defaultId: 0, cancelId: 1,
    message: 'Silkloop ' + macUpdate.version + ' est disponible',
    detail: 'Vous utilisez la version ' + app.getVersion() + '. Ouvrez le fichier téléchargé, puis glissez Silkloop dans Applications pour remplacer l’ancienne version. Vos données et votre connexion sont conservées.',
  })
  if (response === 0) void shell.openExternal(macUpdate.url)
}
const checkUpdatesNow = async () => {
  let update = null
  try { update = await findUpdate() } catch {
    void dialog.showMessageBox(alive() ? win : undefined, { type: 'warning', message: 'Impossible de vérifier les mises à jour', detail: 'Vérifiez votre connexion Internet, puis réessayez.', buttons: ['OK'] })
    return
  }
  if (update) showUpdateGate(update)
  else void dialog.showMessageBox(alive() ? win : undefined, { type: 'info', message: 'Silkloop est à jour', detail: 'Vous utilisez la dernière version (' + app.getVersion() + ').', buttons: ['OK'] })
}
// Mise à jour obligatoire (décision du fondateur, 13/12/2026) : au lancement, et dès qu'une nouvelle version est publiée
// pendant que Silkloop tourne, l'écran « Mettez Silkloop à jour pour continuer » remplace le logiciel. Windows : la
// mise à jour se télécharge et s'installe d'un clic, puis Silkloop redémarre. Mac (sans certificat Apple) : le bouton
// ouvre le téléchargement de la nouvelle version. Sans connexion ou si GitHub ne répond pas, Silkloop s'ouvre normalement.
let updateGate = null // { version, url } tant que l'écran de mise à jour est affiché
let gateDue = null // version trouvée pendant l'utilisation : écran affiché dès que la fenêtre n'est plus au premier plan
let updateDownloaded = false
let installRequested = false
const sendUpdateState = (state) => { if (alive() && updateGate) win.webContents.send('silkloop:update-state', state) }
async function findUpdate() {
  // Essais automatisés (application non installée) : version simulée par SILKLOOP_DESKTOP_FAKE_UPDATE.
  if (!app.isPackaged) return process.env.SILKLOOP_DESKTOP_FAKE_UPDATE ? { version: process.env.SILKLOOP_DESKTOP_FAKE_UPDATE, url: RELEASES } : null
  if (windows && updater) {
    const result = await updater.checkForUpdates()
    const version = result?.updateInfo?.version
    return version && newer(version, app.getVersion()) ? { version, url: RELEASES } : null
  }
  if (mac) {
    const release = await latestRelease()
    if (release?.version && newer(release.version, app.getVersion())) { macUpdate = release; refreshMenus(); return release }
  }
  return null
}
const withTimeout = (promise, ms) => Promise.race([promise.catch(() => null), new Promise((resolve) => setTimeout(() => resolve(null), ms).unref())])
function showUpdateGate(update) {
  if (!alive() || !update) return
  updateGate = update
  gateDue = null
  void win.loadFile(path.join(__dirname, 'update.html'), { query: { version: update.version, actuelle: app.getVersion(), mac: mac ? '1' : '0' } })
  show()
}
// Pendant l'utilisation : on n'interrompt jamais une saisie. Fenêtre cachée, réduite ou en arrière-plan : écran tout de suite.
function offerUpdate(update) {
  if (!update || updateGate) return
  if (!alive() || !win.isVisible() || win.isMinimized() || !win.isFocused()) {
    gateDue = update
    if (alive() && (!win.isVisible() || win.isMinimized())) showUpdateGateQuietly(update)
  } else gateDue = update
}
function showUpdateGateQuietly(update) {
  updateGate = update
  gateDue = null
  void win.loadFile(path.join(__dirname, 'update.html'), { query: { version: update.version, actuelle: app.getVersion(), mac: mac ? '1' : '0' } })
}
function startInstall() {
  if (!updateGate) return
  if (mac) { void shell.openExternal(updateGate.url || RELEASES); return }
  if (!updater) { void shell.openExternal(RELEASES); return }
  installRequested = true
  if (updateDownloaded) { finishInstall(); return }
  updater.downloadUpdate().catch(() => { installRequested = false; sendUpdateState({ error: true }) })
}
function finishInstall() {
  sendUpdateState({ ready: true })
  setTimeout(() => { quitting = true; updater.quitAndInstall(true, true) }, 600)
}
async function runtimeCheck() {
  try { offerUpdate(await findUpdate()) } catch { /* hors ligne : nouvel essai plus tard */ }
}
function startUpdates() {
  if (!app.isPackaged) return
  if (windows) {
    try {
      const { autoUpdater } = require('electron-updater')
      autoUpdater.autoDownload = true
      autoUpdater.autoInstallOnAppQuit = true
      autoUpdater.on('error', () => { if (installRequested) { installRequested = false; sendUpdateState({ error: true }) } })
      autoUpdater.on('download-progress', (progress) => sendUpdateState({ percent: progress?.percent ?? 0 }))
      autoUpdater.on('update-downloaded', () => { updateDownloaded = true; if (installRequested) finishInstall() })
      updater = autoUpdater
    } catch { /* module absent : pas de mise à jour automatique */ }
  }
  setInterval(() => { void runtimeCheck() }, 60 * 60 * 1000).unref()
}

// ── Version du logiciel en ligne ───────────────────────────────────────────────────────────────────────────────────
// Filet de sécurité : la coquille compare la version en ligne (/version.json) à celle chargée dans la fenêtre. Fenêtre
// cachée ou réduite : rechargement direct, personne n'est en train de saisir. Fenêtre visible : la page s'en charge
// elle-même (message « Silkloop vient d'être mis à jour »).
let loadedBuild = ''
let staleSince = 0
async function onlineBuild() {
  try {
    const response = await net.fetch(ORIGIN + '/version.json?t=' + Date.now(), { cache: 'no-store' })
    return response.ok ? String((await response.json()).build || '') : ''
  } catch { return '' }
}
async function checkBuild() {
  if (!alive() || !win.webContents.getURL().startsWith(ORIGIN)) return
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

// ── Taille et position de la fenêtre ───────────────────────────────────────────────────────────────────────────────
// Mémorisées entre deux lancements. Si l'écran qui affichait la fenêtre a été débranché (ou si sa résolution a changé),
// la fenêtre revient au centre de l'écran principal au lieu de s'ouvrir hors de vue.
const MIN = { width: 380, height: 560 }
function visibleOnScreen(bounds) {
  // Au moins 160 × 32 px de la barre de titre (zone qui permet de déplacer la fenêtre) sur un écran.
  return screen.getAllDisplays().some(({ workArea: a }) => {
    const w = Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x)
    const h = Math.min(bounds.y + 40, a.y + a.height) - Math.max(bounds.y, a.y)
    return w >= 160 && h >= 32
  })
}
function readState() {
  const area = screen.getPrimaryDisplay().workArea
  const fit = (state) => ({ ...state, width: Math.min(state.width, area.width), height: Math.min(state.height, area.height) })
  const fallback = fit({ width: 1360, height: 860 })
  let saved
  try { saved = JSON.parse(fs.readFileSync(STATE(), 'utf8')) } catch { return fallback }
  const number = (value) => Number.isFinite(value) ? Math.round(value) : null
  const width = number(saved.width), height = number(saved.height), x = number(saved.x), y = number(saved.y)
  if (!width || !height) return fallback
  const state = { width: Math.max(MIN.width, width), height: Math.max(MIN.height, height), maximized: saved.maximized === true }
  if (x !== null && y !== null && visibleOnScreen({ x, y, width: state.width, height: state.height })) {
    // Taille limitée à l'écran qui affiche la fenêtre.
    const { workArea } = screen.getDisplayMatching({ x, y, width: state.width, height: state.height })
    return { ...state, x, y, width: Math.min(state.width, workArea.width), height: Math.min(state.height, workArea.height) }
  }
  return fit(state) // pas de x / y : centrée sur l'écran principal
}
let saveTimer
function saveState() {
  if (!alive() || win.isFullScreen()) return
  try { fs.writeFileSync(STATE(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() })) } catch { /* sans gravité */ }
}
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveState, 800) }
function keepOnScreen() {
  if (!alive() || win.isMaximized() || win.isFullScreen()) return
  if (!visibleOnScreen(win.getBounds())) win.center()
}

// ── Page hors ligne ────────────────────────────────────────────────────────────────────────────────────────────────
// La page qui n'a pas pu s'ouvrir est retenue ; dès que Silkloop répond à nouveau, elle est rouverte toute seule.
let lastUrl = ''
let retryTimer
function showOffline(url) {
  if (silkloopPage(url)) lastUrl = url
  void win.loadFile(path.join(__dirname, 'offline.html'))
  clearInterval(retryTimer)
  retryTimer = setInterval(async () => {
    if (!alive() || !win.webContents.getURL().startsWith('file:')) { clearInterval(retryTimer); return }
    try {
      const response = await net.fetch(ORIGIN + '/version.json?t=' + Date.now(), { cache: 'no-store' })
      if (response.ok) retryNow()
    } catch { /* toujours hors ligne */ }
  }, 5000)
}
function retryNow() {
  clearInterval(retryTimer)
  if (alive()) void win.loadURL(lastUrl || HOME)
}

// ── Fenêtre principale ─────────────────────────────────────────────────────────────────────────────────────────────
// Mac, plein écran : les feux tricolores disparaissent, la barre Silkloop reprend leur place.
let fullscreenCss = ''
async function applyFullscreenCss() {
  if (!mac || !alive()) return
  if (fullscreenCss) { await win.webContents.removeInsertedCSS(fullscreenCss).catch(() => {}); fullscreenCss = '' }
  if (win.isFullScreen()) fullscreenCss = await win.webContents.insertCSS(
    'html[data-app="mac"] .app-titlebar{padding-left:14px!important}html[data-app="mac"] .app-titlebar-info{left:118px!important}' +
    'html[data-app="mac"]:has(.app-titlebar-nav) .app-titlebar-info{left:222px!important}').catch(() => '')
}

function guardLinks(contents) {
  // Liens externes : navigateur par défaut. Silkloop ouvert dans un nouvel onglet (aperçu PDF d'une facture…) :
  // fenêtre secondaire, pour ne pas perdre la page en cours.
  contents.setWindowOpenHandler(({ url }) => {
    if (silkloopPage(url)) return { action: 'allow', overrideBrowserWindowOptions: {
      width: 1040, height: 820, minWidth: MIN.width, minHeight: 400, title: 'Silkloop', icon: windows ? ICON : undefined,
      autoHideMenuBar: true, backgroundColor: '#08080a',
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true, plugins: true },
    } }
    if (inside(url) && alive()) void win.loadURL(url)
    else if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (url.startsWith('silkloop://')) { event.preventDefault(); retryNow(); return }
    if (!inside(url)) { event.preventDefault(); if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url) }
  })
  contents.on('context-menu', (_event, params) => contextMenu(contents, params))
}
function contextMenu(contents, params) {
  // Menu du clic droit : orthographe, liens, couper / copier / coller (absent par défaut dans une application Electron).
  const items = []
  const separator = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }) }
  if (params.misspelledWord) {
    for (const word of params.dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => contents.replaceMisspelling(word) })
    if (!params.dictionarySuggestions.length) items.push({ label: 'Aucune suggestion', enabled: false })
    items.push({ label: 'Ajouter au dictionnaire', click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) })
    separator()
  }
  if (params.linkURL && /^(https?|mailto):/i.test(params.linkURL)) {
    items.push({ label: 'Ouvrir le lien dans le navigateur', click: () => shell.openExternal(params.linkURL) })
    items.push({ label: params.linkURL.startsWith('mailto:') ? 'Copier l’adresse e-mail' : 'Copier l’adresse du lien', click: () => clipboard.writeText(params.linkURL.replace(/^mailto:/i, '')) })
    separator()
  }
  if (params.mediaType === 'image' && params.hasImageContents) { items.push({ label: 'Copier l’image', click: () => contents.copyImageAt(params.x, params.y) }); separator() }
  if (params.isEditable) {
    items.push({ role: 'undo', label: 'Annuler', enabled: params.editFlags.canUndo }, { role: 'redo', label: 'Rétablir', enabled: params.editFlags.canRedo })
    separator()
    items.push({ role: 'cut', label: 'Couper', enabled: params.editFlags.canCut }, { role: 'copy', label: 'Copier', enabled: params.editFlags.canCopy },
      { role: 'paste', label: 'Coller', enabled: params.editFlags.canPaste })
    separator()
    items.push({ role: 'selectAll', label: 'Tout sélectionner' })
  } else if (params.selectionText.trim()) {
    items.push({ role: 'copy', label: 'Copier' })
  }
  while (items.length && items[items.length - 1].type === 'separator') items.pop()
  if (items.length) Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(contents) || undefined })
}

// Écran de démarrage et page hors ligne : couleurs claires ou sombres selon le système, boutons de fenêtre Windows
// assortis. Le site Silkloop garde sa barre noire.
function matchTheme() {
  if (!alive()) return
  const light = win.webContents.getURL().startsWith('file:') && !nativeTheme.shouldUseDarkColors
  win.setBackgroundColor(light ? '#f5f5f7' : '#08080a')
  if (windows) win.setTitleBarOverlay(light ? { color: '#f4f4f6', symbolColor: '#3a3d44' } : { color: '#0e0f12', symbolColor: '#d5d8df' })
}

function createWindow({ hidden = false } = {}) {
  const state = readState()
  const { maximized, ...bounds } = state
  win = new BrowserWindow({
    ...bounds, minWidth: MIN.width, minHeight: MIN.height, show: false, title: 'Silkloop', icon: windows ? ICON : undefined,
    // Barre de titre Silkloop dessinée par l'application (logo, entreprise, offre, compte). Windows : seuls les boutons
    // Réduire / Agrandir / Fermer restent ceux du système, aux couleurs de Silkloop. Mac : feux tricolores intégrés,
    // centrés dans la barre de 40 px.
    titleBarStyle: mac ? 'hiddenInset' : 'hidden',
    ...(mac ? { trafficLightPosition: { x: 14, y: 13 } } : { titleBarOverlay: nativeTheme.shouldUseDarkColors
      ? { color: '#0e0f12', symbolColor: '#d5d8df', height: 40 } : { color: '#f4f4f6', symbolColor: '#3a3d44', height: 40 } }),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#08080a' : '#f5f5f7', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true, plugins: true, preload: path.join(__dirname, 'preload.js') },
  })
  if (maximized) win.maximize()
  // Écran de démarrage local, affiché aussitôt ; il reste visible jusqu'à ce que Silkloop soit prêt à s'afficher.
  win.once('ready-to-show', () => { if (!hidden) win.show() })

  const contents = win.webContents
  guardLinks(contents)
  contents.on('did-create-window', (child) => {
    guardLinks(child.webContents)
    child.webContents.on('page-title-updated', (event, title) => { event.preventDefault(); child.setTitle(title && !/^https?:/.test(title) ? title + ' — Silkloop' : 'Silkloop') })
  })
  contents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (isMain && code !== -3 && !url.startsWith('file:')) showOffline(url)
  })
  // Page plantée (mémoire, pilote graphique) : rechargée aussitôt, une fois par minute au plus.
  let lastCrash = 0
  contents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit' || Date.now() - lastCrash < 60 * 1000) return
    lastCrash = Date.now()
    void win.loadURL(silkloopPage(contents.getURL()) ? contents.getURL() : HOME)
  })
  contents.on('page-title-updated', (event) => { event.preventDefault(); win.setTitle('Silkloop') })
  // Version chargée : relevée à chaque chargement complet de page.
  contents.on('did-finish-load', async () => { if (contents.getURL().startsWith(ORIGIN)) { staleSince = 0; loadedBuild = await onlineBuild() } })
  contents.on('did-navigate', () => { fullscreenCss = ''; void applyFullscreenCss(); matchTheme() })
  // Boutons Précédent / Suivant de la barre Silkloop : état envoyé à la page après chaque navigation.
  for (const name of ['did-navigate', 'did-navigate-in-page', 'did-finish-load']) contents.on(name, sendNavigation)
  // Recharger : F5 ou Ctrl+R (Cmd+R sur Mac) ; Ctrl+Maj+R recharge sans aucun cache.
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const key = input.key.toLowerCase()
    const command = mac ? input.meta : input.control
    if (key === 'f5' || (command && !input.alt && key === 'r')) {
      event.preventDefault()
      if (input.shift) contents.reloadIgnoringCache(); else contents.reload()
    }
  })
  // Boutons Précédent / Suivant de la souris (Windows) et balayage à trois doigts (Mac).
  win.on('app-command', (_e, command) => {
    if (command === 'browser-backward') contents.navigationHistory.goBack()
    if (command === 'browser-forward') contents.navigationHistory.goForward()
  })
  win.on('swipe', (_e, direction) => {
    if (direction === 'left') contents.navigationHistory.goBack()
    if (direction === 'right') contents.navigationHistory.goForward()
  })
  win.on('focus', () => { if (windows) win.flashFrame(false) })
  win.on('resize', saveSoon)
  win.on('move', saveSoon)
  win.on('enter-full-screen', () => void applyFullscreenCss())
  win.on('leave-full-screen', () => void applyFullscreenCss())

  // Fermer la fenêtre garde Silkloop ouvert : zone de notification (Windows), Dock (Mac). « Quitter » ferme vraiment.
  win.on('close', (event) => {
    clearTimeout(saveTimer)
    saveState()
    if (quitting) return
    event.preventDefault()
    // Mac : quitter d'abord le plein écran, sinon un espace noir reste affiché.
    if (mac && win.isFullScreen()) { win.once('leave-full-screen', () => win.hide()); win.setFullScreen(false) }
    else win.hide()
  })
  // Tant que l'écran de mise à jour est affiché, rien ne peut ouvrir le logiciel (menus, notifications, rechargements).
  const openPage = win.loadURL.bind(win)
  win.loadURL = (url, options) => updateGate ? Promise.resolve() : openPage(url, options)
  win.on('blur', () => { if (gateDue) showUpdateGateQuietly(gateDue) })
  win.on('hide', () => { if (gateDue) showUpdateGateQuietly(gateDue) })
  win.loadFile(path.join(__dirname, 'splash.html')).finally(async () => {
    const update = await withTimeout(findUpdate(), 6000)
    if (!alive()) return
    if (update) showUpdateGate(update)
    else void win.loadURL(HOME)
  })
}

const navigation = () => ({ back: alive() && win.webContents.navigationHistory.canGoBack(), forward: alive() && win.webContents.navigationHistory.canGoForward() })
function sendNavigation() {
  if (!alive() || !silkloopPage(win.webContents.getURL())) return
  // L'écran de démarrage et la page hors ligne (fichiers locaux) ne font pas partie de l'historique : Précédent ne
  // doit jamais y ramener.
  const history = win.webContents.navigationHistory
  const active = history.getActiveIndex()
  for (let index = history.length() - 1; index >= 0; index--) {
    if (index !== active && String(history.getEntryAtIndex(index)?.url || '').startsWith('file:')) history.removeEntryAtIndex(index)
  }
  // Page qui avait échoué (hors ligne) puis rouverte : un seul exemplaire dans l'historique.
  for (let index = history.length() - 2; index >= 0; index--) {
    const current = history.getActiveIndex()
    if (index !== current && history.getEntryAtIndex(index)?.url === history.getEntryAtIndex(index + 1)?.url) history.removeEntryAtIndex(index)
  }
  win.webContents.send('silkloop:navigation', navigation())
}

function show() {
  if (!alive()) createWindow()
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
  void checkBuild() // au retour sur la fenêtre, la page vérifie aussi de son côté
}
function go(route) {
  return () => { show(); void win.loadURL(ORIGIN + route) }
}
function quit() { quitting = true; app.quit() }

// ── Pastille des non-lus et notifications ──────────────────────────────────────────────────────────────────────────
// Point rouge chiffré sur l'icône de la barre des tâches (Windows), pastille du Dock (Mac).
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
const unreadLabel = (count) => count + ' message' + (count > 1 ? 's' : '') + ' non lu' + (count > 1 ? 's' : '')
function setUnread(count) {
  count = Math.max(0, Math.min(999, Math.floor(count)))
  if (count === unread) return
  unread = count
  if (windows) { if (alive()) win.setOverlayIcon(count ? badge(count) : null, count ? unreadLabel(count) : '') }
  else app.setBadgeCount(count)
  if (tray) tray.setToolTip(count ? 'Silkloop — ' + unreadLabel(count) : 'Silkloop')
}
// Appels du site : acceptés seulement depuis une page Silkloop chargée dans la fenêtre principale.
const fromSilkloop = (event) => alive() && event.sender === win.webContents && silkloopPage(event.senderFrame?.url)
const shownNotices = new Set()
function listen() {
  ipcMain.on('silkloop:unread', (event, count) => { if (fromSilkloop(event)) setUnread(Number(count) || 0) })
  ipcMain.on('silkloop:notify', (event, message) => {
    if (!fromSilkloop(event) || !Notification.isSupported() || (win.isVisible() && !win.isMinimized() && win.isFocused())) return
    const title = String(message?.title || 'Silkloop').slice(0, 80)
    const body = String(message?.body || '').slice(0, 200)
    const target = String(message?.path || '')
    // Doublon (même notification déjà affichée depuis le lancement) : ignoré.
    const id = String(message?.id || '').slice(0, 200)
    if (id) { if (shownNotices.has(id)) return; shownNotices.add(id); if (shownNotices.size > 500) shownNotices.delete(shownNotices.values().next().value) }
    // Mac : l'icône de l'application figure déjà dans la notification ; Windows : logo Silkloop.
    const notification = new Notification({ title, body, silent: false, ...(windows ? { icon: ICON } : {}) })
    notification.on('click', () => { show(); if (target.startsWith('/') && !target.startsWith('//')) void win.loadURL(ORIGIN + target) })
    notification.show()
    if (mac) app.dock?.bounce('informational') // un seul rebond discret
    else win.flashFrame(true)
  })
  ipcMain.on('silkloop:update-start', (event) => {
    const url = String(event.senderFrame?.url || '')
    if (!alive() || event.sender !== win.webContents || !url.startsWith('file:') || !url.includes('update.html')) return
    startInstall()
  })
  // Précédent / Suivant demandés par la barre Silkloop (page Silkloop de la fenêtre principale seulement).
  ipcMain.handle('silkloop:navigation', (event) => fromSilkloop(event) ? navigation() : null)
  ipcMain.on('silkloop:go', (event, where) => {
    if (!fromSilkloop(event)) return
    if (where === 'back') back()
    else if (where === 'forward') forward()
  })
  // Mac : double-clic sur la barre Silkloop = réglage système « Double-cliquer sur la barre de titre d'une fenêtre ».
  ipcMain.on('silkloop:titlebar-double-click', (event) => {
    if (!mac || !alive() || event.sender !== win.webContents) return
    const action = systemPreferences.getUserDefault('AppleActionOnDoubleClick', 'string')
    if (action === 'None') return
    if (action === 'Minimize') { win.minimize(); return }
    if (win.isMaximized()) win.unmaximize(); else win.maximize()
  })
}

// ── Autorisations ──────────────────────────────────────────────────────────────────────────────────────────────────
// Notifications, micro (messages vocaux) et caméra (QR de pointage) : seulement pour Silkloop lui-même. Presse-papiers
// et plein écran : aussi pour les pages de connexion et de paiement. Rien d'autre.
const privacyPane = { microphone: 'Privacy_Microphone', camera: 'Privacy_Camera' }
async function macMediaAccess(mediaTypes) {
  for (const type of mediaTypes || []) {
    const kind = type === 'video' ? 'camera' : 'microphone'
    if (systemPreferences.getMediaAccessStatus(kind) === 'granted') continue
    if (await systemPreferences.askForMediaAccess(kind)) continue
    const { response } = await dialog.showMessageBox(alive() ? win : undefined, {
      type: 'warning', buttons: ['Ouvrir les Réglages', 'Annuler'], defaultId: 0, cancelId: 1,
      message: kind === 'camera' ? 'Silkloop n’a pas accès à la caméra' : 'Silkloop n’a pas accès au micro',
      detail: 'Autorisez Silkloop dans Réglages Système › Confidentialité et sécurité › ' + (kind === 'camera' ? 'Caméra' : 'Micro') + ', puis réessayez.',
    })
    if (response === 0) void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?' + privacyPane[kind])
    return false
  }
  return true
}
function permissions() {
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const url = details?.requestingUrl || contents.getURL()
    const own = silkloopPage(url) || url === ORIGIN
    if (['notifications', 'media'].includes(permission) ? !own : !(inside(url) && ['clipboard-sanitized-write', 'fullscreen'].includes(permission))) {
      callback(false); return
    }
    if (mac && permission === 'media') { macMediaAccess(details?.mediaTypes).then(callback, () => callback(false)); return }
    callback(true)
  })
}

// ── Téléchargements ────────────────────────────────────────────────────────────────────────────────────────────────
// Progression sur l'icône (barre des tâches / Dock) ; fichier terminé : pile Téléchargements du Dock (Mac), notification
// si Silkloop n'est pas au premier plan (un clic montre le fichier).
function downloads() {
  session.defaultSession.on('will-download', (_event, item) => {
    item.on('updated', () => {
      const total = item.getTotalBytes()
      if (alive()) win.setProgressBar(total ? item.getReceivedBytes() / total : 2)
    })
    item.once('done', (_e, state) => {
      if (alive()) win.setProgressBar(-1)
      if (state !== 'completed') return
      const file = item.getSavePath()
      if (mac) app.dock?.downloadFinished(file)
      if (alive() && win.isFocused()) return
      if (Notification.isSupported()) {
        const notification = new Notification({ title: 'Téléchargement terminé', body: path.basename(file), ...(windows ? { icon: ICON } : {}) })
        notification.on('click', () => shell.showItemInFolder(file))
        notification.show()
      }
    })
  })
}

// ── Menus ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const places = [
  ['Tableau de bord', '/tableau-de-bord'], ['Connect', '/connect'], ['Planning', '/planning'], ['Pointage', '/pointage'], ['Tâches', '/taches'],
]
const back = () => alive() && win.webContents.navigationHistory.goBack()
const forward = () => alive() && win.webContents.navigationHistory.goForward()
const reload = () => alive() && win.webContents.reload()
const hardReload = () => alive() && win.webContents.reloadIgnoringCache()
const updateItem = () => mac && macUpdate
  ? { label: 'Télécharger Silkloop ' + macUpdate.version + '…', click: askMacDownload }
  : { label: 'Rechercher les mises à jour…', click: checkUpdatesNow }

function macMenu() {
  // Menus macOS complets, en français, raccourcis Cmd habituels.
  return Menu.buildFromTemplate([
    { label: 'Silkloop', submenu: [
      { role: 'about', label: 'À propos de Silkloop' },
      updateItem(),
      { type: 'separator' },
      { label: 'Réglages…', accelerator: 'Cmd+,', click: go('/parametres') },
      { type: 'separator' },
      { role: 'services', label: 'Services' },
      { type: 'separator' },
      { role: 'hide', label: 'Masquer Silkloop' },
      { role: 'hideOthers', label: 'Masquer les autres' },
      { role: 'unhide', label: 'Tout afficher' },
      { type: 'separator' },
      { label: 'Quitter Silkloop', accelerator: 'Cmd+Q', click: quit },
    ] },
    { label: 'Fichier', submenu: [
      { label: 'Fermer la fenêtre', accelerator: 'Cmd+W', click: () => BrowserWindow.getFocusedWindow()?.close() },
    ] },
    { label: 'Édition', submenu: [
      { role: 'undo', label: 'Annuler' }, { role: 'redo', label: 'Rétablir' }, { type: 'separator' },
      { role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' },
      { role: 'pasteAndMatchStyle', label: 'Coller et adapter le style' }, { role: 'delete', label: 'Supprimer' },
      { role: 'selectAll', label: 'Tout sélectionner' }, { type: 'separator' },
      { label: 'Parole', submenu: [{ role: 'startSpeaking', label: 'Commencer la lecture' }, { role: 'stopSpeaking', label: 'Arrêter la lecture' }] },
    ] },
    { label: 'Présentation', submenu: [
      { label: 'Recharger la page', accelerator: 'Cmd+R', registerAccelerator: false, click: reload },
      { label: 'Recharger sans cache', accelerator: 'Shift+Cmd+R', registerAccelerator: false, click: hardReload },
      { type: 'separator' },
      { role: 'resetZoom', label: 'Taille réelle' }, { role: 'zoomIn', label: 'Agrandir', accelerator: 'Cmd+=' }, { role: 'zoomOut', label: 'Réduire' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: 'Activer/désactiver le mode plein écran' },
    ] },
    { label: 'Aller', submenu: [
      { label: 'Précédent', accelerator: 'Cmd+[', click: back },
      { label: 'Suivant', accelerator: 'Cmd+]', click: forward },
      { type: 'separator' },
      ...places.map(([label, route], index) => ({ label, accelerator: 'Cmd+' + (index + 1), click: go(route) })),
    ] },
    { role: 'window', label: 'Fenêtre', submenu: [
      { role: 'minimize', label: 'Placer dans le Dock' }, { role: 'zoom', label: 'Zoom' }, { type: 'separator' },
      { role: 'front', label: 'Tout ramener au premier plan' },
    ] },
    { role: 'help', label: 'Aide', submenu: [
      { label: 'Assistance Silkloop', click: go('/assistance') },
      { label: 'Page de téléchargement de Silkloop', click: () => shell.openExternal(RELEASES) },
    ] },
  ])
}

function windowsMenu() {
  // Menu natif (barre masquée, Alt l'affiche) : navigation, édition, zoom, plein écran.
  return Menu.buildFromTemplate([
    { label: 'Silkloop', submenu: [
      ...places.map(([label, route], index) => ({ label, accelerator: 'Ctrl+' + (index + 1), click: go(route) })),
      { label: 'Paramètres', accelerator: 'Ctrl+,', click: go('/parametres') },
      { type: 'separator' },
      { label: 'Recharger', accelerator: 'F5', registerAccelerator: false, click: reload },
      { label: 'Recharger sans cache', accelerator: 'Ctrl+Shift+R', registerAccelerator: false, click: hardReload },
      { type: 'separator' },
      { label: 'Fermer la fenêtre', accelerator: 'Ctrl+W', click: () => BrowserWindow.getFocusedWindow()?.close() },
      { label: 'Quitter Silkloop', accelerator: 'Ctrl+Q', click: quit },
    ] },
    { label: 'Édition', submenu: [
      { role: 'undo', label: 'Annuler' }, { role: 'redo', label: 'Rétablir' }, { type: 'separator' },
      { role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' },
      { role: 'selectAll', label: 'Tout sélectionner' },
    ] },
    { label: 'Affichage', submenu: [
      { label: 'Précédent', accelerator: 'Alt+Left', click: back },
      { label: 'Suivant', accelerator: 'Alt+Right', click: forward },
      { type: 'separator' },
      { role: 'zoomIn', label: 'Zoom avant', accelerator: 'Ctrl+=' }, { role: 'zoomOut', label: 'Zoom arrière' },
      { role: 'resetZoom', label: 'Taille réelle' }, { type: 'separator' },
      { role: 'togglefullscreen', label: 'Plein écran', accelerator: 'F11' },
    ] },
    { label: 'Aide', submenu: [
      { label: 'Assistance Silkloop', click: go('/assistance') },
      updateItem(),
      { label: 'Version ' + app.getVersion(), enabled: false },
    ] },
  ])
}

function loginItem() {
  // Windows : lancé au démarrage, Silkloop s'ouvre discrètement dans la zone de notification.
  const options = windows ? { args: [AT_LOGIN] } : {}
  const settings = app.getLoginItemSettings(options)
  return { checked: Boolean(settings.openAtLogin || settings.executableWillLaunchAtLogin), set: (on) => app.setLoginItemSettings({ openAtLogin: on, ...options }) }
}
function trayMenu() {
  const login = loginItem()
  return Menu.buildFromTemplate([
    { label: 'Ouvrir Silkloop', click: show },
    { type: 'separator' },
    ...places.filter(([, route]) => route !== '/taches').map(([label, route]) => ({ label, click: go(route) })),
    { label: 'Recharger Silkloop', click: () => { show(); hardReload() } },
    { type: 'separator' },
    ...(mac && macUpdate ? [updateItem(), { type: 'separator' }] : []),
    { label: mac ? 'Ouvrir à l’ouverture de session' : 'Lancer au démarrage de l’ordinateur', type: 'checkbox', checked: login.checked,
      click: (item) => login.set(item.checked) },
    { type: 'separator' },
    { label: 'Quitter Silkloop', click: quit },
  ])
}
function createTray() {
  // Mac : image « template » noire sur transparent (macOS l'adapte au mode clair / sombre de la barre des menus).
  const image = mac
    ? nativeImage.createFromPath(path.join(__dirname, 'build', 'trayTemplate.png'))
    : nativeImage.createFromPath(ICON).resize({ width: 16, height: 16, quality: 'best' })
  if (mac) image.setTemplateImage(true)
  tray = new Tray(image)
  tray.setToolTip('Silkloop')
  tray.setContextMenu(trayMenu())
  // Windows : un clic ouvre la fenêtre (le clic droit ouvre le menu). Mac : un clic ouvre le menu, comme partout.
  if (!mac) tray.on('click', show)
}
function refreshMenus() {
  Menu.setApplicationMenu(mac ? macMenu() : windowsMenu())
  if (tray) tray.setContextMenu(trayMenu())
}
function dockMenu() {
  if (!mac || !app.dock) return
  app.dock.setMenu(Menu.buildFromTemplate(places.map(([label, route]) => ({ label, click: go(route) }))))
}

// Essais automatisés (application non installée seulement) : dossier de données séparé, jamais celui de l'application
// installée (sinon l'instance unique réveillerait la vraie fenêtre Silkloop de l'utilisateur).
if (!app.isPackaged && process.env.SILKLOOP_DESKTOP_USER_DATA) app.setPath('userData', path.resolve(process.env.SILKLOOP_DESKTOP_USER_DATA))
for (const arg of process.argv) if (!app.isPackaged && arg.startsWith('--user-data-dir=')) app.setPath('userData', path.resolve(arg.slice(16)))

// ── Démarrage ──────────────────────────────────────────────────────────────────────────────────────────────────────
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', show)
  // Identité Windows (barre des tâches, notifications, menu Démarrer). Les lancements de développement ou de test
  // (electron.exe non empaqueté) prennent une identité distincte : sinon Windows rattache Silkloop installé au
  // raccourci « Electron » que crée le moteur de développement, et l'app s'affiche « Electron » chez l'utilisateur.
  if (windows) app.setAppUserModelId(app.isPackaged ? 'app.silkloop.desktop' : 'app.silkloop.desktop.dev')
  if (mac) app.setAboutPanelOptions({ applicationName: 'Silkloop', applicationVersion: app.getVersion(), copyright: '© ' + new Date().getFullYear() + ' Silkloop',
    credits: 'Le logiciel de gestion tout-en-un des entreprises.' })
  app.whenReady().then(async () => {
    startUpdates()
    // Agent utilisateur sans « Electron » : la connexion Google refuse les navigateurs intégrés reconnus comme tels.
    const ua = session.defaultSession.getUserAgent().replace(/\sElectron\/\S+/, '').replace(/\ssilkloop(-desktop)?\/\S+/i, '')
    session.defaultSession.setUserAgent(ua)
    permissions()
    downloads()
    refreshMenus()
    dockMenu()
    // Signale au site qu'il s'affiche dans l'application (barre de titre Silkloop). Aucune donnée personnelle.
    await session.defaultSession.cookies.set({ url: ORIGIN, name: 'silkloop_app', value: mac ? 'mac' : 'windows',
      expirationDate: Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 3600, sameSite: 'lax', secure: ORIGIN.startsWith('https:') }).catch(() => {})
    listen()
    createWindow({ hidden: windows && process.argv.includes(AT_LOGIN) })
    createTray()
    screen.on('display-removed', keepOnScreen)
    screen.on('display-metrics-changed', keepOnScreen)
    nativeTheme.on('updated', matchTheme)
    setInterval(() => { void checkBuild() }, 60 * 1000).unref()
    // Essais automatisés (application non installée seulement) : accès aux fonctions internes.
    if (!app.isPackaged) global.silkloopTest = { checkMacRelease, newer, readState, visibleOnScreen, setUnread, getMacUpdate: () => macUpdate, contextMenu }
  })
  app.on('before-quit', () => { quitting = true })
  app.on('activate', () => { if (app.isReady()) show() }) // Mac : clic sur l'icône du Dock
  app.on('window-all-closed', () => { if (!mac) app.quit() })
}
