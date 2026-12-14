import { assetFor } from '../file-assets.ts'
import { documentExportDenied } from '../export-policy.ts'
import { Hono } from 'hono'
import { allow, check, required, text } from '../core.ts'
import { isEditor } from '../../shared/types.ts'
import { searchLibrary } from '../knowledge.ts'
import { switchIndex } from '../knowledge-index.ts'
import { importFromSource } from '../skills.ts'
import { catalogRows } from '../catalog.ts'
import { skillDistributionApi } from '../skill-distribution.ts'
import { policyDocApi } from '../policy-doc.ts'
import { reply } from './common.ts'
import type { Services, Web } from './types.ts'

export function knowledgeRoutes({ store }: Services) {
  const app = new Hono<Web>()
  app.post('/catalog', (c) => {
    const { team, me } = store.space(c.var.user, c.var.input.team)
    return reply(catalogRows(store, team, me))
  })
  app.post('/import', async (c) => {
    const { user, input, login } = c.var
    const { team, me } = store.space(user, input.team)
    allow(isEditor(me.role))
    return reply(await importFromSource(store, team, me, input, login))
  })
  app.post('/policyDoc', (c) => reply(policyDocApi(store, c.var.user, c.var.input)))
  app.post('/skillDistribution', (c) => reply(skillDistributionApi(store, c.var.user, c.var.input)))
  app.post('/knowledge', async (c) => {
    const { user, input, login, ticket } = c.var
    const { team, me } = store.space(user, input.team)
    const actor = store.identity(user, team.id, undefined, login)
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(20000)])
    if (input.op === 'switch') {
      const result = await switchIndex(store, user, input, () => allow(store.session(ticket) === user))
      return reply(result)
    }
    if (input.op === 'read') {
      const result = store.knowledge.read(team, me, input)
      if (
        store.control?.info().objects &&
        input.v &&
        assetFor(store.db, team.id, user, 'document', input.doc, input.id, input.v)
      )
        return reply({
          ...result,
          original: true,
          originalDenied: documentExportDenied(store, team, user) || undefined,
        })
      return reply(result)
    }
    check(input.op === 'search')
    const service = required(team.services.find((s) => s.id === input.id))
    return reply(
      await searchLibrary(store, team, service, actor, [me.id], text(input.question, 5000), signal, true, {
        check: () => allow(store.session(ticket) === user, '登录已失效，请重新登录'),
      }),
    )
  })
  return app
}
