import type { Db03Budget } from '../budget/public.ts'
import { TrialJudge } from './trial-check.ts'
import { planEvidence } from './plan.ts'
import { validateBrief, protectBrief, checkRecipient } from './brief.ts'
import { isToolSet } from '@mira/contracts/tool-binding'
import type { Views } from '../core/public.ts'
import {
  isAgentSample,
  type AgentSample,
  agentPageSize,
  isAgentListQuery,
} from '@mira/contracts/agent-studio'
import {
  Database,
  Failure,
  type Json,
  type Db03Actor,
  type Routes,
  asObject,
  bool,
  changed,
  choice,
  conflict,
  digest,
  found,
  hash,
  sha256,
  id,
  list,
  only,
  positive,
  revision,
  shape,
  space,
  string,
  text,
  write,
} from '../core/public.ts'
import { plain } from '../content/public.ts'
import type { Db03Model } from '../model/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Knowledge } from '../knowledge/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import { binding, type AgentContent } from './agent-content.ts'
import type { Collaborators } from './collaborators.ts'

function validate(config: Json, complete: boolean) {
  only(
    config,
    'prompt',
    'soul',
    'execution',
    'delivery',
    'environmentId',
    'model',
    'skills',
    'tools',
    'collaborators',
    'knowledgeRevision',
    'brief',
  )
  if (('prompt' in config && 'soul' in config) || Object.values(config).includes(null))
    throw Failure.invalid()
  validateBrief(config, complete)
  if (
    complete &&
    (!config.model ||
      !config.environmentId ||
      !config.execution ||
      !config.delivery ||
      (!config.soul && !String(config.prompt ?? '').trim()))
  )
    throw new Failure(409, 'INCOMPLETE_DRAFT')
  if ('prompt' in config) plain(string(config, 'prompt'), 6000)
  for (const key of ['model', 'soul']) {
    if (!(key in config)) continue
    const binding = asObject(config[key])
    shape(binding, 'id', 'version')
    id(binding, 'id')
    positive(binding, 'version')
  }
  if ('environmentId' in config) id(config, 'environmentId')
  if ('execution' in config) choice(config, 'execution', 'answer', 'auto', 'flow')
  if ('delivery' in config) choice(config, 'delivery', 'stream', 'whole')
  if ('knowledgeRevision' in config) positive(config, 'knowledgeRevision')
  if (!isToolSet(config.tools)) throw Failure.invalid()
  for (const key of ['skills', 'collaborators']) {
    if (!(key in config)) continue
    const seen = new Set<string>(),
      collaborator = key === 'collaborators'
    for (const raw of list(config, key, collaborator ? 2 : 32)) {
      const target = asObject(raw)
      if (collaborator) {
        only(target, 'agentId', 'basisId', 'version', 'required', 'inventory')
        if ('inventory' in target) bool(target, 'inventory')
        id(target, 'basisId')
        bool(target, 'required')
      } else shape(target, 'id', 'version')
      positive(target, 'version')
      const name = id(target, collaborator ? 'agentId' : 'id')
      if (seen.has(name)) throw Failure.invalid()
      seen.add(name)
    }
  }
}

export class Db03Agents {
  static readonly ROUTES: Routes = {
    agents: [
      'save',
      'delete',
      'start',
      'rollback',
      'list',
      'draft',
      'diff',
      'samples',
      'setSamples',
      'options',
    ],
  }
  private readonly db: Database
  private readonly access: Db03Access
  readonly assets: AgentContent
  private readonly models: Db03Model
  private readonly runtime: Db03Runtime
  private readonly knowledge: Db03Knowledge | null
  private readonly budget: Db03Budget
  readonly collaborators: Collaborators

