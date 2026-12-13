// Silkloop pour ordinateur (Windows et Mac) : fenêtre native qui ouvre l'application en ligne.
// Aucune donnée n'est stockée par cette coquille, hormis la session de connexion (cookies) et la taille de la fenêtre.
const {
  app, BrowserWindow, Menu, Tray, Notification, shell, nativeImage, nativeTheme, session, net, ipcMain, screen,
  systemPreferences, dialog, clipboard, powerMonitor,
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
const RELEASES = 'https://github.com/AethorisHQ/silkloop-app/releases/latest'
const RELEASES_API = 'https://api.github.com/repos/AethorisHQ/silkloop-app/releases/latest'
// Lancement discret au démarrage de Windows : la fenêtre reste dans la zone de notification.
const AT_LOGIN = '--au-demarrage'

let win = null
let tray = null
// Langue de la coquille (menus, boîtes de dialogue, notifications) : celle choisie dans Silkloop (attribut lang des pages),
// sinon celle du système. Mémorisée pour le prochain lancement.
let english = false
const tr = (fr, en) => english ? en : fr
let quitting = false

// ── Réglages de la coquille ────────────────────────────────────────────────────────────────────────────────────────
// Notifications activées ou en pause (menu de la zone de notification), zoom, message « Silkloop reste ouvert » déjà vu.
const PREFS = () => path.join(app.getPath('userData'), 'reglages.json')
const ZOOM = { min: -3, max: 3 }
let prefs = { notifications: true, trayHintShown: false, zoom: 0, downloadDir: '', language: '' }
function loadPrefs() {
  try {
    const saved = JSON.parse(fs.readFileSync(PREFS(), 'utf8'))
    const zoom = Number(saved.zoom)
    prefs = { notifications: saved.notifications !== false, trayHintShown: saved.trayHintShown === true,
      zoom: Number.isFinite(zoom) ? Math.max(ZOOM.min, Math.min(ZOOM.max, zoom)) : 0,
      downloadDir: typeof saved.downloadDir === 'string' ? saved.downloadDir : '', language: ['fr', 'en'].includes(saved.language) ? saved.language : '' }
  } catch { /* premier lancement */ }
}
function savePrefs(change) {
  prefs = { ...prefs, ...change }
  try { fs.writeFileSync(PREFS(), JSON.stringify(prefs)) } catch { /* sans gravité */ }
}

const inside = (url) => {
  try {
    const u = new URL(url)
    // Essai local (SILKLOOP_DESKTOP_ORIGIN en http://localhost…) : le site local lui-même est autorisé en http.
    if (u.protocol === 'http:') return ORIGIN.startsWith('http:') && u.host === new URL(ORIGIN).host
    return u.protocol === 'https:' && INSIDE.some((h) => u.host === h || u.host.endsWith('.' + h))
  } catch { return false }
}
// Liens ouverts hors de Silkloop : pages web et e-mails (navigateur, messagerie), numéros de téléphone (application
// d'appel de Windows ou du Mac : Lien avec Windows, Teams, FaceTime…). Aucun autre protocole n'est transmis au système.
const outside = (url) => /^(https?|mailto):/i.test(String(url)) || /^tel:\+?\d{2,20}$/i.test(String(url))
const silkloopPage = (url) => String(url || '').startsWith(ORIGIN + '/')
const alive = () => win && !win.isDestroyed()

// ── Mises à jour de la coquille ────────────────────────────────────────────────────────────────────────────────────
// Le contenu (le logiciel lui-même) vient du site : il est toujours à jour. Seule la coquille a des versions.
// Windows : electron-updater vérifie au lancement puis toutes les 4 h, télécharge en arrière-plan et installe à la fermeture.
// Mac : sans certificat Apple, l'installation automatique est impossible ; la coquille compare la dernière version publiée
// sur GitHub et affiche l'écran de mise à jour obligatoire (menu Silkloop et barre des menus y mènent aussi).
let updater = null
let macUpdate = null // { version, url } quand une version plus récente est publiée
const newer = (a, b) => {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0)
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0)
  return false
}
// Dernière version publiée. 1) Redirection de la page « latest » de GitHub (aucune limite de requêtes : plusieurs Mac
// derrière la même adresse IP restent prévenus) ; 2) sinon l'API GitHub (60 requêtes / heure / adresse IP).
const DMG_NAME = 'Silkloop.dmg' // nom stable (artifactName de package.json)
const officialDownload = (url) => /^https:\/\/github\.com\/AethorisHQ\/silkloop-app\/releases\/download\/v[\w.-]+\/[\w.-]+\.dmg$/i.test(String(url || ''))
async function latestRelease() {
  try {
    const response = await net.fetch(RELEASES, { method: 'HEAD', headers: { 'User-Agent': 'Silkloop-Desktop' }, cache: 'no-store' })
    const tag = /\/releases\/tag\/(v?[\w.-]+)$/.exec(response.url || '')?.[1]
    if (response.ok && tag) {
      const version = tag.replace(/^v/, '')
      return { version, url: 'https://github.com/AethorisHQ/silkloop-app/releases/download/v' + version + '/' + DMG_NAME }
    }
  } catch { /* essai suivant : l'API */ }
  const response = await net.fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Silkloop-Desktop' }, cache: 'no-store' })
  if (!response.ok) throw new Error('GitHub ' + response.status)
  const release = await response.json()
  if (release.draft || release.prerelease) return null
  const dmg = (release.assets || []).find((asset) => asset.name === DMG_NAME) || (release.assets || []).find((asset) => /\.dmg$/i.test(asset.name))
  return { version: String(release.tag_name || '').replace(/^v/, ''), url: dmg?.browser_download_url || release.html_url || RELEASES }
}
let notifiedVersion = ''
async function checkMacRelease(manual = false) {
  let release = null
  try { release = await latestRelease() } catch {
    if (manual) void dialog.showMessageBox(alive() ? win : undefined, { type: 'warning', message: tr('Impossible de vérifier les mises à jour', 'Unable to check for updates'), detail: tr('Vérifiez votre connexion Internet, puis réessayez.', 'Check your Internet connection, then try again.'), buttons: ['OK'] })
    return
  }
  if (release && release.version && newer(release.version, app.getVersion())) {
    const fresh = !macUpdate || macUpdate.version !== release.version
    macUpdate = release
    if (fresh) refreshMenus()
    if (manual) return askMacDownload()
    if (notifiedVersion !== release.version && Notification.isSupported()) {
      notifiedVersion = release.version
      const notification = keepNotice(new Notification({ title: tr('Nouvelle version de Silkloop disponible', 'New version of Silkloop available'), body: tr('La version ' + release.version + ' est prête. Cliquez pour la télécharger.', 'Version ' + release.version + ' is ready. Click to download it.') }))
      notification.on('click', () => shell.openExternal(release.url))
      notification.show()
    }
  } else if (manual) {
    void dialog.showMessageBox(alive() ? win : undefined, { type: 'info', message: tr('Silkloop est à jour', 'Silkloop is up to date'), detail: tr('Vous utilisez la dernière version (' + app.getVersion() + ').', 'You are using the latest version (' + app.getVersion() + ').'), buttons: ['OK'] })
  }
}
async function askMacDownload() {
  if (!macUpdate) return
  const { response } = await dialog.showMessageBox(alive() ? win : undefined, {
    type: 'info', buttons: [tr('Télécharger', 'Download'), tr('Plus tard', 'Later')], defaultId: 0, cancelId: 1,
    message: tr('Silkloop ' + macUpdate.version + ' est disponible', 'Silkloop ' + macUpdate.version + ' is available'),
    detail: tr('Vous utilisez la version ' + app.getVersion() + '. Ouvrez le fichier téléchargé, puis glissez Silkloop dans Applications pour remplacer l’ancienne version. Vos données et votre connexion sont conservées.',
      'You are using version ' + app.getVersion() + '. Open the downloaded file, then drag Silkloop into Applications to replace the old version. Your data and sign-in are kept.'),
  })
  if (response === 0) void shell.openExternal(macUpdate.url)
}
const checkUpdatesNow = async () => {
  let update = null
  try { update = await findUpdate() } catch {
    void dialog.showMessageBox(alive() ? win : undefined, { type: 'warning', message: tr('Impossible de vérifier les mises à jour', 'Unable to check for updates'), detail: tr('Vérifiez votre connexion Internet, puis réessayez.', 'Check your Internet connection, then try again.'), buttons: ['OK'] })
    return
  }
  if (update) showUpdateGate(update)
  else void dialog.showMessageBox(alive() ? win : undefined, { type: 'info', message: tr('Silkloop est à jour', 'Silkloop is up to date'), detail: tr('Vous utilisez la dernière version (' + app.getVersion() + ').', 'You are using the latest version (' + app.getVersion() + ').'), buttons: ['OK'] })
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
const gatePage = () => path.join(__dirname, 'update.html')
const loadGate = () => win.loadFile(gatePage(), { query: { version: updateGate.version, actuelle: app.getVersion(), mac: mac ? '1' : '0', lang: english ? 'en' : 'fr' } }).catch(() => {})
function showUpdateGate(update) {
  if (!alive() || !update) return
  showUpdateGateQuietly(update)
  show()
}
// Pendant l'utilisation : on n'interrompt jamais une saisie. Fenêtre cachée, réduite ou en arrière-plan : écran tout de suite.
function offerUpdate(update) {
  if (!update || updateGate) return
  if (alive() && (!win.isVisible() || win.isMinimized() || !win.isFocused())) showUpdateGateQuietly(update)
  else gateDue = update
}
function showUpdateGateQuietly(update) {
  if (!alive()) return
  updateGate = update
  gateDue = null
  clearInterval(retryTimer)
  void loadGate()
}
// L'écran de mise à jour ne se contourne pas : Précédent (menu, souris, barre), balayage ou rechargement qui ramènerait
// une page du logiciel le réaffichent aussitôt.
function keepGate() {
  if (!updateGate || !alive() || win.webContents.getURL().startsWith('file:')) return false
  void loadGate()
  return true
}
function startInstall() {
  if (!updateGate) return
  if (mac) { void startMacInstall(); return }
  if (!updater) { void shell.openExternal(RELEASES); return }
  installRequested = true
  if (updateDownloaded) { finishInstall(); return }
  updater.downloadUpdate().catch(() => { installRequested = false; sendUpdateState({ error: true }) })
}
// Téléchargement impossible (pare-feu, fichier refusé…) : l'installateur complet s'ouvre dans le navigateur.
function manualInstall() {
  if (updateGate) void shell.openExternal(RELEASES)
}
function finishInstall() {
  sendUpdateState({ ready: true })
  setTimeout(() => { quitting = true; updater.quitAndInstall(true, true) }, 600)
}
// Mac, sans certificat Apple : Silkloop télécharge lui-même le DMG officiel (progression sur l'écran de mise à jour),
// vérifie qu'il est complet, puis l'ouvre dans le Finder. Il ne reste qu'à quitter Silkloop et glisser la nouvelle
// version dans Applications. En cas d'échec : « Réessayer » ou téléchargement par le navigateur.
const macUpdateDir = () => path.join(app.getPath('temp'), 'Silkloop-mise-a-jour')
let macDownloading = false
let macFile = ''
function validDmg(file) {
  // Image disque Apple (UDIF) : bloc « koly » dans les 512 derniers octets.
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    if (size < 1024 * 1024) return false
    const tail = Buffer.alloc(512)
    fs.readSync(fd, tail, 0, 512, size - 512)
    return tail.subarray(0, 4).toString('latin1') === 'koly'
  } catch { return false } finally { if (fd !== undefined) try { fs.closeSync(fd) } catch { /* déjà fermé */ } }
}
async function downloadMacUpdate(update) {
  const url = String(update?.url || '')
  // Seul le fichier officiel du dépôt Silkloop est téléchargé (essais automatisés : serveur local accepté hors installation).
  if (!officialDownload(url) && !(!app.isPackaged && /^http:\/\/127\.0\.0\.1:\d+\//.test(url))) throw new Error('Adresse inattendue')
  const dir = macUpdateDir()
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'Silkloop-' + String(update.version).replace(/[^\w.-]/g, '') + '.dmg')
  if (validDmg(file)) return file // déjà téléchargé (bouton « Rouvrir »)
  const partial = file + '.part'
  const response = await net.fetch(url, { headers: { 'User-Agent': 'Silkloop-Desktop' }, cache: 'no-store' })
  if (!response.ok || !response.body) throw new Error('Téléchargement ' + response.status)
  const total = Number(response.headers.get('content-length')) || 0
  const out = fs.createWriteStream(partial)
  let received = 0
  let sent = -1
  try {
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.length
      if (!out.write(Buffer.from(value))) await new Promise((resolve) => out.once('drain', resolve))
      const percent = total ? Math.floor((received / total) * 100) : 0
      if (percent !== sent) { sent = percent; sendUpdateState({ percent }); if (alive()) win.setProgressBar(total ? received / total : 2) }
    }
    await new Promise((resolve, reject) => out.end((error) => error ? reject(error) : resolve()))
  } catch (error) {
    out.destroy()
    throw error
  } finally {
    if (alive()) win.setProgressBar(-1)
  }
  if ((total && received !== total) || !validDmg(partial)) { fs.rmSync(partial, { force: true }); throw new Error('Fichier incomplet') }
  fs.renameSync(partial, file)
  return file
}
async function startMacInstall() {
  if (macDownloading || !updateGate) return
  macDownloading = true
  try {
    macFile = await downloadMacUpdate(updateGate)
    const error = await shell.openPath(macFile) // monte l'image disque : fenêtre du Finder « glisser dans Applications »
    sendUpdateState(error ? { error: true } : { macReady: true })
  } catch {
    sendUpdateState({ error: true })
  } finally {
    macDownloading = false
  }
}
function cleanMacUpdates() {
  // Anciens téléchargements de mise à jour (dossier temporaire propre à Silkloop) : supprimés au lancement.
  if (mac && app.isPackaged) fs.rm(macUpdateDir(), { recursive: true, force: true }, () => {})
}
let lastCheck = 0 // dernière vérification réussie
let checking = false
async function runtimeCheck() {
  if (updateGate || checking) return
  checking = true
  try { const update = await findUpdate(); lastCheck = Date.now(); offerUpdate(update) } catch { /* hors ligne : nouvel essai plus tard */ }
  checking = false
}
// Retour du réseau, sortie de veille : nouvelle vérification (au plus une toutes les 5 minutes).
const checkSoon = () => { if (Date.now() - lastCheck > 5 * 60 * 1000) void runtimeCheck() }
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
  setInterval(() => { void runtimeCheck() }, 30 * 60 * 1000).unref()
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
let zoomRestored = false
function saveState() {
  if (!alive()) return
  // Zoom (Ctrl + molette, Ctrl + / Ctrl -, menus) : retrouvé au prochain lancement (une fois le zoom enregistré
  // réappliqué, sinon le zoom par défaut d'une page en cours d'ouverture l'écraserait).
  if (zoomRestored && silkloopPage(win.webContents.getURL())) {
    const zoom = Math.round(win.webContents.getZoomLevel() * 100) / 100
    if (zoom !== prefs.zoom) savePrefs({ zoom })
  }
  if (win.isFullScreen()) return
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
  void win.loadFile(path.join(__dirname, 'offline.html'), { query: { lang: english ? 'en' : 'fr' } })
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
  checkSoon() // lancé hors ligne : la mise à jour obligatoire est vérifiée dès le retour du réseau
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
    else if (outside(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (url.startsWith('silkloop://')) { event.preventDefault(); retryNow(); return }
    if (!inside(url)) { event.preventDefault(); if (outside(url)) void shell.openExternal(url) }
  })
  // Redirection serveur vers un site extérieur (lien de partage, redirection d'un tiers) : navigateur par défaut.
  // La connexion Google peut passer par d'autres pages google.com, qui restent dans la fenêtre.
  contents.on('will-redirect', (event) => {
    if (!event.isMainFrame) return
    const url = event.url
    let google = false
    try { const u = new URL(url); google = u.protocol === 'https:' && (u.host === 'google.com' || u.host.endsWith('.google.com')) } catch { /* adresse invalide */ }
    if (inside(url) || google) return
    event.preventDefault()
    if (/^https?:/i.test(url)) void shell.openExternal(url)
  })
  contents.on('context-menu', (_event, params) => contextMenu(contents, params))
}
function contextMenu(contents, params) {
  // Menu du clic droit : orthographe, liens, couper / copier / coller (absent par défaut dans une application Electron).
  const items = []
  const separator = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }) }
  if (params.misspelledWord) {
    for (const word of params.dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => contents.replaceMisspelling(word) })
    if (!params.dictionarySuggestions.length) items.push({ label: tr('Aucune suggestion', 'No suggestions'), enabled: false })
    items.push({ label: tr('Ajouter au dictionnaire', 'Add to dictionary'), click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) })
    separator()
  }
  if (params.linkURL && outside(params.linkURL)) {
    const phone = /^tel:/i.test(params.linkURL), mail = /^mailto:/i.test(params.linkURL)
    items.push({ label: phone ? tr('Appeler', 'Call') : mail ? tr('Écrire un e-mail', 'Write an email') : tr('Ouvrir le lien dans le navigateur', 'Open link in browser'), click: () => shell.openExternal(params.linkURL) })
    items.push({ label: phone ? tr('Copier le numéro', 'Copy number') : mail ? tr('Copier l’adresse e-mail', 'Copy email address') : tr('Copier l’adresse du lien', 'Copy link address'), click: () => clipboard.writeText(params.linkURL.replace(/^(mailto|tel):/i, '')) })
    separator()
  }
  if (params.mediaType === 'image' && params.hasImageContents) { items.push({ label: tr('Copier l’image', 'Copy image'), click: () => contents.copyImageAt(params.x, params.y) }); separator() }
  if (params.isEditable) {
    items.push({ role: 'undo', label: tr('Annuler', 'Undo'), enabled: params.editFlags.canUndo }, { role: 'redo', label: tr('Rétablir', 'Redo'), enabled: params.editFlags.canRedo })
    separator()
    items.push({ role: 'cut', label: tr('Couper', 'Cut'), enabled: params.editFlags.canCut }, { role: 'copy', label: tr('Copier', 'Copy'), enabled: params.editFlags.canCopy },
      { role: 'paste', label: tr('Coller', 'Paste'), enabled: params.editFlags.canPaste })
    separator()
    items.push({ role: 'selectAll', label: tr('Tout sélectionner', 'Select all') })
  } else if (params.selectionText.trim()) {
    items.push({ role: 'copy', label: tr('Copier', 'Copy') })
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
    // backgroundThrottling désactivé : fenêtre cachée dans la zone de notification, les nouveaux messages et la pastille
    // arrivent quand même en quelques secondes (comme Slack ou Teams), au lieu d'être retardés par la mise en veille des minuteurs.
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true, plugins: true,
      backgroundThrottling: false, preload: path.join(__dirname, 'preload.js') },
  })
  // Lancement discret au démarrage : agrandir une fenêtre cachée l'afficherait ; elle sera agrandie à la première ouverture.
  if (maximized) { if (hidden) pendingMaximize = true; else win.maximize() }
  // Écran de démarrage local, affiché aussitôt ; il reste visible jusqu'à ce que Silkloop soit prêt à s'afficher.
  win.once('ready-to-show', () => { if (!hidden) win.show() })

  const contents = win.webContents
  guardLinks(contents)
  contents.on('did-create-window', (child) => {
    guardLinks(child.webContents)
    child.webContents.on('page-title-updated', (event, title) => { event.preventDefault(); child.setTitle(!title || /^https?:/.test(title) ? 'Silkloop' : /silkloop/i.test(title) ? title : title + ' — Silkloop') })
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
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
  // Page sans barre Silkloop (connexion Google, paiement Stripe, page hors ligne du site, page d'erreur) : la fenêtre
  // n'avait plus de zone pour être déplacée et les boutons Réduire / Agrandir / Fermer recouvraient le haut de la page.
  // Une bande de 40 px, déplaçable, est ajoutée au-dessus de la page.
  contents.on('dom-ready', async () => {
    if (contents.getURL().startsWith('file:')) return
    const bar = await contents.executeJavaScript('Boolean(document.querySelector(".app-titlebar"))').catch(() => true)
    if (!bar) void contents.insertCSS('html{margin-top:40px!important;min-height:calc(100% - 40px)!important}' +
      'html::before{content:"";position:fixed;inset:0 0 auto 0;height:40px;background:#0e0f12;-webkit-app-region:drag;z-index:2147483647}').catch(() => {})
  })
  // Version chargée : relevée à chaque chargement complet de page.
  contents.on('did-finish-load', async () => {
    if (!contents.getURL().startsWith(ORIGIN)) return
    if (!zoomRestored) { contents.setZoomLevel(prefs.zoom); zoomRestored = true }
    // Langue de Silkloop (français ou anglais) : les menus de l'application la suivent.
    const lang = await contents.executeJavaScript('document.documentElement.lang').catch(() => '')
    const language = /^en/i.test(String(lang)) ? 'en' : /^fr/i.test(String(lang)) ? 'fr' : ''
    if (language && (language === 'en') !== english) { english = language === 'en'; savePrefs({ language }); refreshMenus(); dockMenu(); jumpList() }
    else if (language && language !== prefs.language) savePrefs({ language })
    staleSince = 0; loadedBuild = await onlineBuild()
  })
  contents.on('did-navigate', (_e, url) => {
    if (keepGate()) return
    fullscreenCss = ''; void applyFullscreenCss(); matchTheme()
    // Déconnexion : plus de pastille ni d'info-bulle de messages non lus.
    if (String(url).startsWith(ORIGIN + '/connexion')) setUnread(0)
  })
  // Ctrl + molette : zoom par paliers, comme dans un navigateur (un palier par cran : les pavés tactiles envoient des
  // rafales d'événements).
  let lastZoom = 0
  contents.on('zoom-changed', (_e, direction) => {
    if (Date.now() - lastZoom < 150) return
    lastZoom = Date.now()
    const level = contents.getZoomLevel() + (direction === 'in' ? 0.5 : -0.5)
    contents.setZoomLevel(Math.max(ZOOM.min, Math.min(ZOOM.max, level)))
    saveSoon()
  })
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
      return
    }
    // Zoom au clavier comme dans un navigateur, quel que soit le clavier : Ctrl + « + » (avec Maj, ou pavé numérique),
    // Ctrl + « - » (touche 6 du clavier AZERTY, ou pavé numérique), Ctrl + 0 du pavé numérique.
    if (command && !input.alt) {
      const step = input.code === 'NumpadAdd' || key === '+' ? 0.5 : input.code === 'NumpadSubtract' || key === '-' ? -0.5 : input.code === 'Numpad0' ? 0 : null
      if (step !== null) { event.preventDefault(); zoomBy(step) }
    }
  })
  // Boutons Précédent / Suivant de la souris (Windows) et balayage à trois doigts (Mac).
  win.on('app-command', (_e, command) => {
    if (command === 'browser-backward') back()
    if (command === 'browser-forward') forward()
  })
  win.on('swipe', (_e, direction) => {
    if (direction === 'left') back()
    if (direction === 'right') forward()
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
    // Windows, première fermeture : on explique que Silkloop continue de recevoir les messages (comme Discord ou Teams).
    if (windows && !prefs.trayHintShown && Notification.isSupported()) {
      savePrefs({ trayHintShown: true })
      const hint = new Notification({ title: tr('Silkloop reste ouvert', 'Silkloop stays open'), icon: ICON,
        body: tr('Vous recevrez vos messages ici. Pour quitter, faites un clic droit sur l’icône Silkloop près de l’horloge, puis « Quitter Silkloop ».', 'You will receive your messages here. To quit, right-click the Silkloop icon near the clock, then choose “Quit Silkloop”.') })
      hint.on('click', show)
      hint.show()
    }
  })
  // Tant que l'écran de mise à jour est affiché, rien ne peut ouvrir le logiciel (menus, notifications, rechargements).
  const openPage = win.loadURL.bind(win)
  win.loadURL = (url, options) => updateGate ? Promise.resolve() : openPage(url, options)
  win.on('blur', () => { if (gateDue) showUpdateGateQuietly(gateDue) })
  win.on('hide', () => { if (gateDue) showUpdateGateQuietly(gateDue) })
  // Vérification de la mise à jour obligatoire lancée en même temps que l'écran de démarrage. GitHub lent (plus de
  // 4 s) : Silkloop s'ouvre, et l'écran de mise à jour s'affichera dès la réponse (sans jamais couper une saisie).
  const check = findUpdate().then((update) => { lastCheck = Date.now(); return update }, () => null)
  const late = Symbol('late')
  const first = Promise.race([check, new Promise((resolve) => setTimeout(() => resolve(late), 4000).unref())])
  win.loadFile(path.join(__dirname, 'splash.html'), { query: { lang: english ? 'en' : 'fr' } }).finally(async () => {
    const update = await first
    if (!alive()) return
    if (update === late) void check.then(offerUpdate)
    if (update && update !== late) { if (hidden) showUpdateGateQuietly(update); else showUpdateGate(update) }
    else void win.loadURL(startRoute ? ORIGIN + startRoute : HOME)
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

let pendingMaximize = false
function show() {
  if (!alive()) createWindow()
  if (win.isMinimized()) win.restore()
  if (pendingMaximize) { pendingMaximize = false; win.maximize() }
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
// Zone de notification (Windows) : point rouge sur l'icône Silkloop tant qu'il reste des messages non lus, visible
// même quand la fenêtre est fermée (comme Discord).
let trayImages = null
function trayIcons() {
  if (trayImages) return trayImages
  const size = 32
  const plain = nativeImage.createFromPath(ICON).resize({ width: size, height: size, quality: 'best' })
  const bitmap = Buffer.from(plain.toBitmap()) // BGRA prémultiplié
  const radius = 6.5, cx = size - radius - 0.5, cy = size - radius - 0.5
  const edge = [12, 10, 8], red = [48, 59, 229]
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
    const ring = Math.max(0, Math.min(1, radius + 2 - d)) // liseré sombre qui détache le point de l'icône
    if (!ring) continue
    const dot = Math.max(0, Math.min(1, radius - d))
    const i = (y * size + x) * 4
    const alpha = bitmap[i + 3] / 255
    const out = Math.max(alpha, ring)
    for (let c = 0; c < 3; c++) {
      const base = alpha ? bitmap[i + c] / alpha : 0
      const withEdge = base * (1 - ring) + edge[c] * ring
      bitmap[i + c] = Math.round((withEdge * (1 - dot) + red[c] * dot) * out)
    }
    bitmap[i + 3] = Math.round(out * 255)
  }
  trayImages = {
    plain: nativeImage.createFromBitmap(Buffer.from(plain.toBitmap()), { width: size, height: size, scaleFactor: 2 }),
    unread: nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: 2 }),
  }
  return trayImages
}
const unreadLabel = (count) => count + tr(' message' + (count > 1 ? 's' : '') + ' non lu' + (count > 1 ? 's' : ''), ' unread message' + (count > 1 ? 's' : ''))
function setUnread(count) {
  count = Math.max(0, Math.min(999, Math.floor(count)))
  if (count === unread) return
  unread = count
  if (windows) { if (alive()) win.setOverlayIcon(count ? badge(count) : null, count ? unreadLabel(count) : '') }
  else app.setBadgeCount(count)
  if (tray) {
    tray.setToolTip(count ? 'Silkloop — ' + unreadLabel(count) : 'Silkloop')
    if (windows) tray.setImage(count ? trayIcons().unread : trayIcons().plain)
  }
}
// Appels du site : acceptés seulement depuis une page Silkloop chargée dans la fenêtre principale.
const fromSilkloop = (event) => alive() && event.sender === win.webContents && silkloopPage(event.senderFrame?.url)
const shownNotices = new Set()
// Notifications gardées en mémoire : sur Mac, une notification dont l'objet est libéré disparaît du Centre de
// notifications et son clic n'ouvre plus rien. Les 50 plus récentes sont conservées.
const liveNotices = new Set()
function keepNotice(notification) {
  liveNotices.add(notification)
  if (liveNotices.size > 50) liveNotices.delete(liveNotices.values().next().value)
  notification.once('click', () => liveNotices.delete(notification))
  return notification
}
function listen() {
  ipcMain.on('silkloop:unread', (event, count) => { if (fromSilkloop(event)) setUnread(Number(count) || 0) })
  ipcMain.on('silkloop:notify', (event, message) => {
    if (!fromSilkloop(event) || !prefs.notifications || !Notification.isSupported() || (win.isVisible() && !win.isMinimized() && win.isFocused())) return
    const title = String(message?.title || 'Silkloop').slice(0, 80)
    const body = String(message?.body || '').slice(0, 200)
    const target = String(message?.path || '')
    // Doublon (même notification déjà affichée depuis le lancement) : ignoré.
    const id = String(message?.id || '').slice(0, 200)
    if (id) { if (shownNotices.has(id)) return; shownNotices.add(id); if (shownNotices.size > 500) shownNotices.delete(shownNotices.values().next().value) }
    // Mac : l'icône de l'application figure déjà dans la notification ; Windows : logo Silkloop.
    const notification = keepNotice(new Notification({ title, body, silent: false, ...(windows ? { icon: ICON } : {}) }))
    notification.on('click', () => { show(); if (target.startsWith('/') && !target.startsWith('//')) void win.loadURL(ORIGIN + target) })
    notification.show()
    if (mac) app.dock?.bounce('informational') // un seul rebond discret
    else win.flashFrame(true)
  })
  const fromUpdateScreen = (event) => {
    const url = String(event.senderFrame?.url || '')
    return alive() && event.sender === win.webContents && url.startsWith('file:') && url.includes('update.html')
  }
  ipcMain.on('silkloop:update-start', (event) => { if (fromUpdateScreen(event)) startInstall() })
  // Mac : « Quitter Silkloop » (pour remplacer l'application dans Applications) et téléchargement par le navigateur.
  ipcMain.on('silkloop:update-action', (event, action) => {
    if (!fromUpdateScreen(event) || !updateGate) return
    if (action === 'quit') quit()
    else if (action === 'browser') void shell.openExternal(officialDownload(updateGate.url) ? updateGate.url : RELEASES)
  })
  ipcMain.on('silkloop:update-manual', (event) => {
    const url = String(event.senderFrame?.url || '')
    if (!alive() || event.sender !== win.webContents || !url.startsWith('file:') || !url.includes('update.html')) return
    manualInstall()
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
      type: 'warning', buttons: [tr('Ouvrir les Réglages', 'Open Settings'), tr('Annuler', 'Cancel')], defaultId: 0, cancelId: 1,
      message: kind === 'camera' ? tr('Silkloop n’a pas accès à la caméra', 'Silkloop cannot access the camera') : tr('Silkloop n’a pas accès au micro', 'Silkloop cannot access the microphone'),
      detail: tr('Autorisez Silkloop dans Réglages Système › Confidentialité et sécurité › ' + (kind === 'camera' ? 'Caméra' : 'Micro') + ', puis réessayez.',
        'Allow Silkloop in System Settings › Privacy & Security › ' + (kind === 'camera' ? 'Camera' : 'Microphone') + ', then try again.'),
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
  // Vérifications silencieuses (navigator.permissions, Notification.permission) : mêmes règles que les demandes.
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => {
    const own = requestingOrigin === ORIGIN || silkloopPage(requestingOrigin)
    if (['notifications', 'media', 'geolocation', 'midi', 'midiSysex', 'hid', 'serial', 'usb'].includes(permission)) return own && ['notifications', 'media'].includes(permission)
    return true
  })
}

// ── Connexion conservée ────────────────────────────────────────────────────────────────────────────────────────────
// Un navigateur oublie les cookies de session à sa fermeture : sans « Se souvenir de moi » (ou après une connexion
// Google, qui ne propose pas la case), chaque redémarrage du PC déconnectait Silkloop, et le lancement discret au
// démarrage de Windows ne recevait plus aucun message. Comme Slack ou Teams, l'application de bureau garde la connexion
// 30 jours (durée de « Se souvenir de moi ») : seuls les cookies de connexion Supabase du site Silkloop sont concernés.
// « Se déconnecter » les supprime toujours (suppression non interceptée).
const KEEP_SIGNED_IN = 30 * 24 * 3600
const authCookie = (cookie) => /^sb-[\w-]+-auth-token(\.\d+)?$/.test(cookie.name)
function keepSignedIn() {
  const host = new URL(ORIGIN).hostname
  session.defaultSession.cookies.on('changed', (_event, cookie, _cause, removed) => {
    if (removed || !cookie.session || !authCookie(cookie) || !cookie.hostOnly || cookie.domain !== host) return
    void session.defaultSession.cookies.set({
      url: ORIGIN + (cookie.path || '/'), name: cookie.name, value: cookie.value, path: cookie.path || '/',
      secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite,
      expirationDate: Math.floor(Date.now() / 1000) + KEEP_SIGNED_IN,
    }).then(() => session.defaultSession.cookies.flushStore()).catch(() => {})
  })
}

// ── Téléchargements ────────────────────────────────────────────────────────────────────────────────────────────────
// Progression sur l'icône (barre des tâches / Dock) ; fichier terminé : pile Téléchargements du Dock (Mac), notification
// si Silkloop n'est pas au premier plan (un clic montre le fichier).
function downloads() {
  session.defaultSession.on('will-download', (_event, item) => {
    // Boîte « Enregistrer sous » : dossier Téléchargements la première fois, puis le dernier dossier choisi (comme un
    // navigateur), nom proposé par Silkloop (facture-F2026-0001.pdf…) et type de fichier indiqué.
    const name = item.getFilename()
    let folder = prefs.downloadDir
    try { if (!folder || !fs.statSync(folder).isDirectory()) folder = app.getPath('downloads') } catch { folder = app.getPath('downloads') }
    const extension = path.extname(name).slice(1).toLowerCase()
    const kinds = { pdf: tr('Document PDF', 'PDF document'), xlsx: tr('Classeur Excel', 'Excel workbook'), csv: tr('Fichier CSV', 'CSV file'), txt: tr('Fichier texte', 'Text file'), zip: tr('Archive ZIP', 'ZIP archive'), json: tr('Fichier JSON', 'JSON file') }
    item.setSaveDialogOptions({ title: tr('Enregistrer le fichier', 'Save file'), defaultPath: path.join(folder, name),
      filters: extension ? [{ name: kinds[extension] || extension.toUpperCase(), extensions: [extension] }, { name: tr('Tous les fichiers', 'All files'), extensions: ['*'] }] : [] })
    item.on('updated', () => {
      const total = item.getTotalBytes()
      if (alive()) win.setProgressBar(total ? item.getReceivedBytes() / total : 2)
    })
    item.once('done', (_e, state) => {
      if (alive()) win.setProgressBar(-1)
      if (state !== 'completed') return
      const file = item.getSavePath()
      if (path.dirname(file) !== prefs.downloadDir) savePrefs({ downloadDir: path.dirname(file) })
      if (mac) app.dock?.downloadFinished(file)
      if (alive() && win.isFocused()) return
      if (Notification.isSupported()) {
        const notification = keepNotice(new Notification({ title: tr('Téléchargement terminé', 'Download complete'), body: path.basename(file), ...(windows ? { icon: ICON } : {}) }))
        notification.on('click', () => shell.showItemInFolder(file))
        notification.show()
      }
    })
  })
}

// ── Menus ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const places = () => [
  [tr('Tableau de bord', 'Dashboard'), '/tableau-de-bord'], ['Connect', '/connect'], [tr('Planning', 'Schedule'), '/planning'], [tr('Pointage', 'Time clock'), '/pointage'], [tr('Tâches', 'Tasks'), '/taches'],
]
const back = () => alive() && !updateGate && win.webContents.navigationHistory.goBack()
const forward = () => alive() && !updateGate && win.webContents.navigationHistory.goForward()
const reload = () => alive() && win.webContents.reload()
// Zoom au clavier et par les menus : mêmes paliers et mêmes limites que Ctrl + molette, enregistré aussitôt (un arrêt
// de Windows sans fermeture de la fenêtre ne le perd plus).
function zoomBy(step) {
  const target = BrowserWindow.getFocusedWindow() || (alive() ? win : null)
  if (!target) return
  const contents = target.webContents
  contents.setZoomLevel(step === 0 ? 0 : Math.max(ZOOM.min, Math.min(ZOOM.max, contents.getZoomLevel() + step)))
  if (target === win) saveSoon()
}
const printPage = () => { const target = BrowserWindow.getFocusedWindow() || (alive() ? win : null); target?.webContents.executeJavaScript('window.print()', true).catch(() => {}) }
const hardReload = () => alive() && win.webContents.reloadIgnoringCache()
// Mac : la mise à jour étant obligatoire, l'élément de menu ouvre l'écran de mise à jour (téléchargement vérifié du
// DMG officiel), et non plus l'ancienne boîte « Télécharger / Plus tard » qui permettait de la repousser.
const updateItem = () => mac && macUpdate
  ? { label: tr('Mettre à jour Silkloop ', 'Update Silkloop to ') + macUpdate.version + '…', click: () => showUpdateGate(macUpdate) }
  : { label: tr('Rechercher les mises à jour…', 'Check for updates…'), click: checkUpdatesNow }

