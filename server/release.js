import { readdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { staticFile, vendor } from './static.js'

const PUBLIC_ROOT = new URL('../public/', import.meta.url)
const PKG = new URL('../package.json', import.meta.url)

const sha256 = data => createHash('sha256').update(data).digest('hex')

// Player resources only: walk the public tree, keeping the admin build out.
// The index page is indexed under its navigation path "/".
async function walk(dir, prefix = '') {
  const files = []
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) {
      if (entry.name === 'admin') continue
      files.push(...await walk(new URL(entry.name + '/', dir), prefix + entry.name + '/'))
    } else {
      files.push('/' + prefix + entry.name)
    }
  }
  return files.map(path => path === '/index.html' ? '/' : path)
}

// Static-only import graph: the lobby must not prefetch the 3D engine, full
// voice packs or admin pages, so dynamic import() is deliberately ignored.
function staticImports(text, base) {
  const specs = []
  for (const match of text.matchAll(/(?:from\s+|export\s+(?:\*|\{[^}]*\})\s*from\s+|^import\s+)[^'"]*['"]([^'"]+)['"]/gm)) {
    specs.push(match[1])
  }
  return specs
    .filter(spec => /^[./]/.test(spec))
    .map(spec => spec.startsWith('/') ? spec : posix.normalize(posix.join(posix.dirname(base), spec)))
}

function cssImports(text) {
  return [...text.matchAll(/@import\s+(?:url\(\s*)?['"]([^'"]+)['"]/g)].map(m => m[1])
}

function htmlRefs(text) {
  const refs = []
  for (const match of text.matchAll(/(?:src|href)="(\/[^"]+)"/g)) refs.push(match[1])
  return refs.filter(path => staticFile(path))
}

export function createRelease({ version, enumerate, read } = {}) {
  let cached
  let versionPromise

  // Dependencies are injectable so tests can verify revision sensitivity on a
  // virtual tree; production reads the real public mapping.
  const listFiles = enumerate ?? (async () =>
    [...new Set([...await walk(PUBLIC_ROOT), ...vendor.keys()])].sort())
  const readBytes = read ?? (path => readFile(staticFile(path)))

  const displayVersion = () => {
    versionPromise ??= version
      ? Promise.resolve(version)
      : readFile(PKG).then(b => JSON.parse(b).version)
    return versionPromise
  }

  async function build() {
    const paths = await listFiles()
    const bootstrap = await bootstrapFiles(paths)
    const files = []
    for (const path of paths) {
      const buf = await readBytes(path)
      files.push({ path, size: buf.length, sha256: sha256(buf), bootstrap: bootstrap.has(path) })
    }
    const release = { version: await displayVersion(), files }
    release.revision = sha256(release.version + '\n' +
      files.map(f => `${f.path} ${f.sha256}${f.bootstrap ? ' +' : ''}`).join('\n')).slice(0, 32)
    return release
  }

  // Minimal cold-start set: the page, its static import closure, the styles and
  // icons it declares, plus the manifest. Everything else follows real requests.
  async function bootstrapFiles(allPaths) {
    const known = new Set(allPaths)
    const seen = new Set()
    const queue = ['/', '/app.js', '/manifest.webmanifest', '/favicon.ico',
      '/art/icon-192.png', '/art/icon-maskable-192.png']
    while (queue.length) {
      const path = queue.pop()
      if (seen.has(path) || !known.has(path)) continue
      seen.add(path)
      const text = await readBytes(path).then(b => b.toString('utf8')).catch(() => null)
      if (!text) continue
      if (path.endsWith('.css')) queue.push(...cssImports(text))
      else if (path.endsWith('.html') || path === '/') queue.push(...htmlRefs(text))
      else queue.push(...staticImports(text, path))
    }
    return seen
  }

  async function index() {
    // A rejected build must not stay cached: clear the slot so the next
    // caller rebuilds once the filesystem recovers.
    cached ??= build().catch(error => { cached = null; throw error })
    return cached
  }

  return {
    index,
    version: displayVersion,
    invalidate: () => { cached = null; versionPromise = null },
    payload: async () => {
      const { revision } = await index()
      const body = Buffer.from(JSON.stringify(await index()))
      return { revision, body }
    },
  }
}
