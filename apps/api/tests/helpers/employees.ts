import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../src/modules/runtime/runtime.ts'
import { AppError, uid } from '../../src/domain/core.ts'
import { type CaseDetail, type StaffBoard } from '@mira/domain/staff'
import type { Generate } from '../../src/modules/models/models.ts'
import type { Action } from '@mira/domain/types'
import { confirmTrialFixture } from '../../../../tests/helpers/employee-trial.ts'

export const denied = (e: unknown) => e instanceof AppError && e.status === 403
export function setup(t: TestContext, model?: Generate, priced = false, simulateExternal = false) {
  const db = new Store(':memory:', () => [
    {
      id: 'local',
      name: 'test',
      provider: simulateExternal ? 'chat' : 'local',
      ready: true,
      context: 8192,
      ...(priced ? { inputPrice: 10000, outputPrice: 20000 } : {}),
    },
  ])
  const user = db.onboard().user
  const team = db.profile(user).teams[0].id
  const space = db.state(user, team).team
  const agent = space.agents[0].id
  const prompts: string[] = []
  const runtime = new Runtime(
    db,
    model ||
      (async (g) => {
        prompts.push(g.system)
        const text = '完成草案 ' + g.text
        g.emit(text)
        return { text, tokens: 3 }
      }),
  )
  const jobs = new Jobs(runtime)
  t.after(async () => {
    await jobs.close()
    db.db.close()
  })
  const call = (x: Action, as = user) =>
    jobs.staff.handle(as, {
      team,
      ...(x.op === 'profile' ? { stamp: db.state(as, team).staffStamp } : {}),
      ...x,
    })
  const act = (x: Action, as = user) => (call(x, as) as { id: string }).id
  const board = (staff?: string, as = user) => call({ op: 'board', staff }, as) as StaffBoard
  const invite = (role = 'member') => {
    const u = db.onboard().user
    db.execute(u, { team, op: 'team.join', code: db.execute(user, { team, op: 'invite', role }) })
    return u
  }
  const profile = {
    op: 'profile',
    name: '小采',
    title: '采购跟单',
    department: '采购组',
    duties: '核查订单，交给主管',
    manager: user,
    agents: [agent],
  }
  const hire = (fields: Record<string, unknown> = {}) => {
    const staff = act({ ...profile, ...fields })
    confirmTrialFixture(jobs, user, team, staff, (fields.agents as string[] | undefined)?.[0] || agent)
    act({ op: 'status', staff, rev: 1, status: 'active' })
    return staff
  }
  const task = (staff: string, x: Record<string, unknown> = {}): Action => ({
    op: 'create',
    staff,
    agent,
    lane: 'post',
    title: '甲的订单',
    text: '检查 123',
    nonce: uid(),
    deadline: Date.now() + 86400000,
    ...x,
  })
  const get = (staff: string, id: string, as = user) => call({ op: 'detail', id, staff }, as) as CaseDetail
  const update = (c: CaseDetail, x: Action, as = user) =>
    act({ staff: c.staff, id: c.id, rev: c.rev, ...x }, as)
  const run = async (staff: string, id: string, as = user) => {
    jobs.pump()
    for (let i = 0; i < 200; i++) {
      await delay(5)
      const c = get(staff, id, as)
      if (c.status !== 'working') return c
    }
    throw Error('执行超时')
  }
  return {
    db,
    jobs,
    runtime,
    team,
    user,
    agent,
    invite,
    space,
    prompts,
    profile,
    call,
    act,
    board,
    hire,
    task,
    get,
    update,
    run,
  }
}
