import { Hono } from 'hono'
import { exportPolicyApi, trialExportApi } from '../export-policy.ts'
import { gatewayApi } from '../gateway.ts'
import { egressApi } from '../egress.ts'
import { impactApi } from '../impact.ts'
import { incidentApi } from '../incident.ts'
import { businessApi } from '../operations.ts'
import { records } from '../records.ts'
import { logsApi } from '../logs.ts'
import { retentionApi } from '../retention.ts'
import { recoveryApi } from '../recovery.ts'
import { verificationApi } from '../verification.ts'
import { qualityApi } from '../quality.ts'
import { impact, reply } from './common.ts'
import type { Services, Web } from './types.ts'

export function governanceRoutes({ store, runtime }: Services) {
  const app = new Hono<Web>()
  app.post('/exportPolicy', (c) => {
    const { input, user, login } = c.var
    if (input.op === 'trialStatus' || input.op === 'copyTrial')
      return reply(trialExportApi(runtime, user, login, input))
    return reply(exportPolicyApi(store, user, input))
  })
  app.post('/incident', impact, (c) => reply(incidentApi(store, c.var.user, c.var.input)))
  app.post('/egress', impact, (c) => reply(egressApi(store, c.var.user, c.var.input)))
  app.post('/impact', impact, (c) => reply(impactApi(store, c.var.user, c.var.input)))
  app.post('/business', impact, async (c) =>
    reply(await businessApi(store, c.var.user, c.var.input, c.var.login)),
  )
  app.post('/logs', (c) => reply(logsApi(store, c.var.user, c.var.input)))
  app.post('/records', (c) => reply(records(store, c.var.user, c.var.input)))
  app.post('/recovery', async (c) => reply(await recoveryApi(store, c.var.user, c.var.input, c.var.login)))
  app.post('/retention', (c) => reply(retentionApi(store, c.var.user, c.var.input)))
  app.post('/verification', (c) => reply(verificationApi(store, c.var.user, c.var.input)))
  app.post('/quality', async (c) => reply(await qualityApi(store, c.var.user, c.var.input, runtime.generate)))
  app.post('/gateway', async (c) => reply(await gatewayApi(store, c.var.user, c.var.input)))
  return app
}
