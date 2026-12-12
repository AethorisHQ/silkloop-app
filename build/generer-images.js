// Fabrique les images macOS à partir de build/icon.png (aucun outil payant) :
//   build/icon.icns                  icône d'application (pavé arrondi façon macOS, 16 à 1024 px, PNG intégrés)
//   build/trayTemplate.png (+ @2x)   icône de barre des menus « template » (noir sur transparent, suit le mode sombre)
//   build/background.png (+ @2x)     fond de la fenêtre du DMG (540 × 380)
// Lancement (une fois, depuis la racine du projet qui contient sharp) : node desktop/build/generer-images.js
// Les fichiers produits sont versionnés : la CI n'a pas besoin de les refaire.
const path = require('node:path')
const fs = require('node:fs')
const sharp = require('sharp')

const dir = __dirname
const source = path.join(dir, 'icon.png')
// Le logo est dessiné dans le carré intérieur noir de l'icône (64 → 447 px sur 512).
const inner = { left: 64, top: 64, width: 384, height: 384 }

async function tile(size) {
  // Grille d'icône macOS : pavé de 824 px dans 1024 px, rayon ≈ 22,5 %.
  const k = size / 1024, body = 824 * k, offset = 100 * k, radius = 185 * k
  const logo = await sharp(source).extract(inner).resize(Math.round(body), Math.round(body), { kernel: 'lanczos3' }).png().toBuffer()
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <rect x="${offset}" y="${offset}" width="${body}" height="${body}" rx="${radius}" fill="#fff"/></svg>`)
  const base = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <defs><radialGradient id="g" cx="50%" cy="30%" r="80%"><stop offset="0" stop-color="#17181c"/><stop offset="1" stop-color="#020203"/></radialGradient></defs>
    <rect x="${offset}" y="${offset}" width="${body}" height="${body}" rx="${radius}" fill="url(#g)"/></svg>`)
  const finish = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".34"/><stop offset=".5" stop-color="#fff" stop-opacity=".08"/><stop offset="1" stop-color="#fff" stop-opacity=".16"/></linearGradient></defs>
    <rect x="${offset + 1.5 * k}" y="${offset + 1.5 * k}" width="${body - 3 * k}" height="${body - 3 * k}" rx="${radius - 1.5 * k}" fill="none" stroke="url(#s)" stroke-width="${Math.max(1, 3 * k)}"/></svg>`)
  const composed = await sharp(base).composite([
    { input: logo, left: Math.round(offset), top: Math.round(offset), blend: 'screen' },
    { input: finish },
  ]).png().toBuffer()
  return sharp(composed).composite([{ input: mask, blend: 'dest-in' }]).png({ compressionLevel: 9 }).toBuffer()
}

async function icns() {
  // Types ICNS contenant directement du PNG (macOS 10.7+).
  const entries = [['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024],
    ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]]
  const cache = new Map()
  const chunks = []
  for (const [type, size] of entries) {
    if (!cache.has(size)) cache.set(size, await tile(size))
    const png = cache.get(size)
    const header = Buffer.alloc(8)
    header.write(type, 0, 'ascii'); header.writeUInt32BE(png.length + 8, 4)
    chunks.push(header, png)
  }
  const body = Buffer.concat(chunks)
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'ascii'); head.writeUInt32BE(body.length + 8, 4)
  fs.writeFileSync(path.join(dir, 'icon.icns'), Buffer.concat([head, body]))
  fs.writeFileSync(path.join(dir, 'icon-mac.png'), cache.get(1024))
}

async function trayTemplate() {
  // Le ruban « S » du logo redessiné en trait net (une lueur ne se lit pas à 18 px) : noir pur sur transparent.
  const svg = (size) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 36 36">
    <g transform="translate(5 0) skewX(-18)" fill="none" stroke="#000" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M 29 8 L 16 8 C 9.5 8 9.5 18 16 18 L 22 18 C 28.5 18 28.5 28 22 28 L 7 28"/></g></svg>`)
  for (const [name, size] of [['trayTemplate.png', 18], ['trayTemplate@2x.png', 36]]) {
    await sharp(svg(size)).png({ compressionLevel: 9 }).toFile(path.join(dir, name))
  }
}

async function dmgBackground() {
  for (const [name, scale] of [['background.png', 1], ['background@2x.png', 2]]) {
    const w = 540 * scale, h = 380 * scale
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 540 380">
      <defs>
        <radialGradient id="bg" cx="50%" cy="0%" r="95%"><stop offset="0" stop-color="#1c1d22"/><stop offset=".55" stop-color="#0d0e11"/><stop offset="1" stop-color="#060608"/></radialGradient>
        <linearGradient id="shelf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8b8f98"/><stop offset="1" stop-color="#73777f"/></linearGradient>
        <linearGradient id="silver" gradientUnits="userSpaceOnUse" x1="214" y1="0" x2="326" y2="0"><stop offset="0" stop-color="#8d939e"/><stop offset="1" stop-color="#e6e8ec"/></linearGradient>
      </defs>
      <rect width="540" height="380" fill="url(#bg)"/>
      <rect x="0" y="0" width="540" height="1" fill="#ffffff" opacity=".08"/>
      <text x="270" y="64" text-anchor="middle" font-family="Manrope, 'Helvetica Neue', 'Segoe UI', Arial, sans-serif" font-size="21" font-weight="700" fill="#eef0f4" letter-spacing=".3">Installer Silkloop</text>
      <text x="270" y="92" text-anchor="middle" font-family="Manrope, 'Helvetica Neue', 'Segoe UI', Arial, sans-serif" font-size="13" font-weight="500" fill="#9a9ea7">Glissez l’icône Silkloop sur le dossier Applications.</text>
      <!-- Pastilles gris argent sous les noms des icônes : les noms (noirs en mode clair, blancs en mode sombre) restent lisibles. -->
      <rect x="84" y="248" width="112" height="24" rx="12" fill="url(#shelf)"/>
      <rect x="344" y="248" width="112" height="24" rx="12" fill="url(#shelf)"/>
      <path d="M 214 196 L 324 196" stroke="url(#silver)" stroke-width="2.5" stroke-linecap="round" fill="none"/>
      <path d="M 314 186 L 326 196 L 314 206" stroke="#e6e8ec" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
      <text x="270" y="348" text-anchor="middle" font-family="Manrope, 'Helvetica Neue', 'Segoe UI', Arial, sans-serif" font-size="11" font-weight="500" fill="#6c707a">Premier lancement : Réglages Système › Confidentialité et sécurité › Ouvrir quand même.</text>
    </svg>`
    await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(path.join(dir, name))
  }
}

;(async () => {
  await icns()
  await trayTemplate()
  await dmgBackground()
  console.log('Images macOS générées dans', dir)
})().catch((error) => { console.error(error); process.exit(1) })
