import { storageQueries } from './repository.generated.ts'
import {
  beginWrite,
  commitWrite,
  installStore,
  installOwnership,
  installTerminal,
  installJobEvents,
  installPolicyDoc,
  initLibraryRegistry,
  openStore,
  rollbackWrite,
} from './schema.ts'
import { executeAction } from '../../modules/actions/public.ts'
import { platform } from '../../modules/platform/public.ts'
import { EnterprisePlatform } from '../../modules/tenant-knowledge/public.ts'
import type { Workspace } from './workspace.ts'
import { parse } from './row.ts'
import { recordCleanup } from '../../modules/job-events/public.ts'
import { refreshAssignments } from '../../domain/agent-releases.ts'
import { initFiles, expireFiles } from '../../modules/files/public.ts'
import { initOperations, recoverOperations } from '../../modules/operations/public.ts'
import { initGateway, gatewayAvailable } from '../../modules/gateway/public.ts'
import { initExportPolicy, initIncident, initImpact } from '../../modules/governance/public.ts'
import { initLogs, projectRun, runVisibility } from '../../modules/logs/public.ts'
import { initQuality } from '../../modules/quality/public.ts'
import { todayCalls, recoverBilling, initBilling } from '../../modules/billing/public.ts'
import { initNotify, initInbox } from '../../modules/inbox/public.ts'
import { initRetention } from '../../modules/retention/public.ts'
import { initSkillDistribution, bindDistributedSkills } from '../../modules/skills/public.ts'
import {
  recoveryOperator,
  initRecovery,
  withRecoveryLedger,
  trackGrantChanges,
} from '../../modules/recovery-guard/public.ts'
import {
  bindPlatformLibrary,
  platformLibraryState,
  storedServices,
  Knowledge,
} from '../../modules/knowledge/public.ts'
import { bindPolicySources } from '../../modules/library-access/public.ts'
import { telemetry, traceKey } from '../telemetry/telemetry.ts'
import type { PostgresControl } from './postgres.ts'
import type { Connection } from './repository.ts'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { Profile } from '@mira/contracts/identity'
import type { Service } from '@mira/contracts/mcp'
import type { Model } from '@mira/contracts/models'
import { uid, required, allow, check, text, digest, trialHash, fingerprint } from '../../domain/core.ts'
import { skillRight } from '@mira/domain/skill-access'
import { newSpace } from './examples.ts'
import { staffAttention, staffStamp } from '../../modules/staff/public.ts'
import { joinTeam, projectSpace } from '../../modules/teams/public.ts'
import { teamSources } from '../../modules/mcp/public.ts'
import { Registry, type Exchange, type Identity } from '../../modules/connections/public.ts'
import {
  type Space,
  type State,
  type Run,
  type Audit,
  type Action,
  canPublish,
  isEditor,
} from '@mira/domain/types'
import { providers } from '../../modules/models/public.ts'

const derive = promisify(scrypt)