function macMenu() {
  // Menus macOS complets, en français, raccourcis Cmd habituels.
  return Menu.buildFromTemplate([
    { label: 'Silkloop', submenu: [
      { role: 'about', label: tr('À propos de Silkloop', 'About Silkloop') },
      updateItem(),
      { type: 'separator' },
      { label: tr('Réglages…', 'Settings…'), accelerator: 'Cmd+,', click: go('/parametres') },
      { type: 'separator' },
      { role: 'services', label: 'Services' },
      { type: 'separator' },
      { role: 'hide', label: tr('Masquer Silkloop', 'Hide Silkloop') },
      { role: 'hideOthers', label: tr('Masquer les autres', 'Hide others') },
      { role: 'unhide', label: tr('Tout afficher', 'Show all') },
      { type: 'separator' },
      { label: tr('Quitter Silkloop', 'Quit Silkloop'), accelerator: 'Cmd+Q', click: quit },
    ] },
    { label: tr('Fichier', 'File'), submenu: [
      { label: tr('Fermer la fenêtre', 'Close window'), accelerator: 'Cmd+W', click: () => BrowserWindow.getFocusedWindow()?.close() },
      { type: 'separator' },
      { label: tr('Imprimer…', 'Print…'), accelerator: 'Cmd+P', click: printPage },
    ] },
    { label: tr('Édition', 'Edit'), submenu: [
      { role: 'undo', label: tr('Annuler', 'Undo') }, { role: 'redo', label: tr('Rétablir', 'Redo') }, { type: 'separator' },
      { role: 'cut', label: tr('Couper', 'Cut') }, { role: 'copy', label: tr('Copier', 'Copy') }, { role: 'paste', label: tr('Coller', 'Paste') },
      { role: 'pasteAndMatchStyle', label: tr('Coller et adapter le style', 'Paste and match style') }, { role: 'delete', label: tr('Supprimer', 'Delete') },
      { role: 'selectAll', label: tr('Tout sélectionner', 'Select all') }, { type: 'separator' },
      { label: tr('Parole', 'Speech'), submenu: [{ role: 'startSpeaking', label: tr('Commencer la lecture', 'Start speaking') }, { role: 'stopSpeaking', label: tr('Arrêter la lecture', 'Stop speaking') }] },
    ] },
    { label: tr('Présentation', 'View'), submenu: [
      { label: tr('Recharger la page', 'Reload page'), accelerator: 'Cmd+R', registerAccelerator: false, click: reload },
      { label: tr('Recharger sans cache', 'Hard reload'), accelerator: 'Shift+Cmd+R', registerAccelerator: false, click: hardReload },
      { type: 'separator' },
      { label: tr('Taille réelle', 'Actual size'), accelerator: 'Cmd+0', click: () => zoomBy(0) }, { label: tr('Agrandir', 'Zoom in'), accelerator: 'Cmd+=', click: () => zoomBy(0.5) },
      { label: tr('Réduire', 'Zoom out'), accelerator: 'Cmd+-', click: () => zoomBy(-0.5) },
      { type: 'separator' },
      { role: 'togglefullscreen', label: tr('Activer/désactiver le mode plein écran', 'Toggle full screen') },
    ] },
    { label: tr('Aller', 'Go'), submenu: [
      { label: tr('Précédent', 'Back'), accelerator: 'Cmd+[', click: back },
      { label: tr('Suivant', 'Forward'), accelerator: 'Cmd+]', click: forward },
      { type: 'separator' },
      ...places().map(([label, route], index) => ({ label, accelerator: 'Cmd+' + (index + 1), click: go(route) })),
    ] },
    { role: 'window', label: tr('Fenêtre', 'Window'), submenu: [
      { role: 'minimize', label: tr('Placer dans le Dock', 'Minimize') }, { role: 'zoom', label: 'Zoom' }, { type: 'separator' },
      // Fenêtre fermée (Cmd+W) : elle n'apparaît plus dans la liste de macOS ; ce choix la rouvre.
      { label: tr('Fenêtre principale de Silkloop', 'Silkloop main window'), click: show },
      { role: 'front', label: tr('Tout ramener au premier plan', 'Bring all to front') },
    ] },
    { role: 'help', label: tr('Aide', 'Help'), submenu: [
      { label: tr('Assistance Silkloop', 'Silkloop support'), click: go('/assistance') },
      { label: tr('Page de téléchargement de Silkloop', 'Silkloop download page'), click: () => shell.openExternal(RELEASES) },
    ] },
  ])
}

