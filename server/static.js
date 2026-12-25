import { existsSync } from 'node:fs'
import { extname } from 'node:path'

// The image includes only compiled UI files. A local build stays out of public/.
const adminRoot = existsSync(new URL('../public/admin/index.html', import.meta.url))
  ? new URL('../public/admin/', import.meta.url)
  : new URL('../admin-web/dist/', import.meta.url)

export const vendor = new Map([
  ['/vendor/three.module.js', 'three/build/three.module.js'],
  ['/vendor/three.core.js', 'three/build/three.core.js'],
  ['/vendor/RoundedBoxGeometry.js', 'three/examples/jsm/geometries/RoundedBoxGeometry.js'],
  ['/vendor/qrcode.js', 'qrcode-generator/qrcode.js'],
])

export const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
}

export const textTypes = new Set(['.html', '.css', '.js', '.mjs', '.json', '.webmanifest', '.svg'])

export { adminRoot }

// Only serve the public tree and the specific vendor files consumed by the client.
export function staticFile(url) {
  const path = decodeURIComponent(url.split('?')[0])
  if (path === '/') return new URL('../public/index.html', import.meta.url)
  if (path === '/admin/') return new URL('index.html', adminRoot)
  if (vendor.has(path)) return new URL('../node_modules/' + vendor.get(path), import.meta.url)
  if (/^\/(?:[\p{L}\d_-][\p{L}\d_.-]*\/)*[\p{L}\d_-][\p{L}\d_.-]*$/u.test(path) &&
      Object.hasOwn(mime, extname(path))) {
    if (path.startsWith('/admin/')) return new URL(path.slice(7), adminRoot)
    return new URL('../public' + path, import.meta.url)
  }
}