type Account = { id: string; name: string; login: string; secret: string }
function sessionLifetime() {
  const gated =
    !!process.env.MIRA_ORIGIN || process.env.MIRA_REQUIRE_LOGIN === '1' || !!process.env.MIRA_STUDIO_PLATFORM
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
export class Store implements Workspace {
  readonly enterprise = EnterprisePlatform.configured()
  db: Connection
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
        storageQueries(this.db).hasSessionsByDigestUser({ digest: key, user, expires: Date.now() }),
      '本次企业登录已失效，请重新登录后提交任务',
    )
    return g
  }
  private readonly stamps = new Map<string, string>()
  touch(team: string) {
    this.stamps.set(team, uid())
  }
  private viewStamp(team: string, user: string) {
    const stamp = this.stamps.get(team) || this.boot
    if (!this.enterprise) return stamp
    const library = this.enterprise.service(team, user)
    return fingerprint([stamp, this.enterprise.view(team, user), library?.id, library?.at, library?.name])
  }
  sync(user: string, team: string, stamp?: string) {
    allow(
      storageQueries(this.db).hasMembershipsByUserTeam({ user, team: text(team) }),
      '团队权限已变更，请返回工作空间',
    )
    return { changed: stamp !== this.viewStamp(team, user) }
  }
  readonly sessionSeconds = sessionLifetime()
  registry: Registry
  knowledge: Knowledge
  providers: (id: string) => Model[]
  // Drills always create a separate connection without the live telemetry sink.
  createRecoveryStore(file: string, available: typeof providers) {
    const store = new Store(file, available)
    store.telemetry = undefined
    return store
  }
  constructor(file: string, available = providers) {
    const db = (this.db = openStore(file))
    this.registry = new Registry(db, file, recoveryOperator)
    this.knowledge = new Knowledge(db)
    this.providers = (team) => [...available(team), ...this.registry.models(team)]
    installStore(db)
    initRecovery(db)
    installJobEvents(db)
    installOwnership(db)
    installTerminal(db)
    initImpact(db)
    initInbox(db)
    initNotify(db)
    initRetention(db)
    initSkillDistribution(db)
    initBilling(db)
    initQuality(db)
    installPolicyDoc(db)
    initLibraryRegistry(db)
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
    storageQueries(db).removeSessions({ expires: Date.now() })
    const end = Date.now() + this.sessionSeconds * 1000
    storageQueries(db).updateSessionsExpires({ expires: end })
    storageQueries(db).removeInvites({ expires: Date.now() })
  }
  recoverInterruptedRuns(): void {
    if (!this.db.isTransaction) return this.atomic(() => this.recoverInterruptedRuns())
    storageQueries(this.db).updateRunsBody({})
    storageQueries(this.db).updateRunsBodyForRecoverInterruptedRuns({})
    recoverBilling(this)
    recoverOperations(this)
  }
  pendingCleanup() {
    return storageQueries(this.db)
      .listRunsBody({})
      .map((r) => parse<Run>(r))
  }
  confirmCleanup(rows: Run[], pending: Set<string>): void {
    if (!this.db.isTransaction) return this.atomic(() => this.confirmCleanup(rows, pending))
    const update = storageQueries(this.db).updateRunsBodyById
    for (const r of rows) {
      const a = r.isolation
      if (!a || (!a.worker && !a.receipt) || pending.has(a.worker || '') || pending.has(a.receipt || ''))
        continue
      if (a.remote?.length) {
        const refs = JSON.stringify(a.remote)
        storageQueries(this.db).updateRunsBodyByIdForConfirmCleanup({ refs, id: r.id })
        if (!a.remote.every((ref) => ref.closed)) continue
      }
      if (update({ state: a.policyChecked ? 'released' : 'failed', id: r.id }).changes && r.job) {
        const team = storageQueries(this.db).getRunsTeamById({ id: r.id })?.team
        if (team) recordCleanup(this.db, String(team), r)
      }
    }
  }
  atomic<T>(fn: () => T) {
    beginWrite(this.db)
    try {
      const result = withRecoveryLedger(this.db, fn)
      commitWrite(this.db)
      return result
    } catch (error) {
      rollbackWrite(this.db)
      throw error
    }
  }
  account(id: string) {
    return required(storageQueries(this.db).getAccountsById({ id }) as Account | undefined)
  }
  session(ticket: string) {
    const row = storageQueries(this.db).getSessionsUserByDigest({
      digest: digest(ticket),
      expires: Date.now(),
    })
    return row?.user
  }
  issue(user: string) {
    // Service identities never own interactive sessions.
    this.account(user)
    const token = randomBytes(32).toString('base64url')
    storageQueries(this.db).addSessions({
      digest: digest(token),
      user,
      expires: Date.now() + 1000 * this.sessionSeconds,
    })
    return { token, user, age: this.sessionSeconds }
  }
  logout(token: string) {
    this.grants.delete(digest(token))
    storageQueries(this.db).removeSessionsByDigest({ digest: digest(token) })
  }
  onboard() {
    return this.atomic(() => {
      const id = uid(),
        name = '本地用户'
      storageQueries(this.db).addAccounts({ id, name })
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
    const teams = storageQueries(this.db)
      .listSpacesBodyByUser({ user })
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
    const row = storageQueries(this.db).getFederationSubjectIssuerByUser({ user })
    return {
      user,
      team,
      trace,
      issuer: row?.issuer,
      subject: row?.subject,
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
      const old = storageQueries(this.db).getFederationUserByIssuerSubject({ issuer, subject })
      if (old) return this.issue(String(old.user))
      allow(code, '首次登录需要团队邀请码')
      const id = uid()
      storageQueries(this.db).addAccountsForFederated({ id, name: text(name, 24), login: 'sso/' + id })
      storageQueries(this.db).addFederation({ issuer, subject, user: id })
      joinTeam(this, id, name, code)
      return this.issue(id)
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
      if (login) check(!storageQueries(this.db).getAccountsIdByLogin({ login, id: user }), '账号已被使用')
      storageQueries(this.db).updateAccountsNameLoginById({ name, login, secret, id: user })
      for (const t of this.profile(user).teams) {
        const { team, me } = this.space(user, t.id)
        me.name = name
        this.write(team)
      }
    })
  }
  async login(input: Action) {
    const login = text(input.login, 40, 3).toLowerCase(),
      password = text(input.password, 128, 10)
    const account = storageQueries(this.db).getAccountsByLogin({ login }) as Account | undefined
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
    const record = storageQueries(this.db).getSpacesBodyById({ id: text(teamId) })
    const team = parse<Space>(required(record, '未找到这个团队'))
    const me = team.members.find((m) => m.id === user)
    allow(me, '不能访问此团队，请向管理员申请加入')
    // The deployment allowlist has priority over saved grants and old versions.
    const registered = new Set(teamSources(team.id, this.registry.sources(team.id)).map((s) => s.id))
    team.directory = this.registry.directory(team.id)
    for (const s of team.services) {
      if ((s.type === 'http' || s.type === 'ragflow' || s.type === 'external') && !registered.has(s.source)) {
        s.enabled = false
        s.allowed = []
        s.allowSkills = false
        s.offersSkills = false
        s.capabilities = []
      }
    }
    if (this.enterprise) {
      const library = this.enterprise.service(team.id, user)
      if (library && !me.digital) team.services.push(library)
    } else bindPlatformLibrary(this, team)
    bindPolicySources(this.db, team)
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
    for (const s of team.services)
      if (!s.homeTeam && !s.policy?.retired) for (const g of s.policy?.shares || []) this.touch(g.team)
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
    storageQueries(this.db).saveSpaces({
      id: team.id,
      body: JSON.stringify({ ...team, services: storedServices(team), directory: undefined }),
    })
    storageQueries(this.db).removeMembershipsByTeam({ team: team.id })
    for (const m of team.members)
      if (!m.digital) storageQueries(this.db).addMemberships({ user: m.id, team: team.id })
  }
  audit(teamId: string, event: Audit) {
    this.touch(teamId)
    storageQueries(this.db).addAudit({ team: teamId, body: JSON.stringify(event) })
  }
  runs(teamId: string) {
    return storageQueries(this.db)
      .listRunsBodyByTeam({ team: teamId })
      .map((r) => parse<Run>(r))
  }
  draftRuns(teamId: string, agentId: string, limit = -1) {
    return storageQueries(this.db)
      .listRunsBodyByTeamForDraftRuns({ team: teamId, agentId, take: limit })
      .map((r) => parse<Run>(r))
  }
  today(teamId: string) {
    return todayCalls(this, teamId)
  }
  saveRun(teamId: string, run: Run) {
    storageQueries(this.db).saveRuns({ id: run.id, at: run.at, team: teamId, body: JSON.stringify(run) })
  }
  async finishRun(teamId: string, run: Run) {
    if (this.telemetry) run.telemetryId ??= traceKey(run.trace || run.id)
    this.saveRun(teamId, run)
    if (this.control) await this.control.flush()
    this.telemetry?.record(teamId, run)
  }
  state(user: string, teamId?: string, skillIndexOnly = false): State {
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
      stamp: this.viewStamp(team.id, user),
      role: me.role,
      badge: {
        staff: staffAttention(team, me, this.db),
        reviews: (team.reviews || []).filter(
          (r) => r.status === 'pending' && (canPublish(me.role) || r.user === user),
        ).length,
        tasks: Number(storageQueries(this.db).getJobsNByTeamStatus({ team: team.id, user })?.n),
        contributions: canPublish(me.role)
          ? Number(storageQueries(this.db).getCatalogNByTeamStatus({ team: team.id })?.n)
          : 0,
      },
      ...(this.enterprise
        ? { enterprise: this.enterprise.view(team.id, user) }
        : { libraryPlatform: platformLibraryState(this, user, team) }),
      gatewayLab: gatewayAvailable(),
      team: projectSpace(team, me, operator, skillIndexOnly),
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
        ? storageQueries(this.db)
            .listAuditBodyByTeam({ operator: Number(operator), team: team.id })
            .map((r) => parse<Audit>(r))
        : [],
    }
  }
  reviewDeadlines(now = Date.now()) {
    const rows = storageQueries(this.db).listSpacesBody({})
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
  platform(user: string, input: Action) {
    return platform(this, user, input)
  }
  execute(user: string, input: Action, discovered?: Service, login?: string) {
    return this.atomic(() => executeAction(this, user, input, discovered, login))
  }
}
