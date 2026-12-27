import { agentTools } from '@mira/contracts/agent-studio'
import {
  Database,
  Failure,
  type Row,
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
  id,
  ids,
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
import { plain, type Db03Content } from '../content/public.ts'
import type { Db03Model } from '../model/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Knowledge } from '../knowledge/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import type { Db03Enterprise } from '../enterprise/public.ts'
import type { Db03Collaboration } from '../collaboration/public.ts'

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
  )
  if (('prompt' in config && 'soul' in config) || Object.values(config).includes(null))
    throw Failure.invalid()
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
  if ('tools' in config) for (const tool of ids(config, 'tools', 32)) choice({ tool }, 'tool', ...agentTools)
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

export function binding(source: string, agent: string, config: Json) {
  const model = asObject(config.model)
  return { source, agent, id: id(model, 'id'), version: positive(model, 'version') }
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
  private readonly content: Db03Content
  private readonly models: Db03Model
  private readonly runtime: Db03Runtime
  private readonly knowledge: Db03Knowledge | null
  private readonly enterprise: Db03Enterprise | null
  private delegates?: Db03Collaboration

  constructor(
    db: Database,
    access: Db03Access,
    content: Db03Content,
    models: Db03Model,
    runtime: Db03Runtime,
    knowledge: Db03Knowledge | null,
    enterprise: Db03Enterprise | null,
  ) {
    this.db = db
    this.access = access
    this.content = content
    this.models = models
    this.runtime = runtime
    this.knowledge = knowledge
    this.enterprise = enterprise
  }
  attach(service: Db03Collaboration) {
    this.delegates = service
  }
  collaboration(): Db03Collaboration {
    if (!this.delegates) throw Failure.forbidden()
    return this.delegates
  }

  handle(a: Db03Actor, op: string, input: Json): object {
    const { db, access } = this,
      s = space(a)
    if (['agents.save', 'agents.start', 'agents.rollback'].includes(op))
      return access.command(a, op, input, () => this.save(a, op, input))
    if (op === 'agents.delete')
      return access.command(a, op, input, () => {
        write(input, 'agentId', 'draftId')
        const row = this.draft(a, id(input, 'agentId'), id(input, 'draftId'))
        revision(input, row.number('draft_rev'))
        changed(db.update('agent.archive', a.tenant, row.text('draft_id'), row.number('draft_rev'), a.actor))
        return { archived: true }
      })
    if (op === 'agents.setSamples') return access.command(a, op, input, () => this.changeSamples(a, input))
    return db.transaction(() => {
      access.require(a, op === 'agents.options' ? 'agents.save' : op)
      if (op === 'agents.list') {
        shape(input)
        return {
          drafts: db.all('agent.drafts', a.tenant, s, a.actor).map((row) => row.fields),
          versions: db.all('agent.versions', a.tenant, s).map((row) => row.fields),
        }
      }
      const agent = id(input, 'agentId')
      if (op === 'agents.options') {
        shape(input, 'agentId')
        return this.options(a, agent)
      }
      if (op === 'agents.draft') {
        shape(input, 'agentId', 'draftId')
        const row = this.draft(a, agent, id(input, 'draftId'))
        return { config: this.config(a, row), revision: row.number('draft_rev'), title: row.text('title') }
      }
      if (op === 'agents.samples') {
        shape(input, 'agentId')
        this.ownSpace(a, agent)
        return this.samples(a, agent)
      }
      if (op === 'agents.diff') {
        shape(input, 'agentId', 'before', 'after')
        access.require(a, 'agents.draft')
        const before = this.config(a, this.draft(a, agent, id(input, 'before')))
        const after = this.config(a, this.draft(a, agent, id(input, 'after')))
        const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
        return { changed: keys.filter((key) => digest(before[key] ?? null) !== digest(after[key] ?? null)) }
      }
      throw Failure.invisible()
    })
  }

  private options(a: Db03Actor, agent: string) {
    const { access, db } = this,
      t = a.tenant,
      source = space(a)
    const owner = db.one('agent.get', t, agent)
    if (owner && source !== owner.text('space_id')) throw Failure.invisible()
    const models: Json[] = [],
      environments: Json[] = []
    if (access.permissions(a).has('models.use')) {
      const settings = found(db.one('model.settings', t))
      for (const row of db.all('model.list', t)) {
        if (row.text('state') !== 'enabled') continue
        const key = row.text('id'),
          version = row.number('version')
        try {
          this.models.authorize(a, { source, agent, id: key, version }, 'trial')
          models.push({
            id: key,
            version,
            preferred:
              key === settings.fields.default_model_id && version === settings.fields.default_model_ver,
          })
        } catch (error) {
          if (!(error instanceof Failure) || error.status >= 500) throw error
        }
      }
    }
    const preferred = db.one('agent.defaultEnvironment', t, source)
    for (const row of db.all('runtime.bindings', t, source, Date.now())) {
      const environmentId = row.text('environmentId')
      try {
        const revision = this.runtime.requireEnvironment(a, environmentId)
        environments.push({
          environmentId,
          revision,
          suiteId: row.text('suiteId'),
          preferred: preferred?.fields.environment_id === environmentId,
        })
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
      }
    }
    return { models, environments, received: this.content.received(a) }
  }

  ownSpace(a: Db03Actor, agent: string) {
    const row = found(this.db.one('agent.get', a.tenant, agent))
    if (space(a) !== row.text('space_id')) throw Failure.invisible()
    return row
  }
  draft(a: Db03Actor, agent: string, key: string) {
    const row = found(this.db.one('agent.draft', a.tenant, key))
    if (space(a) !== row.text('space_id') || row.number('archived') || agent !== row.text('agent_id'))
      throw Failure.invisible()
    if (a.actor !== row.text('author')) throw Failure.forbidden()
    return row
  }
  config(a: Db03Actor, row: Row): Json {
    return this.access.content(a, 'agent', row.text('content_id'))
  }
  private save(a: Db03Actor, op: string, input: Json) {
    const { access, db } = this,
      t = a.tenant,
      s = space(a)
    access.require(a, 'agents.save')
    const agent = id(input, 'agentId'),
      draft = id(input, 'draftId'),
      now = Date.now()
    const previous = db.one('agent.draft', t, draft)
    if (previous) this.draft(a, agent, draft)
    const next = revision(input, previous?.number('draft_rev') ?? 0)
    let sourceVersion = previous?.fields.source_version ?? null
    let title: string, config: Json
    if (op === 'agents.save') {
      write(input, 'agentId', 'draftId', 'title', 'config')
      title = plain(text(input, 'title', 100), 100)
      config = asObject(input.config)
      if (!db.one('agent.get', t, agent)) {
        if (found(db.one('agent.count', t, s)).number('n') >= 250) throw new Failure(409, 'AGENT_LIMIT')
        changed(db.update('agent.start', t, agent, s, a.actor, now))
      }
    } else {
      write(input, 'agentId', 'draftId', 'version')
      if (previous) throw conflict()
      sourceVersion = positive(input, 'version')
      const release = found(db.one('agent.release', t, agent, sourceVersion))
      if (a.actor !== release.text('publisher')) throw Failure.forbidden()
      title = release.text('title')
      config = this.config(a, release)
    }
    this.ownSpace(a, agent)
    validate(config, false)
    if (Array.isArray(config.collaborators) && config.collaborators.length)
      this.collaboration().validate(a, agent, config, 0, false)
    if ('environmentId' in config) this.runtime.requireEnvironment(a, id(config, 'environmentId'))
    if ('model' in config) {
      access.require(a, 'models.use')
      this.models.authorize(a, binding(s, agent, config), 'trial')
    }
    if ('skills' in config || 'soul' in config) this.instructions(a, s, config)
    const stamp = hash(s, agent, title, digest(config))
    const content = access.putContent(a, 'agent', config)
    changed(
      db.update('agent.save', t, draft, next, agent, a.actor, title, content, stamp, sourceVersion, now),
    )
    return { agentId: agent, draftId: draft, revision: next, digest: stamp }
  }

  instructions(a: Db03Actor, source: string, config: Json) {
    let prompt =
      'soul' in config ? this.content.context(a, source, 'soul', config.soul) : String(config.prompt ?? '')
    if ('skills' in config)
      for (const item of list(config, 'skills', 32))
        prompt += '\n\n' + this.content.context(a, source, 'skill', item)
    return prompt
  }

  async refreshTools(a: Db03Actor, op: string, input: Json) {
    const required = this.db.transaction(() => {
      if (op === 'agents.readiness') this.access.require(a, 'agents.submit')
      else {
        this.access.require(a, op)
        if (this.db.one('access.receipt', a.tenant, a.actor, op, id(input, 'requestId'))) return false
      }
      const row =
        'reviewId' in input
          ? found(this.db.one('agent.candidate', a.tenant, a.space, id(input, 'reviewId')))
          : this.draft(a, id(input, 'agentId'), id(input, 'draftId'))
      const tools = this.config(a, row).tools
      return Array.isArray(tools) && tools.length > 0
    })
    if (required) {
      if (!this.enterprise) throw Failure.unavailable()
      await this.enterprise.refreshTools(a)
    }
  }

  evidence(a: Db03Actor, draft: Row, config: Json, sampleRevision: number) {
    validate(config, true)
    const s = space(a),
      agent = draft.text('agent_id')
    if (s !== draft.text('space_id')) throw Failure.invisible()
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
      if (!this.enterprise) throw Failure.unavailable()
      tools = this.enterprise.requireTools(a, config.tools)
    }
    if (Array.isArray(config.collaborators) && config.collaborators.length)
      links = this.collaboration().validate(a, agent, config, 0, false)
    return hash(
      draft.text('draft_id'),
      String(draft.number('draft_rev')),
      draft.fields.draft_digest == null ? draft.text('digest') : draft.text('draft_digest'),
      String(sampleRevision),
      String(environment),
      String(grant.revision),
      knowledge,
      tools,
      links,
      hash(this.instructions(a, s, config)),
    )
  }

  samples(a: Db03Actor, agent: string) {
    const revision = found(this.db.one('agent.sampleRev', a.tenant, agent)).number('revision')
    return {
      revision,
      items: this.db
        .all('agent.samples', a.tenant, agent, revision)
        .filter((row) => row.text('sample_id'))
        .map((row) => this.access.content(a, 'test-sample', row.text('content_id'))),
    }
  }
  private changeSamples(a: Db03Actor, input: Json) {
    write(input, 'agentId', 'samples')
    const agent = id(input, 'agentId'),
      t = a.tenant
    this.ownSpace(a, agent)
    const next = revision(input, found(this.db.one('agent.sampleRev', t, agent)).number('revision'))
    const samples = list(input, 'samples', 100),
      seen = new Set<string>(),
      now = Date.now()
    for (const [index, value] of samples.entries()) {
      const sample = asObject(value)
      only(sample, 'id', 'question', 'required', 'contains')
      const key = id(sample, 'id')
      if (seen.has(key)) throw Failure.invalid()
      seen.add(key)
      plain(text(sample, 'question', 5000), 5000)
      plain(text(sample, 'contains', 500), 500)
      if ('required' in sample) bool(sample, 'required')
      changed(
        this.db.update(
          'agent.sample',
          t,
          agent,
          next,
          key,
          index,
          digest(sample),
          this.access.putContent(a, 'test-sample', sample),
          now,
        ),
      )
    }
    if (!samples.length)
      changed(
        this.db.update(
          'agent.sample',
          t,
          agent,
          next,
          '',
          0,
          hash('[]'),
          this.access.putContent(a, 'test-sample', {}),
          now,
        ),
      )
    return { revision: next, count: samples.length }
  }
}