function windowsMenu() {
  // Menu natif (barre masquée, Alt l'affiche) : navigation, édition, zoom, plein écran.
  return Menu.buildFromTemplate([
    { label: 'Silkloop', submenu: [
      ...places().map(([label, route], index) => ({ label, accelerator: 'Ctrl+' + (index + 1), click: go(route) })),
      { label: tr('Paramètres', 'Settings'), accelerator: 'Ctrl+,', click: go('/parametres') },
      { type: 'separator' },
      { label: tr('Recharger', 'Reload'), accelerator: 'F5', registerAccelerator: false, click: reload },
      { label: tr('Recharger sans cache', 'Hard reload'), accelerator: 'Ctrl+Shift+R', registerAccelerator: false, click: hardReload },
      { type: 'separator' },
      // Ctrl+P : rien ne se passait (Electron n'a pas l'impression du navigateur). Imprime la page affichée ; dans
      // l'aperçu d'une facture, le lecteur PDF imprime le document lui-même.
      { label: tr('Imprimer…', 'Print…'), accelerator: 'Ctrl+P', click: printPage },
      { label: tr('Fermer la fenêtre', 'Close window'), accelerator: 'Ctrl+W', click: () => BrowserWindow.getFocusedWindow()?.close() },
      { label: tr('Quitter Silkloop', 'Quit Silkloop'), accelerator: 'Ctrl+Q', click: quit },
    ] },
    { label: tr('Édition', 'Edit'), submenu: [
      { role: 'undo', label: tr('Annuler', 'Undo') }, { role: 'redo', label: tr('Rétablir', 'Redo') }, { type: 'separator' },
      { role: 'cut', label: tr('Couper', 'Cut') }, { role: 'copy', label: tr('Copier', 'Copy') }, { role: 'paste', label: tr('Coller', 'Paste') },
      { role: 'selectAll', label: tr('Tout sélectionner', 'Select all') },
    ] },
    { label: tr('Affichage', 'View'), submenu: [
      { label: tr('Précédent', 'Back'), accelerator: 'Alt+Left', click: back },
      { label: tr('Suivant', 'Forward'), accelerator: 'Alt+Right', click: forward },
      { label: tr('Accueil', 'Home'), accelerator: 'Alt+Home', click: go('/tableau-de-bord') },
      { type: 'separator' },
      { label: tr('Zoom avant', 'Zoom in'), accelerator: 'Ctrl+=', click: () => zoomBy(0.5) }, { label: tr('Zoom arrière', 'Zoom out'), accelerator: 'Ctrl+-', click: () => zoomBy(-0.5) },
      { label: tr('Taille réelle', 'Actual size'), accelerator: 'Ctrl+0', click: () => zoomBy(0) }, { type: 'separator' },
      { role: 'togglefullscreen', label: tr('Plein écran', 'Full screen'), accelerator: 'F11' },
    ] },
    { label: tr('Aide', 'Help'), submenu: [
      { label: tr('Assistance Silkloop', 'Silkloop support'), click: go('/assistance') },
      updateItem(),
      { label: 'Version ' + app.getVersion(), enabled: false },
    ] },
  ])
}