  constructor(
    db: Database,
    access: Db03Access,
    assets: AgentContent,
    models: Db03Model,
    runtime: Db03Runtime,
    knowledge: Db03Knowledge | null,
    collaborators: Collaborators,
    budget: Db03Budget,
  ) {
    this.db = db
    this.access = access
    this.assets = assets
    this.models = models
    this.runtime = runtime
    this.knowledge = knowledge
    this.collaborators = collaborators
    this.budget = budget
  }
  handle(a: Db03Actor, op: string, input: Json): object {
    const { db, access } = this
    space(a)
    if (['agents.save', 'agents.start', 'agents.rollback'].includes(op))
      return access.command(
        a,
        op,
        input,
        () => this.save(a, op, input),
        op,
        (receipt) => {
          access.require(a, 'agents.save')
          this.draft(a, id(receipt, 'agentId'), id(receipt, 'draftId'))
        },
      )
    if (op === 'agents.delete')
      return access.command(a, op, input, () => {
        write(input, 'agentId', 'draftId')
        const row = this.draft(a, id(input, 'agentId'), id(input, 'draftId'))
        revision(input, row.draft_rev)
        changed(
          db.release.agentArchive({
            tenantId: a.tenant,
            draftId: row.draft_id,
            draftRev: row.draft_rev,
            author: a.actor,
            spaceId: space(a),
            agentId: row.agent_id,
          }),
        )
        return { archived: true }
      })
    if (op === 'agents.setSamples')
      return access.resourceCommand(a, op, input, () => this.changeSamples(a, input))
    return db.transaction(() => {
      access.require(a, op === 'agents.options' ? 'agents.save' : op)
      if (op === 'agents.list') return this.page(a, input)
      const agent = id(input, 'agentId')
      if (op === 'agents.options') {
        shape(input, 'agentId')
        return this.options(a, agent)
      }
      if (op === 'agents.draft') {
        shape(input, 'agentId', 'draftId')
        const row = this.draft(a, agent, id(input, 'draftId'))
        return { config: this.assets.config(a, row), revision: row.draft_rev, title: row.title }
      }
      if (op === 'agents.samples') {
        shape(input, 'agentId')
        this.ownSpace(a, agent)
        return this.samples(a, agent)
      }
      if (op === 'agents.diff') {
        shape(input, 'agentId', 'before', 'after')
        access.require(a, 'agents.draft')
        const before = this.assets.config(a, this.draft(a, agent, id(input, 'before')))
        const after = this.assets.config(a, this.draft(a, agent, id(input, 'after')))
        const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
        return { changed: keys.filter((key) => digest(before[key] ?? null) !== digest(after[key] ?? null)) }
      }
      throw Failure.invisible()
    })
  }

  private page(a: Db03Actor, input: Json) {
    if (!isAgentListQuery(input)) throw Failure.invalid()
    const { db, access } = this,
      { kind, state, pageToken } = input,
      size = agentPageSize(input),
      s = space(a),
      { secrets, installationId } = access.config
    const scope = hash(
      'agents.list',
      installationId,
      a.tenant,
      s,
      a.actor,
      String(a.identityEpoch),
      String(access.member(a, s)),
      kind,
      state ?? '',
    )
    let cursor: Json | undefined
    if (pageToken) {
      const encoded = pageToken.slice(64)
      const sealed = Buffer.from(encoded, 'base64url')
      if (sealed.toString('base64url') !== encoded) throw Failure.invalid()
      try {
        cursor = secrets.open(scope, sealed, pageToken.slice(0, 64))
      } catch {
        throw Failure.invalid()
      }
    }
    // Each appended revision and each irreversible archive or withdrawal advances this list.
    const stamp = found(
      kind === 'drafts'
        ? db.release.agentDraftRevision({ tenantId: a.tenant, spaceId: s, author: a.actor })
        : db.release.agentVersionRevision({ tenantId: a.tenant, spaceId: s }),
    ).revision
    if (cursor && (cursor.revision !== stamp || positive(cursor, 'expiresMs') <= Date.now())) throw conflict()
    const beforeMs = cursor ? positive(cursor, 'ms') : Number.MAX_SAFE_INTEGER
    const beforeId = cursor ? id(cursor, 'id') : '~'
    const rows =
      kind === 'drafts'
        ? db.release.agentDrafts({
            tenantId: a.tenant,
            spaceId: s,
            author: a.actor,
            beforeMs,
            beforeDraftId: beforeId,
            take: size + 1,
          })
        : db.release.agentVersions({
            tenantId: a.tenant,
            spaceId: s,
            state: state ?? null,
            beforeMs,
            beforeAgentId: beforeId,
            beforeVersion: cursor ? positive(cursor, 'version') : Number.MAX_SAFE_INTEGER,
            take: size + 1,
          })
    const items = rows.slice(0, size)
    if (rows.length <= size) return { kind, items }
    const last = rows[size - 1]
    const key =
      'draftId' in last
        ? { ms: last.changedMs, id: last.draftId }
        : { ms: last.publishedMs, id: last.agentId, version: last.version }
    const bytes = Buffer.from(JSON.stringify({ ...key, revision: stamp, expiresMs: Date.now() + 900_000 }))
    return { kind, items, nextPageToken: sha256(bytes) + secrets.seal(scope, bytes).toString('base64url') }
  }

