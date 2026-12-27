import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { Failure } from '../modules/core/public.ts'

export async function workbench(root: string, path: string) {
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
    const asset = join(await realpath(join(root, 'apps/web/dist')), file)
    if ((await realpath(asset)) !== asset) throw Failure.invisible()
    return new Response(await readFile(asset), {
      headers: {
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
