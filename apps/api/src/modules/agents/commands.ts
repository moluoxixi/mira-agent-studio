import { routeFor } from '@mira/domain/mcp-servers'
import { captureProof, validateProof, reviewers, availableForReview } from '../../domain/agent-releases.ts'
import { cleanQuestion } from '../quality/public.ts'
import { isEditor, type TestProof, type Agent, type Action } from '@mira/domain/types'
import {
  allow,
  canUse,
  audience,
  check,
  cleanConfig,
  trialHash,
  ids,
  required,
  resolveConfig,
  text,
  uid,
  list,
} from '../../domain/core.ts'
import type { WorkspaceCommand } from '../../domain/change.ts'
export function changeAgent(
  { team, me, providers, runs, now, publisher, owner, audit }: WorkspaceCommand,
  input: Action,
) {
  let { op, id } = input
  if (op === 'agent.save') {
    const config = cleanConfig(input.config)
    const previous = id ? agent().draft : undefined
    // Keep existing direct links on old drafts editable. New managed API tools must
    // be granted through a service, including when a client submits raw config.
    for (const link of config.services) {
      if (!team.services.some((s) => s.id === link.id && s.managedApi)) continue
      const old = previous?.services.find((s) => s.id === link.id)
      for (const cap of link.caps) {
        check(
          routeFor(link, cap) || (old?.caps.includes(cap) && !routeFor(old, cap)),
          '请通过 MCP 服务选择已授权的接口工具',
        )
      }
    }
    if (config.soul) {
      const { id: source, v } = config.soul
      const version = team.prompts
        ?.find((p) => p.scope === 'team' && p.id === source)
        ?.versions.find((r) => r.v === v)
      // A removed template cannot invalidate published instructions. A new association
      // needs an exact, team-visible source. Personal copies only carry their body.
      if (
        !version &&
        previous?.soul?.id === source &&
        previous.soul.v === v &&
        previous.prompt === config.prompt
      )
        delete config.soul
      else
        check(version && version.body === config.prompt, '所选 Soul 已变更，请重新选择或改为自定义正文', 409)
    }
    resolveConfig(team, config, providers, me.id, 'save', { path: id ? [id] : [], count: { n: 0 } })
    if (id) {
      const a = agent()
      checkRev(a)
      a.draft = config
      a.updated = now
      a.rev++
      return audit('保存草稿', config.name, '第 ' + a.rev + ' 次保存', a.id)
    }
    check(team.agents.length < 250, '当前空间最多可保存 250 个 Agent')
    const newId = uid()
    team.agents.unshift({
      id: newId,
      draft: config,
      live: null,
      rev: 1,
      releases: [],
      updated: now,
      created: now,
      owner: me.id,
    })
    return audit('创建 Agent', config.name, '', newId)
  }
  function agent() {
    return required(team.agents.find((a) => a.id === id))
  }
  function checkRev(a: Agent) {
    if (input.releaseRev !== undefined)
      check(input.releaseRev === (a.releaseRev || 0), '线上版本已变化，请刷新后核对发布范围', 409)
    check(input.rev === a.rev, '配置已更新，请刷新后再操作', 409)
  }
  if (op === 'agent.checks') {
    const a = agent()
    checkRev(a)
    check((a.checkRev || 0) === input.checkRev, '其他成员已更新测试集，请刷新重试', 409)
    a.checks = list(input.checks, cleanQuestion, 100)
    a.checkRev = (a.checkRev || 0) + 1
    return audit('更新测试集', a.draft.name, a.checks.length + ' 个问题', a.id)
  }
  if (op === 'agent.restoreDraft') {
    const a = agent()
    checkRev(a)
    const r = required(a.releases.find((r) => r.v === input.v))
    resolveConfig(team, r.config, providers, me.id, 'save', { path: [a.id], count: { n: 0 } })
    a.draft = structuredClone(r.config)
    a.rev++
    a.updated = now
    return audit('从历史版本恢复草稿', a.draft.name, 'v' + r.v, a.id)
  }
  if (op === 'agent.delete') {
    const a = agent()
    checkRev(a)
    allow(owner || me.id === a.owner)
    check(a.releases.length === 0, '有发布记录的 Agent 请使用下架功能')
    team.agents = team.agents.filter((a) => a.id !== id)
    return audit('删除草稿', a.draft.name)
  }
  function pilotGroup(a: Agent) {
    if (!input.pilot?.length) return
    const group = ids(input.pilot, 100)
    check(
      a.live &&
        !a.pilot &&
        group.length &&
        group.every(
          (id) =>
            team.members.some((m) => m.id === id && !m.digital && canUse(a, m)) &&
            (a.owner === id ||
              input.audience === 'team' ||
              (input.audience === 'selected' && Array.isArray(input.members) && input.members.includes(id))),
        ),
      '试点成员须同时拥有现行和待发布版本的使用权，请先结束已有试点',
    )
    return group
  }
  if (op === 'agent.stopPilot') {
    allow(publisher)
    const a = agent()
    checkRev(a)
    check(a.pilot && a.pilot.v === input.v, '试点版本已变更，请刷新重试', 409)
    delete a.pilot
    a.releaseRev = (a.releaseRev || 0) + 1
    return audit('停止试点', a.draft.name, '恢复原线上版本', a.id)
  }
  if (op === 'agent.review') {
    const a = agent()
    checkRev(a)
    const original = input.v ? required(a.releases.find((r) => r.v === input.v)) : undefined
    check(!original || a.live !== original.v, '此版本正在使用')
    const config = original?.config || a.draft
    resolveConfig(team, config, providers, me.id, 'review', { path: [a.id], count: { n: 0 } })
    const visibility = audience(team, input.members, input.audience)
    const hash = trialHash(team, config, a.id)
    team.reviews ??= []
    check(!team.reviews.some((r) => r.agent === a.id && r.status === 'pending'), '此 Agent 已有待审核申请')
    const proof = captureProof(team, a, config, runs)
    validateProof(team, a, hash, proof)
    const choices = reviewers(team, me.id, config)
    const assigned = input.reviewer ? choices.find((m) => m.id === input.reviewer) : choices[0]
    check(assigned, '没有合格的另一位审核人，请先在团队成员中分配发布人并核对 Skill 发布权')
    const key = uid()
    team.reviews.unshift({
      id: key,
      by: me.name,
      user: me.id,
      at: now,
      name: config.name,
      agent: a.id,
      rev: a.rev,
      hash,
      checkRev: a.checkRev || 0,
      proof,
      assigned: assigned.id,
      deadline: now + (team.reviewHours || 24) * 3600000,
      releaseRev: a.releaseRev || 0,
      pilot: pilotGroup(a),
      ...visibility,
      note: text(input.note, 240, 0),
      restore: original?.v,
      status: 'pending',
    })
    return audit('提交发布审核', config.name, original ? '回滚 v' + original.v : '草稿 r' + a.rev, key)
  }
  let approved: TestProof | undefined
  if (op === 'review.decide') {
    const review = required(team.reviews?.find((r) => r.id === id))
    check(review.status === 'pending', '申请已处理或已失效', 409)
    check(['withdrawn', 'approved', 'rejected'].includes(input.status))
    if (input.status === 'withdrawn') allow(review.user === me.id, '仅申请人可以撤回')
    else {
      allow(publisher)
      allow(review.user !== me.id && availableForReview(team, me), '需要另一位在岗发布人或管理员审核')
      allow(review.assigned === me.id, '此申请已转交，请由当前指派的审核人处理')
      allow(review.deadline && review.deadline > now, '审核时限已到，请刷新后由当前指派的审核人处理')
    }
    review.status = input.status
    review.reason = text(input.reason || '', 240, review.status === 'rejected' ? 1 : 0)
    review.reviewer = me.name
    review.decided = now
    if (input.status !== 'approved')
      return audit(input.status === 'rejected' ? '驳回发布申请' : '撤回发布申请', review.name)
    const a = required(team.agents.find((a) => a.id === review.agent))
    const cfg = review.restore ? required(a.releases.find((r) => r.v === review.restore)).config : a.draft
    allow(
      team.members.some((m) => m.id === review.user && isEditor(m.role)),
      '申请人的权限已变化',
    )
    check(
      a.rev === review.rev &&
        (a.checkRev || 0) === review.checkRev &&
        trialHash(team, cfg, a.id) === review.hash,
      '配置已变动，请重新申请',
      409,
    )
    approved = required(review.proof, '旧申请缺少锁定的试跑依据，请重新提交')
    input = {
      op: review.restore ? 'agent.rollback' : 'agent.publish',
      id: a.id,
      rev: a.rev,
      v: review.restore,
      releaseRev: review.releaseRev,
      pilot: review.pilot,
      audience: review.audience,
      members: review.members,
      note: review.note,
    }
    op = input.op
    id = a.id
  }
  if (['agent.publish', 'agent.rollback', 'agent.offline'].includes(op)) {
    allow(publisher, '请联系团队发布人或管理员')
    const a = agent()
    checkRev(a)
    if (op === 'agent.offline') {
      check(a.live, '当前没有上线版本')
      a.live = null
      delete a.pilot
      a.updated = now
      a.releaseRev = (a.releaseRev || 0) + 1
      return audit('下架 Agent', a.draft.name)
    }
    const original = op === 'agent.rollback' ? required(a.releases.find((r) => r.v === input.v)) : undefined
    check(!original || original.v !== a.live, '此版本正在使用')
    const config = original?.config || a.draft
    allow(!team.requireReview || approved, '请提交申请，由另一位发布人审核上线')
    resolveConfig(team, config, providers, me.id, 'publish', { path: [a.id], count: { n: 0 } })
    const v = a.releases.length + 1
    const permissions = audience(team, input.members, input.audience)
    const hash = trialHash(team, config, a.id)
    const proof = approved || captureProof(team, a, config, runs)
    validateProof(team, a, hash, proof)
    const pilot = pilotGroup(a)
    if (original)
      allow(
        permissions.members.every((id) => !a.revoked?.includes(id)),
        '已撤销的成员不可随回滚恢复授权',
      )
    // A rollback creates a new immutable release without reviving previous permissions.
    a.releases.push({
      v,
      config,
      at: now,
      by: me.name,
      note: text(input.note, 240, 0),
      ...permissions,
      restored: original?.v,
      runId: proof.runId,
      score: proof.score,
      proof,
    })
    if (pilot) a.pilot = { v, members: pilot }
    else {
      if (!original) delete a.revoked
      delete a.pilot
      a.live = v
    }
    a.updated = now
    a.releaseRev = (a.releaseRev || 0) + 1
    return audit(
      (approved ? '审核通过 · ' : '') + (original ? '回滚版本' : '发布 Agent'),
      config.name,
      (original ? 'v' + original.v + ' → ' : '') + 'v' + v,
      a.id,
    )
  }
  if (op === 'agent.transfer') {
    allow(owner, '仅管理员可以执行此操作')
    const a = agent()
    checkRev(a)
    const next = required(team.members.find((m) => m.id === input.owner && isEditor(m.role)))
    a.owner = next.id
    a.rev++
    return audit('移交负责人', a.draft.name, next.name)
  }
  check(false, '未知的 Agent 操作')
}