  private options(a: Db03Actor, agent: string) {
    const { access, db } = this,
      t = a.tenant,
      source = space(a)
    const owner = db.release.agentGet({ tenantId: t, agentId: agent })
    if (owner && source !== owner.space_id) throw Failure.invisible()
    const models: Json[] = [],
      environments: Json[] = []
    if (access.permissions(a).has('models.use')) {
      const settings = found(db.model.modelSettings({ tenantId: t }))
      for (const row of db.model.modelList({ tenantId: t })) {
        if (row.state !== 'enabled') continue
        const key = row.id,
          version = row.version
        try {
          this.models.authorize(a, { source, agent, id: key, version }, 'trial')
          models.push({
            id: key,
            version,
            preferred: key === settings.default_model_id && version === settings.default_model_ver,
          })
        } catch (error) {
          if (!(error instanceof Failure) || error.status >= 500) throw error
        }
      }
    }
    const preferred = db.release.agentDefaultEnvironment({ tenantId: t, spaceId: source })
    for (const row of db.runtime.runtimeBindings({ tenantId: t, spaceId: source, expiresMs: Date.now() })) {
      const environmentId = row.environmentId
      try {
        const revision = this.runtime.requireEnvironment(a, environmentId)
        environments.push({
          environmentId,
          revision,
          suiteId: row.suiteId,
          preferred: preferred?.environment_id === environmentId,
        })
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
      }
    }
    return { models, environments, received: this.assets.content.received(a) }
  }

  ownSpace(a: Db03Actor, agent: string) {
    const row = found(this.db.release.agentGet({ tenantId: a.tenant, agentId: agent }))
    if (space(a) !== row.space_id) throw Failure.invisible()
    return row
  }
  draft(a: Db03Actor, agent: string, key: string) {
    const row = found(this.db.release.agentDraft({ tenantId: a.tenant, draftId: key }))
    return this.requireDraft(a, agent, row)
  }
  private requireDraft(a: Db03Actor, agent: string, row: Views['AgentDraftView']) {
    if (space(a) !== row.space_id || row.archived || agent !== row.agent_id) throw Failure.invisible()
    if (a.actor !== row.author) throw Failure.forbidden()
    return row
  }
  creationDraft(
    a: Db03Actor,
    agentId: string,
    draftId: string,
  ): { title: string; revision: number; config: Json } {
    this.access.require(a, 'agents.draft')
    const tenantId = a.tenant
    const row = this.db.release.agentDraft({ tenantId, draftId })
    if (!row) {
      if (this.db.release.agentGet({ tenantId, agentId })) throw Failure.invisible()
      return { title: '', revision: 0, config: { tools: [] } }
    }
    if (row.archived || row.space_id !== space(a) || row.agent_id !== agentId) throw Failure.invisible()
    if (row.author !== a.actor) throw Failure.forbidden()
    return {
      title: row.title,
      revision: row.draft_rev,
      config: this.assets.config(a, row),
    }
  }
  dependencySkill(a: Db03Actor, binding: Json) {
    return this.assets.content.dependencySkill(a, binding)
  }
  saveCreation(a: Db03Actor, input: Json) {
    return this.save(a, 'agents.save', input, true).revision
  }
  saveUpgrade(
    a: Db03Actor,
    requestId: string,
    agentId: string,
    version: number,
    title: string,
    config: Json,
  ) {
    this.access.require(a, 'agents.start')
    const draftId = Database.id()
    this.save(
      a,
      'agents.save',
      { requestId, agentId, draftId, expectedRevision: 0, title, config },
      true,
      version,
    )
    return draftId
  }
  private save(
    a: Db03Actor,
    op: string,
    input: Json,
    fromCreation = false,
    upgradeFrom: number | null = null,
  ) {
    const { access, db } = this,
      t = a.tenant,
      s = space(a)
    access.require(a, 'agents.save')
    const agent = id(input, 'agentId'),
      draft = id(input, 'draftId'),
      now = Date.now()
    const previous = db.release.agentDraft({ tenantId: t, draftId: draft })
    if (previous) this.requireDraft(a, agent, previous)
    const next = revision(input, previous?.draft_rev ?? 0)
    let sourceVersion = previous ? previous.source_version : upgradeFrom
    let title: string, config: Json
    if (op === 'agents.save') {
      write(input, 'agentId', 'draftId', 'title', 'config')
      title = plain(text(input, 'title', 100), 100)
      config = asObject(input.config)
      if (!db.release.agentGet({ tenantId: t, agentId: agent })) {
        if (found(db.release.agentCount({ tenantId: t, spaceId: s })).n >= 250)
          throw new Failure(409, 'AGENT_LIMIT')
        changed(
          db.release.agentStart({
            tenantId: t,
            agentId: agent,
            spaceId: s,
            creator: a.actor,
            createdMs: now,
          }),
        )
      }
    } else {
      write(input, 'agentId', 'draftId', 'version')
      if (previous) throw conflict()
      sourceVersion = positive(input, 'version')
      const release = found(db.release.agentRelease({ tenantId: t, agentId: agent, version: sourceVersion }))
      if (a.actor !== release.publisher) throw Failure.forbidden()
      title = release.title
      config = this.assets.config(a, release)
    }
    this.ownSpace(a, agent)
    validate(config, false)
    protectBrief(
      config,
      previous && this.assets.config(a, previous).brief,
      fromCreation || op !== 'agents.save',
    )
    checkRecipient(db, access, a, config)
    if (Array.isArray(config.collaborators) && config.collaborators.length)
      this.collaborators.validate(a, agent, config, 0, false)
    if ('environmentId' in config) this.runtime.requireEnvironment(a, id(config, 'environmentId'))
    if ('model' in config) {
      access.require(a, 'models.use')
      this.models.authorize(a, binding(s, agent, config), 'trial')
    }
    if ('skills' in config || 'soul' in config) this.assets.content.checkReferences(a, config)
    const stamp = hash(s, agent, title, digest(config))
    const content = access.putContent(a, 'agent', config)
    changed(
      db.release.agentSave({
        draftId: draft,
        nextRevision: next,
        author: a.actor,
        title,
        contentId: content,
        digest: stamp,
        sourceVersion,
        changedMs: now,
        tenantId: t,
        spaceId: s,
        agentId: agent,
        expectedRevision: next - 1,
      }),
    )
    return { agentId: agent, draftId: draft, revision: next, digest: stamp }
  }

