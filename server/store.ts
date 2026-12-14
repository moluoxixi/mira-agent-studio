import { refreshAssignments } from './releases.ts'
import { initFiles, expireFiles, claim } from './file-assets.ts'
import { initOperations, recoverOperations } from './operations.ts'
import { initGateway } from './gateway.ts'
import { initExportPolicy } from './export-policy.ts'
import { initIncident } from './incident-data.ts'
import { initLogs } from './logs-data.ts'
import { initQuality } from './quality.ts'
import { todayCalls, recoverBilling } from './usage.ts'
import { initNotify, leaveNotices } from './notify.ts'
import { initRetention, memberDeparted, documentRemoved } from './retention.ts'
import { initInbox } from './inbox-data.ts'
import { initImpact, beginImpact } from './impact.ts'
import { initSkillDistribution, bindDistributedSkills } from './skill-distribution.ts'
import { initRecovery, withRecoveryLedger, trackGrantChanges } from './recovery-ledger.ts'
import { initBilling, recordModelPrice } from './billing-data.ts'
import { initPolicyDoc, bindPolicySources } from './policy-doc.ts'
import { telemetry, traceKey } from './telemetry.ts'
import type { PostgresControl } from './postgres.ts'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import {
  type Space,
  type State,
  type Run,
  type Audit,
  type Profile,
  type Role,
  type Action,
  type Service,
  type Model,
} from '../shared/types.ts'
import { uid, number, required, allow, check, text, digest, trialHash, fingerprint } from './core.ts'
import { skillRight } from '../shared/skill-access.ts'
import { newSpace } from './examples.ts'
import { staffAttention, staffStamp } from './staff-policy.ts'
import { change, projectSpace } from './workspace.ts'
import { auditSource, projectRun, runVisibility } from './records.ts'
import { teamSources } from './mcp.ts'
import type { PlatformInfo, PlatformTeam } from '../shared/web.ts'
import { Registry, type Exchange, type Identity, targets } from './registry.ts'
import { Knowledge } from './knowledge.ts'
import { editCatalog, withdrawSkill } from './catalog.ts'
import { resources } from './skills.ts'
import { canPublish, isEditor } from '../shared/types.ts'
import { providers } from './models.ts'

