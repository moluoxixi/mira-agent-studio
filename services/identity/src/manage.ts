import { identityQueries } from './repository.generated.ts'
import { z } from 'zod'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  body,
  cookie,
  ensure,
  equal,
  escape,
  id,
  json,
  page,
  reply,
  seconds,
  secret,
  setCookie,
  sha,
  unique,
} from '../../shared/src/authority.ts'
import { upstreamLive } from './federation.ts'
import { Directory, passwordHash, user, type User } from './store.ts'
import { authenticated, SignIn } from './protocol.ts'

const request = z.strictObject({
  subject: id,
  appId: id,
  tenant: id,
  sid: z.string().min(1).max(160).optional(),
  profile: z.enum(['B', 'C']).optional(),
  catalogVersion: z.string().optional(),
  knownRevision: z.int().optional(),
})
export async function enterprise(req: IncomingMessage, res: ServerResponse, dir: Directory, u: URL) {
  const c = authenticated(req, dir)
  ensure(c && req.headersDistinct.authorization?.length === 1 && !u.search, 403, 'forbidden')
  if (req.method === 'GET' && u.pathname === '/iam/v1/capabilities') {
    if (c.resource && c.inspect?.includes(c.resource)) {
      // Only the registered validator may consume this revocation contract.
      // No authorization, user profile, token or client secret is returned.
      const registered = dir.cfg.events.some((e) => e.client === c.id && e.all)
      const issuedMs = Date.now()
      const last = identityQueries(dir.db).getDeliveryNByClient({ client: c.id })
      return reply(res, 200, {
        issuer: dir.cfg.issuer,
        tenant: dir.cfg.tenant,
        appId: c.id,
        binding: 'IAM-2',
        evidence: {
          introspection: 'online',
          resource: c.resource,
          issuedMs,
          expiresMs: issuedMs + 5000,
          lowRiskReadSeconds: registered ? 5 : 0,
          watermark: Number(last?.n ?? 0),
        },
      })
    }
    ensure(c.redirect && !c.resource, 403, 'forbidden')
    return reply(res, 200, {
      issuer: dir.cfg.issuer,
      tenant: dir.cfg.tenant,
      appId: c.id,
      login: 'OIDC',
      access: 'C',
      binding: 'IAM-2',
      device: !!c.logout,
      mcp: true,
      refreshRotation: true,
      clockSeconds: 5,
    })
  }
  ensure(c.redirect && !c.resource, 403, 'forbidden')
  ensure(req.method === 'POST', 405)
  const r = request.parse(await json(req))
  ensure(c.id === r.appId && r.tenant === dir.cfg.tenant, 403)
  dir.check()
  if (u.pathname === '/iam/v1/logout') {
    ensure(r.sid)
    const sid = r.sid
    dir.write(() => {
      dir.invalidate(r.subject, c.id, sid)
      identityQueries(dir.db).addHistory({
        event: secret(),
        subject: r.subject,
        client: c.id,
        kind: 'logout',
        at: seconds(),
      })
    })
    return reply(res, 200, { ended: 'application_device' })
  }
  ensure(u.pathname === '/iam/v1/access/resolve', 404)
  const verified = await upstreamLive(dir.cfg, r.subject)
  const p = dir.get(r.subject)
  const effective = dir.admitted(r.subject, c.id)
  const admitted =
    verified && !!effective && (!c.logout || (!!r.sid && dir.isCurrent(r.subject, c.id, r.sid)))
  return reply(res, 200, {
    issuer: dir.cfg.issuer,
    tenant: r.tenant,
    appId: c.id,
    subject: r.subject,
    active: verified && !!p?.active,
    name: admitted ? p?.name : undefined,
    admitted,
    profile: 'C',
    allow: admitted ? effective.actions : [],
    deny: admitted ? effective.deny : [],
    revision: p?.revision ?? 0,
    issuedAt: seconds(),
    expiresAt: admitted ? effective.expiresAt : seconds() + 5,
  })
}

function restorable(dir: Directory, people: Pick<User, 'id' | 'clients'>[]) {
  const revoked = identityQueries(dir.db).listRevokedApplications({
    org: dir.cfg.tenant,
    subjects: JSON.stringify(people.map((p) => p.id)),
  })
  return new Map(
    people.map((p) => [
      p.id,
      dir.cfg.clients.filter(
        (c) =>
          c.redirect &&
          !p.clients.includes(c.id) &&
          revoked.some((r) => r.subject === p.id && r.client === c.id),
      ),
    ]),
  )
}

const pagination = z.strictObject({ after: id.optional() })

