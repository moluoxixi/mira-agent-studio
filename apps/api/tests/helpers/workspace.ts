import type { TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Store } from '../../src/infrastructure/storage/store.ts'
import { Runtime } from '../../src/modules/runtime/runtime.ts'
import { Jobs } from '../../src/modules/jobs/jobs.ts'
import { AppError } from '../../src/domain/core.ts'
import { type Action, emptyConfig } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { Role } from '@mira/contracts/identity'
import { type Generate } from '../../src/modules/models/models.ts'

export const denied = (e: unknown) => e instanceof AppError && e.status === 403
export async function until<T>(read: () => T, done: (v: T) => boolean) {
  for (let i = 0; i < 200; i++) {
    const v = read()
    if (done(v)) return v
    await wait(5)
  }
  throw new Error('wait timed out')
}
export function fixture(t: TestContext, model?: Generate) {
  const db = new Store(':memory:', () => [
    {
      id: 'local',
      name: 'demo',
      provider: 'local',
      ready: true,
      context: 8192,
      inputPrice: 1,
      outputPrice: 2,
    },
  ])
  const user = db.onboard().user,
    teams = db.profile(user).teams
  const team = teams[0].id,
    other = teams[1].id
  const received: Parameters<Generate>[0][] = []
  const rt = new Runtime(
    db,
    model ||
      (async (g) => {
        received.push(g)
        const text = '已处理 ' + g.text.slice(0, 260)
        g.emit(text)
        g.usage?.(8, 5)
        return { text, tokens: 13 }
      }),
  )
  const jobs = new Jobs(rt)
  t.after(async () => {
    await jobs.close()
    db.db.close()
  })
  const state = (as = user, space = team) => db.state(as, space)
  const base = state().team,
    a = base.agents[0]
  const act = (x: Action, as = user, space = team) => db.execute(as, { ...x, team: space }) as string
  const invite = (role: Role) => {
    const id = db.onboard().user
    act({ op: 'team.join', code: act({ op: 'invite', role }) }, id)
    return id
  }
  const chat = (x: Partial<ChatRequest> = {}, as = user) => {
    const events: any[] = []
    return rt
      .run(
        as,
        { team, id: a.id, mode: 'live', text: '你好', rev: 1, ...x },
        new AbortController().signal,
        (e) => events.push(e),
      )
      .then(() => events)
  }
  const create = (cfg: Partial<AgentConfig> = {}, author = user) => {
    return act(
      { op: 'agent.save', config: { ...emptyConfig('local'), name: '测试角色', prompt: '只读整理', ...cfg } },
      author,
    )
  }
  const publish = (id: string, rev = 1, audience = 'team') =>
    act({ op: 'agent.publish', id, rev, note: '', members: [], audience })
  const send = (extra: Record<string, unknown> = {}, who = user) =>
    jobs.start(who, { team, op: 'send', agent: a.id, v: 1, text: '交接内容', ...extra })
  const finish = async (id: string, who = user) => {
    jobs.pump()
    return await until(
      () => jobs.read(who, team, id),
      (j) => !['queued', 'running'].includes(j.status),
    )
  }
  return {
    db,
    rt,
    jobs,
    user,
    teams,
    team,
    other,
    act,
    invite,
    state,
    base,
    a,
    chat,
    create,
    publish,
    received,
    send,
    finish,
  }
}
