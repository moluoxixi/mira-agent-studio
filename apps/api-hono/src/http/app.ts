import { Hono } from 'hono'

export function createApp(platform?: { respond(request: Request): Promise<Response> }) {
  const app = new Hono()
  app.get('/healthz', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ ok: true })
  })
  if (platform)
    app.all('*', async (c) => {
      const response = await platform.respond(c.req.raw)
      if (
        response.status !== 200 ||
        !c.req.path.startsWith('/assets/') ||
        !response.headers.has('Cache-Control')
      )
        response.headers.set('Cache-Control', 'no-store')
      response.headers.set('X-Content-Type-Options', 'nosniff')
      response.headers.set('Referrer-Policy', 'no-referrer')
      return response
    })
  return app
}