  judge(a: Db03Actor, sample: Json, run: string, config: Json) {
    return new TrialJudge(sample, run, config, a, this.assets.enterprise)
  }

  async refreshTools(a: Db03Actor, op: string, input: Json, activeTrial = false) {
    const required = this.db.transaction(() => {
      if (op === 'agents.readiness') this.access.require(a, 'agents.submit')
      else {
        this.access.require(a, op)
        if (
          !activeTrial &&
          this.db.access.accessReceipt({
            tenantId: a.tenant,
            actor: a.actor,
            action: op,
            requestId: id(input, 'requestId'),
          })
        )
          return false
      }
      const row =
        'reviewId' in input
          ? found(
              this.db.release.agentCandidate({
                tenantId: a.tenant,
                spaceId: space(a),
                reviewId: id(input, 'reviewId'),
              }),
            )
          : this.draft(a, id(input, 'agentId'), id(input, 'draftId'))
      const tools = this.assets.config(a, row).tools
      if (!isToolSet(tools)) throw Failure.invalid()
      return tools.length ? { tools, author: row.author } : null
    })
    if (required) {
      if (!this.assets.enterprise) throw Failure.unavailable()
      await this.assets.enterprise.refreshTools(a, required.author, required.tools)
    }
  }

  evidence(
    a: Db03Actor,
    draft: Views['AgentCandidateView'] | Views['AgentDraftView'],
    config: Json,
    sampleRevision: number,
  ) {
    validate(config, true)
    checkRecipient(this.db, this.access, a, config)
    const s = space(a),
      agent = draft.agent_id
    if (s !== draft.space_id) throw Failure.invisible()
    const grant = this.models.authorize(a, binding(s, agent, config), 'trial')
    const environment = this.runtime.requireEnvironment(a, id(config, 'environmentId'))
    let knowledge = '',
      tools = '',
      links = ''
    if ('knowledgeRevision' in config) {
      if (!this.knowledge) throw Failure.unavailable()
      this.access.require(a, 'knowledge.search')
      const check = this.knowledge.ready(a, positive(config, 'knowledgeRevision'), 'search')
      knowledge = check.digest + '/' + check.grant
    }
    if (Array.isArray(config.tools) && config.tools.length) {
      if (!this.assets.enterprise) throw Failure.unavailable()
      tools = this.assets.enterprise.requireTools(a, config.tools)
    }
    if (Array.isArray(config.collaborators) && config.collaborators.length)
      links = this.collaborators.validate(a, agent, config, 0, false)
    return hash(
      draft.draft_id,
      String(draft.draft_rev),
      'draft_digest' in draft ? draft.draft_digest : draft.digest,
      String(sampleRevision),
      String(environment),
      String(grant.revision),
      knowledge,
      tools,
      links,
      planEvidence(this.db, this.access, this.budget, this.assets.enterprise, a, draft, config),
      hash(this.assets.instructions(a, s, config)),
    )
  }

