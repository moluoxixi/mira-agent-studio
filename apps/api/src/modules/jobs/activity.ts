import { delegate } from '../../protocols/public.ts'
import { type WorkItem } from '@mira/domain/web'
import { allow, required } from '@mira/runner/guards'
import type { JobRepository } from './repository.ts'

export function cancellationNotice(item: WorkItem) {
  const steps = item.progress?.steps || []
  if (steps.some((s) => s.status === 'pending')) return '已请求停止，远端取消待确认。请按原编号核对。'
  const missed = steps.find((s) => s.remoteId && s.status === 'error')
  if (missed) return missed.detail || '对端未确认取消，请核对远端记录'
  if (steps.some((s) => s.kind === 'operation' && ['done', 'uncertain'].includes(s.status)))
    return '已停止后续步骤，已发出的业务操作不会撤销，请核对回执。'
  return '已取消'
}

// Tracks local work that must finish during drain, including remote cancellation receipts.
export class JobActivity {
  readonly active = new Map<string, AbortController>()
  readonly inFlight = new Set<Promise<void>>()
  closing = false
  private readonly repo: JobRepository
  constructor(repo: JobRepository) {
    this.repo = repo
  }
  stopChildren(item: WorkItem, only?: string) {
    const active = this.active.has(item.id)
    const branch = new Set([only])
    for (const step of item.progress?.steps || []) {
      if (only && step.parent && branch.has(step.parent)) branch.add(step.id)
      if (only && !branch.has(step.id)) continue
      if (step.kind === 'operation' && step.status === 'running') {
        step.status = 'uncertain'
        step.detail = '操作回执需人工核对'
      }
      if (!['running', 'input', 'ready', 'review', 'pending'].includes(step.status)) continue
      if (step.kind !== 'agent' || !step.peerId) {
        step.status = 'cancelled'
        step.updated = Date.now()
        continue
      }
      step.status = 'pending'
      step.detail = '取消待确认，请核对远端记录'
      if (active || !step.remoteId) continue
      const login = this.repo.logins.get(item.id)
      const task = Promise.resolve()
        .then(async () => {
          const { team } = this.repo.store.space(item.owner, item.team)
          const ep = required(this.repo.store.registry.get(item.team, step.peerId!))
          const valid = () => {
            allow(step.peerVersion === ep.at && this.repo.store.registry.get(item.team, ep.id)?.at === ep.at)
            if (item.caller) this.repo.checkPeer(item)
          }
          valid()
          const actor = this.repo.store.identity(
            item.assignment?.lane === 'personal' ? item.assignment.by : item.owner,
            item.team,
            item.progress?.trace,
            login,
          )
          if (item.assignment?.lane === 'post') {
            actor.employee = {
              caseId: item.assignment.caseId,
              code: required(team.employees?.find((e) => e.id === item.owner)).code,
            }
          }
          await delegate(ep, actor, undefined, AbortSignal.timeout(7000), valid, undefined, {
            step,
            save: async () => {},
            resume: true,
            canPause: false,
            cancel: true,
          })
          const current = this.repo.record(item.id)
          const saved = current.progress?.steps.find((s) => s.id === step.id)
          if (saved?.status === 'pending') {
            Object.assign(saved, {
              status: step.status,
              remoteStatus: step.remoteStatus,
              detail: step.detail,
              updated: Date.now(),
            })
            if (current.status === 'cancelled') current.error = cancellationNotice(current)
            this.repo.save(current, step.detail)
            if (this.repo.store.control) await this.repo.store.control.flush()
          }
        })
        .catch(() => {
          /* Keep the persisted pending state when the peer cannot be verified. */
        })
        .finally(() => {
          this.inFlight.delete(task)
        })
      this.inFlight.add(task)
    }
  }
}
