import { Hono } from 'hono'
import { perimeter, apiBoundary, failure, signedIn, body, sameOrigin, reply } from './common.ts'
import { assets, architecture } from './assets.ts'
import { entryRoutes, accountRoutes, callback } from './session.ts'
import { billingRoutes } from './billing.ts'
import { knowledgeRoutes } from './knowledge.ts'
import { governanceRoutes } from './governance.ts'
import { platformRoutes } from './platform.ts'
import { agentRoutes, protocolEntry } from './protocols.ts'
import { jobRoutes } from './jobs.ts'
import { receive, fileRoutes } from './files.ts'
import { protect } from './pressure.ts'
import type { Services, Web } from './types.ts'

export function createApp(s: Services) {
  const app = new Hono<Web>({ getPath: (request) => new URL(request.url).pathname })
  app.onError(failure)
  app.use('*', perimeter(s))
  app.use('/api/*', apiBoundary(s))
  app.get('/api/architecture/*', architecture(s))
  if (s.sso.enabled) app.get('/api/oidc/callback', callback(s))
  app.route('/api', protocolEntry(s))
  app.use('/api/*', sameOrigin)
  app.post('/api/files/upload', signedIn(s), receive(s))
  app.use('/api/*', body)
  app.route('/api', entryRoutes(s))
  app.use('/api/*', signedIn(s), protect(s))
  app.route('/api', accountRoutes(s))
  app.route('/api', fileRoutes(s))
  app.route('/api', billingRoutes(s))
  app.route('/api', knowledgeRoutes(s))
  app.route('/api', governanceRoutes(s))
  app.route('/api', platformRoutes(s))
  app.route('/api', agentRoutes(s))
  app.route('/api', jobRoutes(s))
  app.all('/api/*', () => reply({ message: '未找到接口' }, 404))
  app.all('*', assets(s))
  return app
}