  private verifySample?: (a: Db03Actor, agent: string, sample: AgentSample) => void

  attachSamples(verify: (a: Db03Actor, agent: string, sample: AgentSample) => void) {
    this.verifySample = verify
  }

  samples(a: Db03Actor, agent: string, author?: string) {
    const tenantId = a.tenant
    const revision = found(this.db.release.agentSampleRev({ tenantId, agentId: agent })).revision
    const items: Json[] = []
    for (const row of this.db.release.agentSamples({ tenantId, agentId: agent, revision })) {
      if (!row.sample_id) continue
      const sample = this.access.content(a, 'test-sample', row.content_id)
      if (author && sample.holdout) {
        const curator = row.curator
        const member =
          curator && this.db.release.grantMember({ tenantId, spaceId: space(a), memberId: curator })
        if (
          !curator ||
          !member ||
          member.identity_epoch !== row.curator_epoch ||
          member.membership_epoch !== row.curator_membership ||
          !this.access.configuredForMember(tenantId, curator, ['agents.curate', 'agents.setSamples']) ||
          this.access.person(tenantId, author) === this.access.person(tenantId, curator)
        )
          throw Failure.forbidden()
      }
      items.push(sample)
    }
    return { revision, items }
  }

  private changeSamples(a: Db03Actor, input: Json) {
    write(input, 'agentId', 'samples')
    const agentId = id(input, 'agentId'),
      tenantId = a.tenant
    const { creator } = this.ownSpace(a, agentId)
    const next = revision(input, found(this.db.release.agentSampleRev({ tenantId, agentId })).revision)
    const previous = new Map(
      this.db.release
        .agentSamples({ tenantId, agentId, revision: next - 1 })
        .filter((r) => r.sample_id)
        .map((r) => [r.sample_id, r]),
    )
    const samples = list(input, 'samples', 100),
      seen = new Set<string>()
    const stamp = { tenantId, agentId, revision: next, createdMs: Date.now() }
    let curated = false,
      ordinary = false
    for (const [position, value] of samples.entries()) {
      if (!isAgentSample(value) || seen.has(value.id)) throw Failure.invalid()
      const { id: sampleId } = value
      seen.add(sampleId)
      plain(value.question, 5000)
      plain(value.contains, 500)
      const old = previous.get(sampleId)
      previous.delete(sampleId)
      const fingerprint = digest(value)
      const same = old?.fingerprint === fingerprint
      if (!same) {
        if (old?.curator || value.holdout) curated = true
        if (!value.holdout || (old && !old.curator)) ordinary = true
        if (value.origin) {
          if (!this.verifySample) throw Failure.forbidden()
          this.verifySample(a, agentId, value)
        }
      }
      const contentId = same ? old.content_id : this.access.putContent(a, 'test-sample', value)
      changed(this.db.release.agentSample({ ...stamp, position, sampleId, fingerprint, contentId }))
      if (!same && value.holdout)
        changed(
          this.db.release.agentCurate({
            tenantId,
            agentId,
            contentId,
            curator: a.actor,
            curatorEpoch: a.identityEpoch,
            curatorMembership: this.access.member(a, space(a)),
          }),
        )
    }
    for (const row of previous.values()) {
      if (row.curator) curated = true
      else ordinary = true
    }
    if (ordinary) this.access.require(a, 'agents.save')
    if (curated) {
      this.access.require(a, 'agents.curate')
      if (ordinary || this.access.person(tenantId, creator) === this.access.person(tenantId, a.actor))
        throw Failure.forbidden()
    }
    if (!samples.length)
      changed(
        this.db.release.agentSample({
          ...stamp,
          sampleId: '',
          position: 0,
          fingerprint: hash('[]'),
          contentId: this.access.putContent(a, 'test-sample', {}),
        }),
      )
    return { revision: next, count: samples.length }
  }
}