export class Administration {
  private sessions = new Map<string, { person: string; revision: number; until: number }>()
  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    dir: Directory,
    auth: SignIn,
    params: URLSearchParams,
    rotate: () => void,
  ) {
    const { after } = pagination.parse(unique(params))
    const cfg = dir.cfg
    for (const [k, v] of this.sessions) if (v.until <= seconds()) this.sessions.delete(k)
    const session = sha(cookie(req, 'iam_manager'))
    const current = this.sessions.get(session)
    const actor = current ? dir.get(current.person) : undefined
    const admin =
      actor?.active && actor.revision === current?.revision && actor.actions.includes('iam.admin')
        ? actor.id
        : undefined
    const csrf = secret()
    const start = '<form method="post"><input type="hidden" name="csrf" value="' + csrf + '">'
    const button = (action: string, label: string) =>
      '<button name="action" value="' + action + '">' + label + '</button>'
    if (req.method === 'GET') {
      setCookie(res, cfg.issuer, 'iam_management', csrf, 300)
      if (!admin)
        return page(
          res,
          '权限中心管理',
          start +
            '<label>管理员账号<input required name="account" autocomplete="username"></label><label>密码<input required name="password" type="password" autocomplete="current-password"></label>' +
            button('login', '登录') +
            '</form>',
        )
      const pending = identityQueries(dir.db).getDeliveryNByConfirmed({})?.n
      let html =
        '<p>' +
        escape(cfg.tenant) +
        ' · 待同步事件 ' +
        pending +
        '</p>' +
        start +
        button('exit', '退出管理') +
        button('rotate', '轮换签名密钥') +
        '</form>'
      for (const key of identityQueries(dir.db).listSigningKidEndAtByState({ endAt: seconds() })) {
        const kid = escape(key.kid)
        html +=
          start +
          '<input type="hidden" name="kid" value="' +
          kid +
          '"><p>旧签名键 ' +
          kid.slice(0, 10) +
          '… 将于 ' +
          new Date(Number(key.end_at) * 1000).toISOString() +
          ' 停用</p>' +
          button('retire', '立即停用这把旧键') +
          '</form>'
      }
      const { items, next } = dir.people(after ?? '')
      const links = [
        after && '<a href="/admin">返回首页</a>',
        next && '<a href="/admin?after=' + encodeURIComponent(next) + '">下一页</a>',
      ]
        .filter(Boolean)
        .join('　')
      const navigation = links ? '<nav aria-label="人员分页">' + links + '</nav>' : ''
      html += navigation
      const others = items.filter((p) => p.id !== admin)
      const grants = identityQueries(dir.db).listActiveAssignments({
        org: cfg.tenant,
        subjects: JSON.stringify(others.map((p) => p.id)),
        ends: seconds(),
      })
      const choices = restorable(
        dir,
        others.filter((p) => p.active),
      )
      for (const p of items) {
        html +=
          '<hr><b>' +
          escape(p.name) +
          '</b> · ' +
          escape(p.id) +
          ' · ' +
          (p.active ? '在职' : '已停用') +
          '<p>应用 ' +
          escape(p.clients.join('、') || '无') +
          '<br>权限 ' +
          escape(p.actions.join('、') || '无') +
          '</p>'
        if (p.id === admin) continue
        for (const grant of grants) {
          if (grant.subject !== p.id) continue
          html +=
            start +
            '<input type="hidden" name="subject" value="' +
            escape(p.id) +
            '">' +
            '<input type="hidden" name="client" value="' +
            escape(grant.app) +
            '">' +
            '<input type="hidden" name="grant" value="' +
            escape(grant.grant_id) +
            '">' +
            '<input type="hidden" name="revision" value="' +
            p.revision +
            '">' +
            button('withdrawGrant', '撤销 ' + escape(grant.app) + ' 的角色 ' + escape(grant.role)) +
            '</form>'
        }
        html +=
          start +
          '<input type="hidden" name="subject" value="' +
          escape(p.id) +
          '">' +
          button(p.active ? 'disable' : 'enable', p.active ? '停用' : '激活') +
          button('logout', '全部设备退出') +
          (p.clients.length
            ? '<label>选择应用<select name="client">' +
              p.clients.map((c) => '<option>' + escape(c) + '</option>').join('') +
              '</select></label>' +
              button('revoke', '撤销应用授权')
            : '') +
          (dir.isPosition(p.id) || cfg.federation?.mappings.some((x) => x.account === p.id)
            ? ''
            : '<label>核实身份后重置密码<input name="replacement" type="password" autocomplete="new-password" minlength="14"></label>' +
              button('recover', '重置并结束会话')) +
          '</form>'
        for (const app of choices.get(p.id) ?? []) {
          html +=
            start +
            '<input type="hidden" name="subject" value="' +
            escape(p.id) +
            '"><input type="hidden" name="client" value="' +
            escape(app.id) +
            '">' +
            '<p>恢复后须重新申请授权，原凭据保持失效。</p>' +
            button('restore', '恢复 ' + escape(app.name) + ' 准入') +
            '</form>'
        }
      }
      return page(res, '权限中心', html + (items.length ? navigation : '<p>没有更多人员。</p>'))
    }
    ensure(req.method === 'POST' && req.headers.origin === cfg.issuer, 403)
    const form = unique(new URLSearchParams(await body(req)))
    ensure(
      form.csrf && equal(form.csrf, cookie(req, 'iam_management')) && dir.use(form.csrf, seconds() + 300),
      403,
    )
    if (form.action === 'login') {
      const p = await auth.authenticate(dir, form.account, form.password)
      ensure(p && p.actions.includes('iam.admin'), 403, 'forbidden')
      const token = secret()
      this.sessions.delete(session)
      this.sessions.set(sha(token), { person: p.id, revision: p.revision, until: seconds() + 900 })
      setCookie(res, cfg.issuer, 'iam_manager', token, 900)
    } else {
      ensure(admin, 403)
      const action = z
        .enum([
          'exit',
          'disable',
          'enable',
          'logout',
          'revoke',
          'restore',
          'recover',
          'rotate',
          'retire',
          'withdrawGrant',
        ])
        .parse(form.action)
      if (action === 'exit') {
        this.sessions.delete(session)
        setCookie(res, cfg.issuer, 'iam_manager', '', 0)
      } else if (action === 'retire') {
        dir.write(() => {
          ensure(
            identityQueries(dir.db).removeSigningByStateKid({ kid: id.parse(form.kid) }).changes === 1,
            409,
            'stale_key',
          )
          identityQueries(dir.db).addHistoryForHandle({
            event: secret(),
            subject: admin,
            client: null,
            kind: 'retire',
            at: seconds(),
          })
        })
        rotate()
      } else if (action === 'rotate') {
        dir.write(() => {
          dir.newKey()
          identityQueries(dir.db).addHistoryForHandle({
            event: secret(),
            subject: admin,
            client: null,
            kind: 'rotate',
            at: seconds(),
          })
        })
        rotate()
      } else {
        const sub = id.parse(form.subject)
        ensure(
          sub !== admin &&
            !(
              action === 'recover' &&
              (dir.isPosition(sub) || dir.cfg.federation?.mappings.some((x) => x.account === sub))
            ),
          403,
        )
        const hash =
          action === 'recover' ? await passwordHash(user.shape.password.parse(form.replacement)) : undefined
        dir.write(() => {
          const p = dir.get(sub)
          ensure(p && dir.get(admin)?.revision === current?.revision, 403)
          const target =
            action === 'revoke' || action === 'restore' || action === 'withdrawGrant'
              ? id.parse(form.client)
              : undefined
          if (action === 'withdrawGrant') {
            ensure(
              target && p.clients.includes(target) && String(p.revision) === form.revision,
              409,
              'stale_grant',
            )
            ensure(
              identityQueries(dir.db).updateIamAssignmentRevokedByOrgAppSubject({
                revoked: p.revision + 1,
                org: cfg.tenant,
                app: target,
                subject: sub,
                grantId: id.parse(form.grant),
                ends: seconds(),
              }).changes === 1,
              409,
              'stale_grant',
            )
          } else if (action === 'restore')
            ensure(
              p.active &&
                restorable(dir, [p])
                  .get(sub)
                  ?.some((c) => c.id === target),
              409,
              'not_restorable',
            )
          else if (target) ensure(p.clients.includes(target))
          dir.invalidate(sub, target)
          identityQueries(dir.db).updateIamOrgRevisionByOrg({ org: cfg.tenant })
          const active = action === 'disable' ? false : action === 'enable' ? true : p.active
          identityQueries(dir.db).updatePeopleActiveRevisionById({
            active: Number(active),
            hash: hash ?? p.hash,
            clients: JSON.stringify(
              action === 'restore'
                ? [...p.clients, target]
                : action === 'revoke'
                  ? p.clients.filter((c) => c !== target)
                  : p.clients,
            ),
            id: sub,
          })
          const event = secret()
          identityQueries(dir.db).addHistoryForHandleFromManage({
            event,
            subject: sub,
            client: target ?? null,
            kind: action === 'restore' ? 'enable' : action === 'withdrawGrant' ? 'revoke' : action,
            at: seconds(),
            actor: admin,
          })
          for (const c of cfg.events.filter((c) => c.all || !target || target === c.client)) {
            if (c.authorityEpoch) {
              // Session invalidation and changes to individual grants are checked online.
              if (!['disable', 'enable', 'revoke', 'restore'].includes(action)) continue
              if (
                !target &&
                !p.clients.includes(c.client) &&
                !identityQueries(dir.db).hasHistoryBySubjectClientKind({ subject: sub, client: c.client })
              )
                continue
            }
            identityQueries(dir.db).addDelivery({ event, client: c.client, revision: p.revision + 1 })
          }
        })
      }
    }
    const keepPage = after && form.action !== 'exit' && form.action !== 'login'
    res.writeHead(303, { location: keepPage ? '/admin?after=' + encodeURIComponent(after) : '/admin' })
    res.end()
  }
}
