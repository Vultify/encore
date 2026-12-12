// Makes the web app's icons in src/renderer/web-public/icons from resources/icon.svg: the browser tab icon, and the
// icons a phone puts on its home screen. Run it again after changing the app icon: node scripts/make-web-icons.mjs
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import sharp from 'sharp'

const out = 'src/renderer/web-public/icons'
mkdirSync(out, { recursive: true })
const rounded = readFileSync('resources/icon.svg', 'utf8')
// Phones cut their own shape out of a home screen icon (iPhone rounds the corners, Android may use a circle), so
// those icons fill the whole square instead of having rounded corners of their own.
const square = Buffer.from(rounded.replace(/ rx="\d+"/, ''))

copyFileSync('resources/icon.svg', `${out}/favicon.svg`)
await sharp(square).resize(180, 180).png().toFile(`${out}/apple-touch-icon.png`)
await sharp(square).resize(512, 512).png().toFile(`${out}/maskable-512.png`)
for (const size of [192, 512]) await sharp(Buffer.from(rounded)).resize(size, size).png().toFile(`${out}/icon-${size}.png`)
