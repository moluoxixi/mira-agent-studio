import { resolve } from 'node:path'
import { createServer } from 'vite'

export function development() {
  return createServer({
    root: resolve('apps/web'),
    server: { middlewareMode: true, hmr: false },
    appType: 'spa',
  })
}