const derive = promisify(scrypt)
const parse = <T>(r: Record<string, unknown>) => JSON.parse(r.body as string) as T
type Account = { id: string; name: string; login: string; secret: string }
function sessionLifetime() {
  const gated = !!process.env.MIRA_ORIGIN || process.env.MIRA_REQUIRE_LOGIN === '1'
  const hours = Number(process.env.MIRA_SESSION_HOURS || (gated ? 12 : 24 * 180))
  check(
    Number.isInteger(hours) && hours >= 1 && hours <= 24 * 180,
    'MIRA_SESSION_HOURS 需为 1 到 4320 的整数',
  )
  return hours * 3600
}
async function newLogin(input: Action) {
  const login = text(input.login, 40, 3).toLowerCase()
  check(/^[a-z0-9_.-]+$/.test(login), '账号支持英文字母、数字、点、下划线和短横线')
  const salt = uid(),
    pass = text(input.password, 128, 10)
  return { login, secret: salt + ':' + ((await derive(pass, salt, 64)) as Buffer).toString('hex') }
}
export class Store {
  db: DatabaseSync
  control?: PostgresControl
  telemetry = telemetry()
  revision = 0
  private readonly boot = uid()
  private grants = new Map<string, { user: string; expires: number; exchange: Exchange }>()
  rememberGrant(token: string, user: string, expires: number, exchange: Exchange) {
    this.expireGrants()
    allow(this.session(token) === user)
    this.grants.set(digest(token), { user, expires, exchange })
  }
  expireGrants() {
    for (const [key, g] of this.grants) if (g.expires <= Date.now()) this.grants.delete(key)
  }
  private checkGrant(key: string, user: string) {
    const g = this.grants.get(key)
    allow(
      g?.user === user &&
        g.expires > Date.now() &&
        this.db
          .prepare('SELECT 1 FROM sessions WHERE digest=? AND user=? AND expires>?')
          .get(key, user, Date.now()),
      '本次企业登录已失效，请重新登录后提交任务',
    )
    return g
  }
  private readonly stamps = new Map<string, string>()
  touch(team: string) {
    this.stamps.set(team, uid())
  }
  sync(user: string, team: string, stamp?: string) {
    allow(
      this.db.prepare('SELECT 1 FROM memberships WHERE user=? AND team=?').get(user, text(team)),
      '团队权限已变更，请返回工作空间',
    )
    return { changed: stamp !== (this.stamps.get(team) || this.boot) }
  }
  readonly sessionSeconds = sessionLifetime()
  registry: Registry
  knowledge: Knowledge
  providers: (id: string) => Model[]
  constructor(file: string, available = providers) {
    const db = (this.db = new DatabaseSync(file))
    this.registry = new Registry(db, file)
    this.knowledge = new Knowledge(db)
    this.providers = (team) => [...available(team), ...this.registry.models(team)]
    db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS federation(issuer TEXT,subject TEXT,user TEXT UNIQUE,PRIMARY KEY(issuer,subject));
      CREATE TABLE IF NOT EXISTS skillReceipts(id TEXT PRIMARY KEY,user TEXT,team TEXT,hash TEXT,origin TEXT,expires INTEGER);
      CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,team TEXT,status TEXT,body TEXT);
      CREATE INDEX IF NOT EXISTS catalog_team ON catalog(team,status);
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,team TEXT,user TEXT,agent TEXT,scope TEXT,updated INTEGER,body TEXT);
      CREATE INDEX IF NOT EXISTS conv_owner ON conversations(team,user,updated);
      CREATE TABLE IF NOT EXISTS staffCases(id TEXT PRIMARY KEY,team TEXT,employee TEXT,lane TEXT,nonce TEXT,alarm INTEGER,updated INTEGER,body TEXT,UNIQUE(team,employee,lane,nonce));
      CREATE INDEX IF NOT EXISTS staff_case_due ON staffCases(alarm) WHERE alarm IS NOT NULL;
      CREATE INDEX IF NOT EXISTS staff_case_team ON staffCases(team,employee,lane,updated);
      CREATE TABLE IF NOT EXISTS staffMemories(id TEXT PRIMARY KEY,team TEXT,employee TEXT,lane TEXT,body TEXT);
      CREATE INDEX IF NOT EXISTS staff_recall ON staffMemories(team,employee,lane);
      CREATE TABLE IF NOT EXISTS staffPlans(id TEXT PRIMARY KEY,team TEXT,employee TEXT,due INTEGER,body TEXT);
      CREATE INDEX IF NOT EXISTS staff_plan_due ON staffPlans(due) WHERE due IS NOT NULL;
      CREATE INDEX IF NOT EXISTS staff_plans ON staffPlans(team,employee);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,team TEXT,user TEXT,session TEXT,status TEXT,due INTEGER,updated INTEGER,body TEXT);
      CREATE INDEX IF NOT EXISTS job_owner ON jobs(team,user,session,updated);
      CREATE INDEX IF NOT EXISTS job_session ON jobs(session);
      CREATE INDEX IF NOT EXISTS job_message ON jobs(user,team,json_extract(body,'$.messageId'),json_extract(body,'$.via'));
      CREATE INDEX IF NOT EXISTS job_due ON jobs(status,due);
      CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,name TEXT NOT NULL,login TEXT UNIQUE,secret TEXT);
      CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,user TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memberships(user TEXT,team TEXT,PRIMARY KEY(user,team));
      CREATE TABLE IF NOT EXISTS invites(digest TEXT PRIMARY KEY,team TEXT,role TEXT,expires INTEGER);
      CREATE TABLE IF NOT EXISTS audit(team TEXT,body TEXT);
      CREATE INDEX IF NOT EXISTS audit_team ON audit(team);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,at INTEGER,team TEXT,body TEXT);
      CREATE INDEX IF NOT EXISTS runs_team ON runs(team,at);
      CREATE INDEX IF NOT EXISTS draft_runs ON runs(team,json_extract(body,'$.agentId'),at) WHERE json_extract(body,'$.v') IS NULL;
    `)
    initRecovery(db)
    initImpact(db)
    initInbox(db)
    initNotify(db)
    initRetention(db)
    initSkillDistribution(db)
    initBilling(db)
    initQuality(db)
    initPolicyDoc(db)
    initGateway(db)
    initOperations(db)
    initLogs(db, this.telemetry)
    initIncident(db)
    initExportPolicy(db)
    initFiles(db)
    this.purgeExpired()
  }
  purgeExpired() {
    const db = this.db
    expireFiles(db)
    db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now())
    const end = Date.now() + this.sessionSeconds * 1000
    db.prepare('UPDATE sessions SET expires=? WHERE expires>?').run(end, end)
    db.prepare('DELETE FROM invites WHERE expires<?').run(Date.now())
  }
  recoverInterruptedRuns() {
    this.db.exec(
      "UPDATE runs SET body=json_set(body,'$.isolation.state','cleanup-pending') WHERE json_extract(body,'$.status')='running' AND json_extract(body,'$.isolation.state') IN ('creating','active')",
    )
    this.db.exec(
      "UPDATE runs SET body=json_remove(json_set(body,'$.status','error','$.error','运行服务重启'),'$.reservedTokens','$.reservedCost') WHERE json_extract(body,'$.status')='running'",
    )
    recoverBilling(this)
    recoverOperations(this)
  }
  pendingCleanup() {
    return this.db
      .prepare("SELECT body FROM runs WHERE json_extract(body,'$.isolation.state')='cleanup-pending'")
      .all()
      .map((r) => parse<Run>(r))
  }
  confirmCleanup(rows: Run[], pending: Set<string>) {
    const update = this.db.prepare(
      "UPDATE runs SET body=json_set(body,'$.isolation.state',?,'$.isolation.recovered',json('true')) WHERE id=? AND json_extract(body,'$.isolation.state')='cleanup-pending'",
    )
    for (const r of rows) {
      const a = r.isolation
      if (!a || (!a.worker && !a.receipt) || pending.has(a.worker || '') || pending.has(a.receipt || ''))
        continue
      update.run(a.policyChecked ? 'released' : 'failed', r.id)
    }
  }
  atomic<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = withRecoveryLedger(this.db, fn)
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  account(id: string) {
    return required(this.db.prepare('SELECT * FROM accounts WHERE id=?').get(id) as Account | undefined)
  }
  session(ticket: string) {
    const row = this.db
      .prepare('SELECT user FROM sessions WHERE digest=? AND expires>?')
      .get(digest(ticket), Date.now())
    return row?.user as string | undefined
  }
  issue(user: string) {
    // Service identities never own interactive sessions.
    this.account(user)
    const token = randomBytes(32).toString('base64url')
    this.db
      .prepare('INSERT INTO sessions VALUES(?,?,?)')
      .run(digest(token), user, Date.now() + 1000 * this.sessionSeconds)
    return { token, user, age: this.sessionSeconds }
  }
  logout(token: string) {
    this.grants.delete(digest(token))
    this.db.prepare('DELETE FROM sessions WHERE digest=?').run(digest(token))
  }
  onboard() {
    return this.atomic(() => {
      const id = uid(),
        name = '本地用户'
      this.db.prepare('INSERT INTO accounts(id,name) VALUES(?,?)').run(id, name)
      for (const teamName of ['门店运营团队', '区域督导团队']) {
        const space = newSpace(teamName, { id, name, role: 'owner' }, 'local', teamName === '门店运营团队')
        this.write(space)
        this.audit(space.id, {
          at: Date.now(),
          by: name,
          action: '创建团队',
          target: teamName,
          detail: space.agents.length ? '含可编辑的示例数据' : '空白空间',
        })
      }
      return this.issue(id)
    })
  }
  profile(user: string): Profile {
    const { id, name, login } = this.account(user)
    const teams = this.db
      .prepare(
        'SELECT spaces.body FROM spaces JOIN memberships ON team=spaces.id WHERE user=? ORDER BY spaces.rowid',
      )
      .all(user)
      .map((r) => {
        const t = parse<Space>(r)
        return { id: t.id, name: t.name, role: t.members.find((m) => m.id === id)!.role }
      })
    return {
      id,
      name,
      login: login || '',
      teams,
      operator: this.registry.operator(user),
      sso: login?.startsWith('sso/') || false,
    }
  }
  identity(user: string, team: string, trace?: string, login?: string): Identity {
    const row = this.db.prepare('SELECT subject,issuer FROM federation WHERE user=?').get(user)
    return {
      user,
      team,
      trace,
      issuer: row?.issuer as string | undefined,
      subject: row?.subject as string | undefined,
      ...(login && row
        ? {
            exchange: async (audience: string, signal: AbortSignal) => {
              const g = this.checkGrant(login, user)
              const grant = await g.exchange(audience, signal)
              this.checkGrant(login, user)
              return grant
            },
          }
        : {}),
    }
  }
  federated(issuer: string, subject: string, name: string, code?: string) {
    return this.atomic(() => {
      const old = this.db
        .prepare('SELECT user FROM federation WHERE issuer=? AND subject=?')
        .get(issuer, subject)
      if (old) return this.issue(String(old.user))
      allow(code, '首次登录需要团队邀请码')
      const id = uid()
      this.db
        .prepare('INSERT INTO accounts(id,name,login) VALUES(?,?,?)')
        .run(id, text(name, 24), 'sso/' + id)
      this.db.prepare('INSERT INTO federation VALUES(?,?,?)').run(issuer, subject, id)
      this.join(id, name, code)
      return this.issue(id)
    })
  }
  revokeOthers(user: string, ticket: string) {
    for (const [key, g] of this.grants) if (g.user === user && key !== digest(ticket)) this.grants.delete(key)
    this.db.prepare('DELETE FROM sessions WHERE user=? AND digest<>?').run(user, digest(ticket))
  }
  async changePassword(user: string, input: Action) {
    const old = this.account(user)
    allow(old.secret && old.login, '请先绑定本地账号')
    const [salt, key] = old.secret.split(':')
    const pass = text(input.current, 128, 10)
    const candidate = (await derive(pass, salt, 64)) as Buffer
    allow(timingSafeEqual(candidate, Buffer.from(key, 'hex')), '原密码不正确')
    check(pass !== input.password, '请选择不同的新密码')
    const next = await newLogin({ op: 'password', login: old.login, password: input.password })
    return this.atomic(() => {
      allow(this.account(user).secret === old.secret, '账号状态已变更，请刷新重试')
      this.db.prepare('UPDATE accounts SET secret=? WHERE id=?').run(next.secret, user)
      this.db.prepare('DELETE FROM sessions WHERE user=?').run(user)
      return this.issue(user)
    })
  }
  async editAccount(user: string, input: Action) {
    const name = text(input.name, 24)
    const old = this.account(user)
    let secret = old.secret,
      login = old.login
    if (!login && input.login) ({ login, secret } = await newLogin(input))
    this.atomic(() => {
      check(this.account(user).login === old.login, '账号已绑定，请刷新后重新操作', 409)
      if (login)
        check(
          !this.db.prepare('SELECT id FROM accounts WHERE login=? AND id<>?').get(login, user),
          '账号已被使用',
        )
      this.db.prepare('UPDATE accounts SET name=?,login=?,secret=? WHERE id=?').run(name, login, secret, user)
      for (const t of this.profile(user).teams) {
        const { team, me } = this.space(user, t.id)
        me.name = name
        this.write(team)
      }
    })
  }
  private invitation(raw: string) {
    const code = digest(text(raw, 72))
    const invite = this.db.prepare('SELECT * FROM invites WHERE digest=? AND expires>?').get(code, Date.now())
    allow(invite, '邀请码无效或过期，请向管理员获取新邀请码')
    return { code, team: invite.team as string, role: invite.role as Role }
  }
  // Caller owns the transaction, including any new account and session.
  private join(user: string, name: string, raw: string) {
    const invite = this.invitation(raw)
    const team = parse<Space>(
      required(this.db.prepare('SELECT body FROM spaces WHERE id=?').get(invite.team)),
    )
    check(!team.members.some((m) => m.id === user), '你已经是该团队成员')
    team.members.push({ id: user, name, role: invite.role, access: uid() })
    this.write(team)
    this.db.prepare('DELETE FROM invites WHERE digest=?').run(invite.code)
    this.audit(team.id, { at: Date.now(), by: name, action: '加入团队', target: team.name, detail: '' })
    return team.id
  }
  async register(input: Action) {
    const name = text(input.name, 24)
    this.invitation(input.code)
    const { login, secret } = await newLogin(input)
    return this.atomic(() => {
      check(!this.db.prepare('SELECT 1 FROM accounts WHERE login=?').get(login), '账号已被使用')
      const user = uid()
      this.db.prepare('INSERT INTO accounts VALUES(?,?,?,?)').run(user, name, login, secret)
      this.join(user, name, input.code)
      return this.issue(user)
    })
  }
  async login(input: Action) {
    const login = text(input.login, 40, 3).toLowerCase(),
      password = text(input.password, 128, 10)
    const account = this.db.prepare('SELECT * FROM accounts WHERE login=?').get(login) as Account | undefined
    const [salt, key] = (account?.secret || 'unknown:').split(':')
    const candidate = (await derive(password, salt, 64)) as Buffer
    allow(
      account &&
        key &&
        timingSafeEqual(candidate, Buffer.from(key, 'hex')) &&
        this.account(account.id).secret === account.secret,
      '账号或密码不正确',
    )
    return this.issue(account.id)
  }
  space(user: string, teamId: string) {
    const record = this.db.prepare('SELECT body FROM spaces WHERE id=?').get(text(teamId))
    const team = parse<Space>(required(record, '未找到这个团队'))
    const me = team.members.find((m) => m.id === user)
    allow(me, '不能访问此团队，请向管理员申请加入')
    // The deployment allowlist has priority over saved grants and old versions.
    const registered = new Set(teamSources(team.id, this.registry.sources(team.id)).map((s) => s.id))
    team.directory = this.registry.directory(team.id)
    for (const s of team.services) {
      if ((s.type === 'http' || s.type === 'ragflow') && !registered.has(s.source)) {
        s.enabled = false
        s.allowed = []
        s.allowSkills = false
        s.offersSkills = false
        s.capabilities = []
      }
    }
    bindPolicySources(this, team)
    bindDistributedSkills(this, team)
    return { team, me }
  }
  write(team: Space) {
    const members = new Set(team.members.map((m) => m.id))
    if (team.absences)
      team.absences = team.absences.filter(
        (a) => members.has(a.user) && (!a.delegate || members.has(a.delegate)),
      )
    if (team.business)
      for (const rule of team.business.rules) {
        const gone = new Set([...rule.people, ...rule.approvers].filter((id) => !members.has(id)))
        if (!gone.size) continue
        rule.people = rule.people.filter((id) => members.has(id))
        rule.approvers = rule.approvers.filter((id) => members.has(id))
        for (const id of gone) if (rule.scopes) delete rule.scopes[id]
        if (!rule.people.length || !rule.approvers.length) rule.enabled = false
        rule.revision = ++team.business.revision
      }
    this.revision++
    this.touch(team.id)
    for (const r of team.reviews || []) {
      if (r.status !== 'pending') continue
      const agent = team.agents.find((a) => a.id === r.agent)
      const config = r.restore ? agent?.releases.find((v) => v.v === r.restore)?.config : agent?.draft
      if (
        !agent ||
        !config ||
        !r.proof ||
        (r.releaseRev || 0) !== (agent.releaseRev || 0) ||
        r.rev !== agent.rev ||
        r.checkRev !== (agent.checkRev || 0) ||
        r.hash !== trialHash(team, config, agent.id) ||
        r.members.some((id) => !team.members.some((m) => m.id === id)) ||
        !team.members.some(
          (m) =>
            m.id === r.user &&
            isEditor(m.role) &&
            config.skills.every(({ id }) => team.skills.some((s) => s.id === id && skillRight(s, m, 'bind'))),
        )
      ) {
        r.status = 'expired'
        r.decided = Date.now()
        r.reason = '配置、权限或测试集已变更'
      }
    }
    refreshAssignments(team)
    trackGrantChanges(this.db, team)
    // Preserve the team's original rowid, which also determines the initial team order.
    this.db
      .prepare('INSERT INTO spaces VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(team.id, JSON.stringify({ ...team, directory: undefined }))
    this.db.prepare('DELETE FROM memberships WHERE team=?').run(team.id)
    for (const m of team.members)
      if (!m.digital) this.db.prepare('INSERT INTO memberships VALUES(?,?)').run(m.id, team.id)
  }
  audit(teamId: string, event: Audit) {
    this.touch(teamId)
    this.db.prepare('INSERT INTO audit VALUES(?,?)').run(teamId, JSON.stringify(event))
  }
  runs(teamId: string) {
    return this.db
      .prepare('SELECT body FROM runs WHERE team=? ORDER BY at DESC, rowid DESC LIMIT 300')
      .all(teamId)
      .map((r) => parse<Run>(r))
  }
  private draftRuns(teamId: string, agentId: string) {
    return this.db
      .prepare(
        "SELECT body FROM runs WHERE team=? AND json_extract(body,'$.agentId')=? AND json_extract(body,'$.v') IS NULL ORDER BY at DESC, rowid DESC",
      )
      .all(teamId, agentId)
      .map((r) => parse<Run>(r))
  }
  today(teamId: string) {
    return todayCalls(this, teamId)
  }
  saveRun(teamId: string, run: Run) {
    this.db
      .prepare('INSERT INTO runs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(run.id, run.at, teamId, JSON.stringify(run))
  }
  async finishRun(teamId: string, run: Run) {
    if (this.telemetry) run.telemetryId ??= traceKey(run.trace || run.id)
    this.saveRun(teamId, run)
    if (this.control) await this.control.flush()
    this.telemetry?.record(teamId, run)
  }
  state(user: string, teamId?: string): State {
    const profile = this.profile(user)
    const operator = !!profile.operator
    const { team, me } = this.space(user, teamId || required(profile.teams[0], '当前账号尚未加入团队').id)
    const owner = me.role === 'owner',
      canRead = me.role !== 'member'
    const current = new Map(team.agents.map((a) => [a.id, trialHash(team, a.draft, a.id)]))
    const checks = new Map(
      team.agents.flatMap((a) => (a.checks || []).map((c) => [a.id + '/' + c.id, fingerprint(c)] as const)),
    )
    const recent = this.runs(team.id)
    if (canRead && recent.length >= 300) {
      const present = new Set(recent.map((r) => r.id))
      const needed = new Set<string>()
      for (const agent of team.agents) {
        for (const r of this.draftRuns(team.id, agent.id)) {
          if (r.rev !== agent.rev || r.hash !== current.get(agent.id)) continue
          if (!canPublish(me.role) && r.user !== user) continue
          const proof = agent.id + '/' + (r.checkStamp || 'trial') + '/' + (r.status === 'done')
          if (needed.has(proof)) continue
          if (r.checkStamp && checks.get(r.agentId + '/' + r.checkId) !== r.checkStamp) continue
          needed.add(proof)
          if (!present.has(r.id)) recent.push(r)
        }
      }
    }
    // Scope checks depend on grants and access epochs removed by projectSpace.
    const visibleRuns = recent.filter(runVisibility(this, team, me))
    return {
      me: profile,
      staffStamp: owner ? staffStamp(team) : undefined,
      stamp: this.stamps.get(team.id) || this.boot,
      role: me.role,
      badge: {
        staff: staffAttention(team, me, this.db),
        reviews: (team.reviews || []).filter(
          (r) => r.status === 'pending' && (canPublish(me.role) || r.user === user),
        ).length,
        tasks: Number(
          this.db
            .prepare(
              "SELECT count(*) AS n FROM jobs WHERE team=? AND status='approval' AND json_extract(body,'$.assignedReviewer')=?",
            )
            .get(team.id, user)?.n,
        ),
        contributions: canPublish(me.role)
          ? Number(
              this.db
                .prepare("SELECT count(*) AS n FROM catalog WHERE team=? AND status='pending'")
                .get(team.id)?.n,
            )
          : 0,
      },
      team: projectSpace(team, me, operator),
      providers: this.providers(team.id),
      sources: owner ? teamSources(team.id, this.registry.sources(team.id)) : [],
      runs: visibleRuns.map((r) => ({
        ...projectRun(r, operator),
        currentDraft:
          canRead &&
          !r.qualityVersion &&
          current.get(r.agentId) === r.hash &&
          team.agents.some((a) => a.id === r.agentId && a.rev === r.rev),
        currentCheck:
          canRead &&
          !r.qualityVersion &&
          team.agents.some((a) => a.id === r.agentId && (a.checkRev || 0) === (r.checkRev || 0)) &&
          !!r.checkStamp &&
          checks.get(r.agentId + '/' + r.checkId) === r.checkStamp,
      })),
      today: this.today(team.id),
      audits: canRead
        ? this.db
            .prepare(
              'SELECT body FROM ' + auditSource(operator) + ' WHERE team=? ORDER BY rowid DESC LIMIT 200',
            )
            .all(team.id)
            .map((r) => parse<Audit>(r))
        : [],
    }
  }
  reviewDeadlines(now = Date.now()) {
    const rows = this.db.prepare("SELECT body FROM spaces WHERE json_array_length(body,'$.reviews')>0").all()
    for (const row of rows) {
      const team = parse<Space>(row)
      if (!team.reviews?.some((r) => r.status === 'pending' && (!r.assigned || (r.deadline || 0) <= now)))
        continue
      team.directory = this.registry.directory(team.id)
      const previous = JSON.stringify(team.reviews)
      refreshAssignments(team, now)
      if (JSON.stringify(team.reviews) === previous) continue
      this.write(team)
      this.audit(team.id, {
        by: '系统',
        at: now,
        action: '审批提醒与转交',
        target: '发布申请',
        detail: '按当前资格重新核对',
      })
    }
  }
  private changeConnection(team: Space, actorId: string, name: string, input: Action) {
    const op = input.op
    const finish = beginImpact(this, actorId, team, input)
    const before = this.registry.list(team.id).find((c) => c.id === input.id)
    const { action, item } = this.registry.change(team.id, input)
    recordModelPrice(
      this,
      team.id,
      actorId,
      before,
      op === 'connector.remove' ? undefined : item,
      input.reason,
    )
    if (item.kind === 'responses' || item.kind === 'chat') {
      team.modelStamps ??= {}
      team.modelStamps[item.id] = item.at
    }
    for (const s of team.services)
      if (s.source === item.id) {
        s.at = Math.max(s.at + 1, Date.now())
        s.connectionRev = (s.connectionRev || 0) + 1
        if (!item.enabled || op === 'connector.remove') {
          s.allowSkills = false
          s.allowed = []
          s.enabled = false
        }
      }
    team.directory = this.registry.directory(team.id)
    if (op === 'connector.remove' && team.models.includes(item.id)) {
      check(team.defaultModel !== item.id, '请先修改团队默认模型')
      team.models = team.models.filter((m) => m !== item.id)
    }
    this.write(team)
    this.audit(team.id, { at: Date.now(), by: name, action, target: item.name, detail: item.kind })
    finish()
    return item.id
  }
  // The operations view is deliberately separate from member state. Deployment
  // privileges do not allow reading drafts, documents, logs, or conversations.
  platform(user: string, input: Action) {
    allow(this.registry.operator(user), '仅部署管理员可管理团队资源')
    const actor = this.account(user)
    const op = text(input.op)
    if (op === 'list') {
      const teams: PlatformTeam[] = this.db
        .prepare('SELECT body FROM spaces ORDER BY rowid')
        .all()
        .map((row) => {
          const t = parse<Space>(row)
          return {
            id: t.id,
            name: t.name,
            members: t.members.length,
            agents: t.agents.length,
            live: t.agents.filter((a) => a.live != null).length,
            connections: this.registry.list(t.id).length,
            today: this.today(t.id),
            budget: t.budget,
            ceiling: t.ceiling || 0,
          }
        })
      const accounts = Number(this.db.prepare('SELECT count(*) AS n FROM accounts').get()?.n)
      const pending = Number(
        this.db
          .prepare("SELECT count(*) AS n FROM jobs WHERE status IN ('approval','scheduled','queued')")
          .get()?.n,
      )
      const active = Number(this.db.prepare("SELECT count(*) AS n FROM jobs WHERE status='running'").get()?.n)
      const local = this.providers(teams[0]?.id || '').some((p) => p.provider === 'local' && p.ready)
      return {
        teams,
        accounts,
        pending,
        active,
        local,
        oidc: !!(process.env.MIRA_OIDC_ISSUER && process.env.MIRA_OIDC_CLIENT_ID),
        broker: !!targets().length,
      } satisfies PlatformInfo
    }
    const id = text(input.team)
    const team = parse<Space>(
      required(this.db.prepare('SELECT body FROM spaces WHERE id=?').get(id), '找不到目标团队'),
    )
    if (op === 'connections')
      return {
        connections: this.registry.list(team.id),
        targets: targets(),
        name: team.name,
        defaultModel: team.defaultModel,
      }
    return this.atomic(() => {
      if (op === 'ceiling') {
        check((team.ceiling || 0) === input.previous, '平台上限已变化，请刷新后重试', 409)
        team.ceiling = number(input.ceiling, 10000, 0)
        team.directory = this.registry.directory(team.id)
        this.write(team)
        this.audit(id, {
          at: Date.now(),
          by: actor.name,
          action: '分配平台额度',
          target: team.name,
          detail: team.ceiling ? '每日最多 ' + team.ceiling + ' 次' : '取消平台上限',
        })
        return { ok: true }
      }
      check(op.startsWith('connector.'), '无效的平台操作')
      return { result: this.changeConnection(team, user, actor.name, input) }
    })
  }
  execute(user: string, input: Action, discovered?: Service, login?: string) {
    return this.atomic(() => {
      const { op } = input
      const { name } = this.account(user)
      if (op === 'team.create') {
        const team = newSpace(text(input.name, 30), { id: user, name, role: 'owner' }, 'local')
        this.write(team)
        this.audit(team.id, { at: Date.now(), by: name, action: '创建团队', target: team.name, detail: '' })
        return team.id
      }
      if (op === 'team.join') return this.join(user, name, input.code)
      const { team, me } = this.space(user, input.team)
      refreshAssignments(team)
      if (op === 'invite') {
        allow(me.role === 'owner')
        check(['publisher', 'editor', 'member'].includes(input.role))
        const code = randomBytes(18).toString('base64url')
        this.db
          .prepare('INSERT INTO invites VALUES (?,?,?,?)')
          .run(digest(code), team.id, input.role, Date.now() + 86400000)
        this.audit(team.id, {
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
        this.db.prepare('DELETE FROM invites WHERE team=?').run(team.id)
        this.audit(team.id, {
          at: Date.now(),
          by: name,
          action: '撤销未使用的邀请',
          target: team.name,
          detail: '',
        })
        return
      }
      if (op.startsWith('connector.')) {
        allow(me.role === 'owner' && this.registry.operator(user), '仅部署管理员可以登记连接')
        return this.changeConnection(team, user, name, input)
      }
      if (op.startsWith('kb.')) {
        const finish = beginImpact(this, user, team, input)
        const { action, target, detail, result } = this.knowledge.modify(team, me, input)
        if (op === 'kb.save' && input.upload !== undefined) {
          const doc = required(
            team.services.find((s) => s.id === input.id)?.documents?.find((d) => d.id === result),
          )
          claim(this, input.upload, team.id, user, login, 'document', doc.id, input.id, doc.v, {
            name: doc.name,
            text: input.content,
          })
        }
        this.write(team)
        finish()
        if (op === 'kb.remove') documentRemoved(this, team.id, input.id, input.doc)
        this.audit(team.id, { at: Date.now(), by: name, action, target, detail })
        return result
      }
      if (op.startsWith('catalog.')) {
        const result = editCatalog(this, team, me, input, discovered)
        this.write(team)
        return result
      }
      let origin: string | undefined
      if (op === 'skill.save' && input.receipt) {
        const proof = required(
          this.db
            .prepare('SELECT hash,origin FROM skillReceipts WHERE id=? AND user=? AND team=? AND expires>?')
            .get(text(input.receipt), user, team.id, Date.now()),
          '来源凭证已过期，请重新导入',
        )
        const hash = fingerprint([
          text(input.slug),
          text(input.description, 1024),
          text(input.content, 8000),
          resources(input.files),
        ])
        origin = String(proof.origin) + (proof.hash === hash ? '' : ' · 已修改')
        this.db.prepare('DELETE FROM skillReceipts WHERE id=?').run(input.receipt)
      }
      if (op === 'rating') {
        const run = parse<Run>(
          required(
            this.db.prepare('SELECT body FROM runs WHERE team=? AND id=?').get(team.id, text(input.id)),
          ),
        )
        allow(run.user === user && run.status === 'done')
        check(['good', 'bad', ''].includes(input.rating))
        run.rating = input.rating || undefined
        this.saveRun(team.id, run)
        return
      }
      // Evidence must not disappear when other people run more than the overview limit.
      const proofId =
        op === 'review.decide'
          ? team.reviews?.find((r) => r.id === input.id)?.agent
          : ['agent.publish', 'agent.review', 'agent.rollback'].includes(op)
            ? input.id
            : undefined
      const runs = proofId ? this.draftRuns(team.id, text(proofId)) : []
      const finish = beginImpact(this, user, team, input)
      const leaving = op === 'member.remove' ? team.members.find((m) => m.id === input.id) : undefined
      const wasShared =
        (op === 'skill.save' || op === 'skill.toggle') &&
        team.skills.some((s) => s.id === input.id && s.scope === 'team')
      const { event, result } = change(
        { team, me, providers: this.providers(team.id), runs, discovered, origin },
        input,
      )
      if (wasShared && !team.skills.some((s) => s.id === input.id && s.enabled && s.scope === 'team'))
        withdrawSkill(this, team, input.id, me.name)
      if (op === 'team.transfer') this.db.prepare('DELETE FROM invites WHERE team=?').run(team.id)
      this.write(team)
      finish()
      if (leaving) {
        leaveNotices(this, team.id, leaving.id)
        memberDeparted(this, team.id, leaving.id, leaving)
      }
      this.audit(team.id, event)
      return result
    })
  }
}
