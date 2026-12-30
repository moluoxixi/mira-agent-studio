import { readFileSync, realpathSync, statSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { asObject, Failure, parseObject } from '../modules/core/public.ts'

// Only fingerprinted outputs of this installation's Vite build may be cached.
function buildAssets(web: string): ReadonlySet<string> {
  try {
    const manifest = join(realpathSync(web), '.vite/manifest.json')
    if (!statSync(manifest).isFile() || realpathSync(manifest) !== manifest) return new Set()
    const files = new Set<string>()
    for (const chunk of Object.values(parseObject(readFileSync(manifest)))) {
      const { file, css = [] } = asObject(chunk)
      if (typeof file !== 'string' || !Array.isArray(css)) return new Set()
      for (const name of [file, ...css])
        if (typeof name === 'string' && /^assets\/[\w.-]+-[\w-]{8}\.(?:m?js|css)$/.test(name)) files.add(name)
    }
    return files
  } catch {
    return new Set()
  }
}

export function createWorkbench(root: string) {
  const web = join(root, 'apps/web/dist')
  const immutable = buildAssets(web)
  return (path: string) => workbench(web, path, immutable)
}

async function workbench(web: string, path: string, immutable: ReadonlySet<string>) {
  const file = path === '/' ? 'index.html' : path.slice(1)
  if (!/^(?:index\.html|site-frame\.html|mira\.svg|assets\/[a-zA-Z0-9_.-]+\.(?:m?js|css))$/.test(file))
    throw Failure.invisible()
  const type = file.endsWith('js')
    ? 'text/javascript'
    : file.endsWith('.css')
      ? 'text/css'
      : file.endsWith('.svg')
        ? 'image/svg+xml'
        : 'text/html'
  try {
    const asset = join(await realpath(web), file)
    if ((await realpath(asset)) !== asset) throw Failure.invisible()
    return new Response(await readFile(asset), {
      headers: {
        'Cache-Control': immutable.has(file) ? 'public, max-age=31536000, immutable' : 'no-store',
        'Content-Type': type + '; charset=utf-8',
        'Content-Security-Policy':
          file === 'site-frame.html'
            ? "sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; frame-src 'self'; base-uri 'none'; form-action 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
            : "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      },
    })
  } catch {
    throw Failure.invisible()
  }
}