// Liste de raccourcis Windows (clic droit sur Silkloop dans la barre des tâches ou le menu Démarrer) : accès direct
// au planning, au pointage, aux messages… comme Teams ou Outlook. Seules les pages de cette liste sont acceptées.
const OPEN = '--ouvrir='
const routeFromArgs = (argv) => {
  const route = (argv || []).find((arg) => String(arg).startsWith(OPEN))?.slice(OPEN.length) || ''
  return places().some(([, known]) => known === route) ? route : ''
}
const startRoute = routeFromArgs(process.argv)
function jumpList() {
  if (!windows || !app.isPackaged) return
  try {
    app.setUserTasks(places().map(([label, route]) => ({ program: process.execPath, arguments: OPEN + route, title: label,
      description: tr('Ouvrir ' + label + ' dans Silkloop', 'Open ' + label + ' in Silkloop'), iconPath: process.execPath, iconIndex: 0 })))
  } catch { /* liste de raccourcis indisponible : sans gravité */ }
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
    { label: tr('Ouvrir Silkloop', 'Open Silkloop'), click: show },
    { type: 'separator' },
    ...places().filter(([, route]) => route !== '/taches').map(([label, route]) => ({ label, click: go(route) })),
    { label: tr('Recharger Silkloop', 'Reload Silkloop'), click: () => { show(); hardReload() } },
    { type: 'separator' },
    ...(mac && macUpdate ? [updateItem(), { type: 'separator' }] : []),
    // Pause des notifications (réunion, rendez-vous client) : la pastille des non-lus reste à jour.
    { label: 'Notifications', type: 'checkbox', checked: prefs.notifications, click: (item) => { savePrefs({ notifications: item.checked }); refreshMenus() } },
    { label: mac ? tr('Ouvrir à l’ouverture de session', 'Open at login') : tr('Lancer au démarrage de l’ordinateur', 'Start with Windows'), type: 'checkbox', checked: login.checked,
      click: (item) => login.set(item.checked) },
    ...(windows ? [{ label: tr('Rechercher les mises à jour…', 'Check for updates…'), click: () => { show(); void checkUpdatesNow() } }] : []),
    { type: 'separator' },
    { label: tr('Quitter Silkloop', 'Quit Silkloop'), click: quit },
  ])
}
function createTray() {
  // Mac : image « template » noire sur transparent (macOS l'adapte au mode clair / sombre de la barre des menus).
  const image = mac
    ? nativeImage.createFromPath(path.join(__dirname, 'build', 'trayTemplate.png'))
    : nativeImage.createFromPath(ICON).resize({ width: 16, height: 16, quality: 'best' })
  if (mac) image.setTemplateImage(true)
  tray = new Tray(windows ? (unread ? trayIcons().unread : trayIcons().plain) : image)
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
  app.dock.setMenu(Menu.buildFromTemplate(places().map(([label, route]) => ({ label, click: go(route) }))))
}

