import { publicProgress } from '../operations/public.ts'
import { jobSourcesVisible } from '../knowledge/public.ts'
import { emitEvent } from '../logs/public.ts'
import { exportCheck } from '../governance/public.ts'
import { type Action } from '@mira/domain/types'
import { type WorkItem } from '@mira/domain/web'
import { allow, check, number, required, text } from '../../domain/core.ts'
import { type JobRepository } from './repository.ts'

// A browser snapshot never authorizes a new download. Recheck the original
// objects and issue only the requested projection, without unrelated fields.
export function originalAttachment(repo: JobRepository, user: string, x: Action) {
  const job = repo.viewJob(user, x)
  const { team } = repo.store.space(user, job.team)
  const denied = exportCheck(repo.store, team, user)(job, 'attachment')
  allow(!denied, denied)
  return required(job.files[number(x.index, 3, 0)])
}
export function exportContent(repo: JobRepository, user: string, x: Action, audit = true) {
  const { team, me } = repo.store.space(user, text(x.team))
  const kind = x.kind
  check(
    kind === 'session' || kind === 'answer' || kind === 'attachment' || kind === 'artifact',
    '请选择导出类型',
  )
  const action =
    kind === 'session'
      ? '导出对话'
      : kind === 'attachment'
        ? '导出附件'
        : kind === 'artifact'
          ? '导出文稿'
          : x.copy === true
            ? '复制回答'
            : '导出回答'
  const denied = exportCheck(repo.store, team, user)
  let released = false,
    count = 1,
    job: WorkItem | undefined
  try {
    if (kind === 'session') {
      const c = repo.session(text(x.session)).value
      allow(repo.canRead(team, me, c), '对话已不可访问')
      const rows = repo.items(c.id)
      check(rows.length, '当前对话暂无可导出的内容')
      const items = rows.map((j) => {
        allow(
          j.owner === user && j.team === team.id && !j.assignment && jobSourcesVisible(team, j, user),
          '对话含已撤权资料，请仅下载仍获准的单条回答',
        )
        const why = denied(j, 'answer')
        allow(!why, why)
        return {
          name: j.name,
          v: j.v,
          text: j.text,
          created: j.created,
          answer: j.answer,
          error: j.error,
          status: j.status,
          sources: j.sources,
          files: j.files.map((f) => ({ name: f.name })),
        }
      })
      count = items.length
      released = true
      return { title: c.title, items }
    }
    const j = kind === 'artifact' ? repo.viewJob(user, x) : repo.read(user, team.id, x.id)
    job = j
    check(kind === 'attachment' || j.status === 'done', '完成后才可导出')
    const why = denied(j, kind)
    allow(!why, why)
    if (kind === 'answer') {
      released = true
      return { id: j.id, name: j.name, answer: j.answer }
    }
    const files = kind === 'attachment' ? j.files : publicProgress(j.progress, true).artifacts
    const file = required(files?.[number(x.index, 45, 0)], '文件已不可用，请刷新')
    released = true
    return { name: file.name, text: file.text }
  } finally {
    if (audit)
      emitEvent(repo.store, team.id, {
        kind: 'audit',
        source: 'export',
        code: 'EXPORT',
        action,
        actor: user,
        status: released ? 'allowed' : 'denied',
        delivery: released ? 'unknown' : 'blocked',
        count: released ? count : 0,
        fields: [kind === 'attachment' ? 'attachment' : kind === 'artifact' ? 'document' : 'answer'],
        owner: job?.owner,
        job: job?.id,
        agent: job?.agent,
        staff: job?.assignment && job.owner,
        lane: job?.assignment?.lane,
        caseId: job?.assignment?.caseId,
      })
  }
}
