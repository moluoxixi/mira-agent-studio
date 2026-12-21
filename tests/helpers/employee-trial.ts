// Shared by local Jobs fixtures and integration tests using the public staff API.
import { setTimeout as delay } from 'node:timers/promises'
import { uid } from '../../apps/api/src/domain/core.ts'
import type { Jobs } from '../../apps/api/src/modules/jobs/jobs.ts'
import type { Action } from '@mira/domain/types'
import type { CaseDetail } from '@mira/domain/staff'

type Call = (input: Action) => unknown
function trial(staff: string, agent: string): Action {
  return {
    op: 'create',
    staff,
    agent,
    lane: 'post',
    title: '试岗核验',
    text: '使用虚构材料核对交接事项。列出需要人工确认的项目。',
    nonce: uid(),
    deadline: Date.now() + 600000,
    useMemory: false,
  }
}
function confirmation(c: CaseDetail): Action {
  return {
    op: 'confirmTrial',
    staff: c.staff,
    id: c.id,
    rev: c.rev,
    job: c.job,
    note: '已逐项核对本工号的试岗交付物',
  }
}

// Executes a real trial. Supply x => api.call('staff', x) or x => jobs.staff.handle(...).
// With an approval policy, pump may also arrange independent approval in the test fixture.
export async function confirmEmployeeTrial(
  call: Call,
  staff: string,
  agent: string,
  pump?: (item: CaseDetail) => unknown,
  timeoutMs = 120_000,
) {
  const { id } = (await call(trial(staff, agent))) as { id: string }
  const deadline = Date.now() + timeoutMs
  let interval = 25
  while (Date.now() < deadline) {
    const c = (await call({ op: 'detail', staff, id })) as CaseDetail
    if (c.status === 'review') {
      await call(confirmation(c))
      return id
    }
    if (c.status !== 'working') {
      // Never echo model text, tool input, private material or unsanitized errors.
      const reason = c.outputs?.at(-1)?.error || ''
      if (/外发|接收方/.test(reason)) throw Error('试岗外发被拒，请核对测试接收方和获准字段')
      if (/配额|预算|额度/.test(reason)) throw Error('试岗额度不足，请核对测试预算')
      throw Error('试岗未能交付，请核对测试环境和岗位授权')
    }
    await pump?.(c)
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await delay(Math.min(interval, remaining))
    interval = Math.min(interval * 2, 500)
  }
  throw Error('试岗超时，请检查测试工作线程和独立审批人')
}

// Synchronous unit fixtures only. Simulate a worker result, never skip the domain
// checks, grant pinning, user confirmation or activation gate. No model call or bill.
export function confirmTrialFixture(jobs: Jobs, user: string, team: string, staff: string, agent: string) {
  const call = (x: Action) => jobs.staff.handle(user, { ...x, team })
  const { id } = call(trial(staff, agent)) as { id: string }
  const read = () => call({ op: 'detail', staff, id }) as CaseDetail
  const c = jobs.staff.caseFile(team, id)
  const j = jobs.staff.job(c, c.job!)
  if (j.status !== 'queued') throw Error('同步试岗仅用于无前置审批的本地测试')
  jobs.staff.context(j)
  j.status = 'done'
  j.answer = '交接核验完成，异常项需人工确认。'
  j.origins = []
  jobs.store.db
    .prepare('UPDATE jobs SET status=?,body=? WHERE team=? AND id=?')
    .run(j.status, JSON.stringify(j), team, j.id)
  jobs.staff.changed(j)
  call(confirmation(read()))
  return id
}