// Essais automatisés (application non installée seulement) : dossier de données séparé, jamais celui de l'application
// installée (sinon l'instance unique réveillerait la vraie fenêtre Silkloop de l'utilisateur).
if (!app.isPackaged && process.env.SILKLOOP_DESKTOP_USER_DATA) app.setPath('userData', path.resolve(process.env.SILKLOOP_DESKTOP_USER_DATA))
for (const arg of process.argv) if (!app.isPackaged && arg.startsWith('--user-data-dir=')) app.setPath('userData', path.resolve(arg.slice(16)))

// ── Démarrage ──────────────────────────────────────────────────────────────────────────────────────────────────────
if (!app.requestSingleInstanceLock()) app.quit()
else {
  // Clic sur une tâche de la liste de raccourcis (clic droit sur Silkloop dans la barre des tâches) alors que Silkloop
  // est déjà ouvert : la page demandée s'ouvre dans la fenêtre existante.
  app.on('second-instance', (_event, argv) => {
    const route = routeFromArgs(argv)
    if (route) go(route)(); else show()
  })
  // Identité Windows (barre des tâches, notifications, menu Démarrer). Les lancements de développement ou de test
  // (electron.exe non empaqueté) prennent une identité distincte : sinon Windows rattache Silkloop installé au
  // raccourci « Electron » que crée le moteur de développement, et l'app s'affiche « Electron » chez l'utilisateur.
  if (windows) app.setAppUserModelId(app.isPackaged ? 'app.silkloop.desktop' : 'app.silkloop.desktop.dev')
  if (mac) app.setAboutPanelOptions({ applicationName: 'Silkloop', applicationVersion: app.getVersion(), copyright: '© ' + new Date().getFullYear() + ' Aethoris — éditeur de Silkloop',
    credits: 'Le logiciel de gestion tout-en-un des entreprises.' })
  app.whenReady().then(async () => {
    loadPrefs()
    english = prefs.language ? prefs.language === 'en' : !/^fr/i.test(app.getPreferredSystemLanguages?.()[0] || app.getLocale())
    // Ouverture plus rapide : connexion au site préparée pendant l'affichage de l'écran de démarrage.
    session.defaultSession.preconnect({ url: ORIGIN, numSockets: 2 })
    startUpdates()
    cleanMacUpdates()
    // Agent utilisateur sans « Electron » : la connexion Google refuse les navigateurs intégrés reconnus comme tels.
    const ua = session.defaultSession.getUserAgent().replace(/\sElectron\/\S+/, '').replace(/\ssilkloop(-desktop)?\/\S+/i, '')
    session.defaultSession.setUserAgent(ua)
    permissions()
    keepSignedIn()
    downloads()
    refreshMenus()
    dockMenu()
    jumpList()
    // Signale au site qu'il s'affiche dans l'application (barre de titre Silkloop). Aucune donnée personnelle.
    await session.defaultSession.cookies.set({ url: ORIGIN, name: 'silkloop_app', value: mac ? 'mac' : 'windows',
      expirationDate: Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 3600, sameSite: 'lax', secure: ORIGIN.startsWith('https:') }).catch(() => {})
    listen()
    createWindow({ hidden: windows && process.argv.includes(AT_LOGIN) })
    createTray()
    screen.on('display-removed', keepOnScreen)
    screen.on('display-metrics-changed', keepOnScreen)
    nativeTheme.on('updated', matchTheme)
    // Sortie de veille : mise à jour obligatoire, version en ligne et page hors ligne vérifiées aussitôt.
    powerMonitor.on('resume', () => {
      setTimeout(() => {
        checkSoon(); void checkBuild()
        if (alive() && win.webContents.getURL().includes('offline.html')) retryNow()
      }, 3000).unref()
    })
    setInterval(() => { void checkBuild() }, 60 * 1000).unref()
    // Essais automatisés (application non installée seulement) : accès aux fonctions internes.
    if (!app.isPackaged) global.silkloopTest = { checkMacRelease, latestRelease, downloadMacUpdate, validDmg, officialDownload, newer, readState, visibleOnScreen, setUnread, getMacUpdate: () => macUpdate, contextMenu,
      runtimeCheck, offerUpdate, getPrefs: () => prefs, getTray: () => tray, trayIcons, getUnread: () => unread }
  })
  app.on('before-quit', () => { quitting = true })
  app.on('activate', () => { if (app.isReady()) show() }) // Mac : clic sur l'icône du Dock
  app.on('window-all-closed', () => { if (!mac) app.quit() })
}
