import { Hono } from 'hono'
import { billingApi } from '../billing-api.ts'
import { metrics } from '../usage.ts'
import { reply } from './common.ts'
import type { Services, Web } from './types.ts'

export function billingRoutes({ store }: Services) {
  const app = new Hono<Web>()
  app.post('/billing', (c) => reply(billingApi(store, c.var.user, c.var.input)))
  app.post('/metrics', (c) => {
    const { user, input } = c.var
    const { team, me } = store.space(user, input.team)
    return reply(metrics(store, team, me, input))
  })
  return app
}
