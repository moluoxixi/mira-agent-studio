import type { Store } from '../../infrastructure/storage/store.ts'
import { parse } from '../../infrastructure/storage/row.ts'
import { randomBytes } from 'node:crypto'
import type { Role, Member } from '@mira/contracts/identity'
import type { Action, Space } from '@mira/domain/types'
import { allow, check, digest, required, text, uid } from '@mira/runner/guards'
import { newSpace } from '../../infrastructure/storage/examples.ts'

export function invitation(store: Store, raw: string) {
  const code = digest(text(raw, 72))
  const invite = store.db.prepare('SELECT * FROM invites WHERE digest=? AND expires>?').get(code, Date.now())
  allow(invite, '邀请码无效或过期，请向管理员获取新邀请码')
  return { code, team: invite.team as string, role: invite.role as Role }
}
// Caller owns the transaction, including any new account and session.
export function joinTeam(store: Store, user: string, name: string, raw: string) {
  const invite = invitation(store, raw)
  const team = parse<Space>(required(store.db.prepare('SELECT body FROM spaces WHERE id=?').get(invite.team)))
  check(!team.members.some((m) => m.id === user), '你已经是该团队成员')
  team.members.push({ id: user, name, role: invite.role, access: uid() })
  store.write(team)
  store.db.prepare('DELETE FROM invites WHERE digest=?').run(invite.code)
  store.audit(team.id, { at: Date.now(), by: name, action: '加入团队', target: team.name, detail: '' })
  return team.id
}

export function createTeam(store: Store, user: string, name: string, input: Action) {
  const team = newSpace(text(input.name, 30), { id: user, name, role: 'owner' }, 'local')
  store.write(team)
  store.audit(team.id, { at: Date.now(), by: name, action: '创建团队', target: team.name, detail: '' })
  return team.id
}

export function manageInvitations(store: Store, team: Space, me: Member, name: string, input: Action) {
  const op = input.op
  if (op === 'invite') {
    allow(me.role === 'owner')
    check(['publisher', 'editor', 'member'].includes(input.role))
    const code = randomBytes(18).toString('base64url')
    store.db
      .prepare('INSERT INTO invites VALUES (?,?,?,?)')
      .run(digest(code), team.id, input.role, Date.now() + 86400000)
    store.audit(team.id, {
      at: Date.now(),
      by: name,
      action: '生成邀请',
      target: team.name,
      detail: '24 小时内有效，限用一次',
    })
    return code
  }
  if (op === 'invites.cancel') {
    allow(me.role === 'owner')
    store.db.prepare('DELETE FROM invites WHERE team=?').run(team.id)
    store.audit(team.id, {
      at: Date.now(),
      by: name,
      action: '撤销未使用的邀请',
      target: team.name,
      detail: '',
    })
    return
  }

  check(false, '未知的邀请操作')
}
