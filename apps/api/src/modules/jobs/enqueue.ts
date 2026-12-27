import { jobsQueries } from './repository.generated.ts'
import type { JobReceipt } from '@mira/contracts/jobs'
import { environmentsOf } from '@mira/domain/execution'
import { checkNewRequest, requestKey, replacement } from '../operations/public.ts'
import { checkTool } from '../operation-policy/public.ts'
import { resourceStamp } from '../../domain/job-resources.ts'
import { assignReviewer } from '../job-review/public.ts'
import type { Assignment } from '@mira/domain/staff'
import type { Action } from '@mira/domain/types'
import type { ChatRequest } from '@mira/contracts/sessions'
import { pendingJob } from '@mira/domain/web'
import type { ResourceFile } from '@mira/contracts/files'
import { allow, check, fingerprint, number, required, text, uid, list } from '../../domain/core.ts'
import { validateOperation } from '../mcp/public.ts'
import { claim, verifyOriginalsOnReplay } from '../files/public.ts'
import {
  type Grant,
  type StoredJob,
  type StoredConversation,
  parse,
  stamp,
  type JobRepository,
} from './repository.ts'

function cleanFiles(files: unknown) {
  let size = 0
  const safe = list(
    files || [],
    (f: any): ResourceFile => {
      const name = text(f.name, 120)
      check(
        !/[\\/\0]/.test(name) && /\.(pdf|docx|xlsx|md|txt|csv|json|log|tsv)$/i.test(name),
        '只支持 PDF、DOCX、XLSX 和纯文本文件',
      )
      const content = text(f.text, 100000)
      size += content.length
      return { name, text: content }
    },
    4,
  )
  check(size <= 120000, '附件提取的文字合计最多 12 万字')
  return safe
}
// Rescheduling and approval can change the stored job. Compare the original
// request, independent of delivery preferences and of the current clock.
function submissionStamp(x: Action) {
  return fingerprint([
    x.session ? text(x.session) : null,
    x.due || null,
    !!x.approval,
    x.reason ? text(x.reason, 240, 0) : '',
    !!x.operation && x.confirmed === true,
    !!x.replaces && x.confirmCorrection === true,
  ])
}

export function enqueue(
  repo: JobRepository,
  user: string,
  x: Action,
  messageId?: string,
  login?: string,
  peer?: Grant,
  assignment?: Assignment,
): JobReceipt {
  const team = text(x.team),
    agent = text(x.agent),
    v = number(x.v, 1000000)
  const content = text(x.text, 5000)
  const now = Date.now()
  const files = cleanFiles(x.files)
  if (peer) {
    allow(messageId)
    peer.valid()
  }
  const messageKey = messageId || (x.nonce ? text(x.nonce, 128) : undefined)
  const submission = messageKey && submissionStamp(x)
  if (messageKey) {
    const existing = jobsQueries(repo.store.db).getJobsBodyByUserTeam({
      user,
      team,
      messageKey,
      channel: messageId ? 'a2a' : 'web',
      caller: peer?.caller || '',
    })
    if (existing) {
      const prev = parse<StoredJob>(existing)
      allow(
        prev.agent === agent &&
          prev.text === content &&
          prev.v === v &&
          (prev.submissionStamp
            ? prev.submissionStamp === submission
            : !x.session || text(x.session) === prev.session) &&
          (x.files === undefined ||
            fingerprint(prev.files.map(({ name, text }) => ({ name, text }))) === fingerprint(files)) &&
          fingerprint([prev.operation, prev.replaces]) === fingerprint([x.operation, x.replaces]),
        '请求编号已对应其他内容，请核对原申请',
      )
      repo.read(user, team, prev.id)
      verifyOriginalsOnReplay(repo.store, team, user, login, prev.id, x.files)
      return { id: prev.id, session: prev.session }
    }
  }
  if (messageKey)
    checkNewRequest(
      repo.store,
      team,
      requestKey(user, messageKey, assignment ? 'staff' : messageId ? 'a2a' : 'web', peer?.caller),
    )
  let operation: ChatRequest['operation']
  if (x.operation) {
    check(
      x.confirmed === true &&
        x.operation.args &&
        typeof x.operation.args === 'object' &&
        !Array.isArray(x.operation.args) &&
        JSON.stringify(x.operation.args).length <= 12000,
      '请核对并确认 MCP 操作及参数',
    )
    operation = {
      service: text(x.operation.service),
      cap: text(x.operation.cap, 300),
      args: x.operation.args,
    }
  }
  const r = repo.runtime.resolve(
    user,
    {
      team,
      id: agent,
      mode: 'live',
      rev: v,
      text: content,
      operation,
    },
    {
      staff: assignment && {
        caseId: assignment.caseId,
        by: assignment.by,
        delegated: assignment.lane === 'personal' ? assignment.by : undefined,
      },
    },
  )
  allow(Boolean(r.me.digital) === Boolean(assignment), '数字员工只能从已授权的工作事项执行')
  const cap = r.deps.bindings
    .find((b) => b.service.id === operation?.service)
    ?.caps.find((c) => c.id === operation?.cap)
  if (operation) {
    validateOperation(required(cap), operation.args)
    checkTool(r.team, agent, user, operation, assignment?.lane === 'personal' ? assignment.by : undefined)
  }
  const replaces = x.replaces ? text(x.replaces, 128) : undefined
  if (replaces) {
    check(operation && x.confirmCorrection === true, '请单独确认补救操作并重新申请审批')
    replacement(repo.store, r.team, r.me, replaces)
  }
  const due = x.due ? number(x.due, now + 365 * 86400000, now - 60000) : now
  const needsApproval = !!(replaces || r.needsApproval || x.approval)
  const reason = needsApproval ? text(x.reason || '请求运行 ' + r.config.name, 240) : undefined
  const status = needsApproval ? 'approval' : due > now ? 'scheduled' : 'queued'
  const session = x.session ? text(x.session) : uid()
  repo.checkPendingLimit(user)
  if (x.session) {
    const s = repo.session(session)
    allow(
      repo.canRead(r.team, r.me, s.value) && s.scope === r.scope && s.value.agent === agent,
      '权限、版本或资料已变更，请新建对话',
    )
    const prev = repo.items(session).at(-1)
    allow(prev?.via === (messageId ? 'a2a' : 'web') && prev.caller === peer?.caller, '请在原渠道继续对话')
    check(!pendingJob(s.value.status) && s.value.status !== 'paused', '请等待本轮任务完成或先取消')
    check(s.value.count < 100, '每个对话最多 100 轮，请新建对话')
  } else {
    const conversation: StoredConversation = {
      id: session,
      team,
      owner: user,
      access: stamp(r.me),
      agent,
      name: r.config.name,
      icon: r.config.icon,
      v,
      created: now,
      updated: now,
      title: content.replace(/\s+/g, ' ').slice(0, 38),
      pinned: false,
      count: 0,
      status,
      current: true,
    }
    repo.setSession(conversation, r.scope)
  }
  const item: StoredJob = {
    id: uid(),
    team,
    owner: user,
    by: r.me.name,
    agent,
    name: r.config.name,
    icon: r.config.icon,
    v,
    session,
    created: now,
    updated: now,
    due,
    status,
    attempt: 1,
    text: content,
    files,
    operation,
    operationName: cap?.name,
    resourceStamp: resourceStamp(r.team, user, agent, r.config, assignment?.lane === 'post'),
    replaces,
    requiresLogin:
      !!login &&
      assignment?.lane !== 'post' &&
      (!!repo.store.identity(assignment?.by || user, team).subject ||
        r.deps.bindings.some((b) => repo.store.registry.get(team, b.service.source)?.target)),
    answer: '',
    origins: [],
    environments: environmentsOf(r.team),
    progress: { steps: [] },
    history: [],
    sources: [],
    skills: [],
    needsApproval,
    requiredApproval: r.needsApproval,
    reason,
    via: assignment ? 'staff' : messageId ? 'a2a' : 'web',
    assignment,
    messageId: messageKey,
    submissionStamp: submission,
    caller: peer?.caller,
  }
  if (!assignment)
    files.forEach((file, index) => {
      if (claim(repo.store, x.files[index].upload, team, user, login, 'attachment', item.id, '', index, file))
        file.original = true
    })
  if (needsApproval) {
    assignReviewer(r.team, item)
    check(item.assignedReviewer, item.error || '请先指定具备权限的另一位审批人', 409)
  }
  repo.save(
    item,
    status === 'approval' ? '已提交审批' : status === 'scheduled' ? '定时任务已创建' : '已加入运行队列',
    undefined,
    true,
  )
  if (needsApproval)
    repo.store.audit(team, {
      at: now,
      by: r.me.name,
      action: '提交任务审批',
      target: item.name,
      detail: item.id,
    })
  if (login) repo.logins.set(item.id, login)
  if (peer) repo.peers.set(item.id, peer)
  return { id: item.id, session }
}
