import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  changed,
  conflict,
  digest,
  found,
  id,
  positive,
  requiredColumn,
  shape,
  space,
  string,
  text,
  type Actor,
  type Json,
} from '../core/public.ts'
import type { RuntimeControl } from '../runtime/public.ts'
import type { AuthoringModel, Binding } from './services.ts'
import { frame, requireInventorySku, type Sites } from './sites.ts'
import { SiteeditStore } from './store.generated.ts'

type EditRequest = { edit: string; run: string; binding: Binding; prompt: string }

// A model response is a sealed proposal. Saving a draft and changing its audience require separate commands.
export class Edit {
  readonly #siteeditStore: SiteeditStore
  private readonly db: Database
  private readonly access: Access
  private readonly sites: Sites
  private readonly models: AuthoringModel
  private readonly runtime: RuntimeControl
  constructor(db: Database, access: Access, sites: Sites, models: AuthoringModel, runtime: RuntimeControl) {
    this.#siteeditStore = new SiteeditStore(db)
    this.db = db
    this.access = access
    this.sites = sites
    this.models = models
    this.runtime = runtime
  }

  handle(a: Actor, op: string, input: Json) {
    if (op === 'siteedit.aiEdit') return this.generate(a, input)
    const receipt = this.access.resourceCommand(a, op, input, () => {
      const site = this.sites.edit(a, input),
        key = site.site_id
      const current = site.current_version,
        base = this.sites.version(a, site, current)
      if (op === 'siteedit.restoreAsDraft') {
        shape(input, 'siteId', 'requestId', 'expectedRevision', 'version')
        const version = positive(input, 'version')
        if (version >= current) throw Failure.invalid()
        const old = this.sites.version(a, site, version)
        this.sites.append(a, site, old.job_id, this.sites.body(a, old), 'restore', version)
      } else {
        shape(input, 'siteId', 'requestId', 'expectedRevision', 'editId')
        const edit = id(input, 'editId'),
          candidate = this.approved(a, input, edit, 'ready')
        this.sites.append(a, site, base.job_id, this.snapshot(a, candidate), 'edit', current)
        changed(
          this.#siteeditStore.siteeditSave({
            tenantId: a.tenant,
            spaceId: space(a),
            editId: edit,
            actor: a.actor,
            expiresMs: Date.now(),
          }),
        )
      }
      return this.sites.stamp(a, key)
    })
    return this.db.transaction(() => {
      this.access.require(a, op)
      return this.sites.draft(a, receipt)
    })
  }

  private approved(a: Actor, input: Json, edit: string, state: string) {
    this.access.require(a, 'siteedit.aiEdit')
    this.access.require(a, 'models.use')
    const site = this.sites.edit(a, input)
    const candidate = found(
      this.#siteeditStore.siteeditById({
        tenantId: a.tenant,
        spaceId: space(a),
        siteId: site.site_id,
        editId: edit,
        actor: a.actor,
      }),
    )
    const pending = 'lookupOnly' in input && candidate.state === 'running'
    if (
      (!pending && state !== candidate.state) ||
      site.revision !== candidate.base_revision ||
      site.current_version !== candidate.base_version
    )
      throw conflict()
    if (candidate.expires_ms <= Date.now()) throw new Failure(409, 'EDIT_EXPIRED')
    const version = this.sites.version(a, site, site.current_version)
    if (version.job_id !== candidate.job_id) throw Failure.forbidden()
    this.runtime.requireEnvironment(a, candidate.environment_id)
    const binding = {
      source: space(a),
      agent: '',
      id: candidate.model_id,
      version: candidate.model_ver,
    }
    this.models.authorize(a, binding, 'edit')
    if (pending) throw new Failure(409, 'DELIVERY_UNKNOWN')
    return candidate
  }

  private snapshot(a: Actor, candidate: Views['SiteeditByIdView']) {
    const data = this.access.content(a, 'siteedit.candidate', requiredColumn(candidate.candidate_id))
    if (digest(data) !== candidate.candidate_digest) throw Failure.unavailable()
    return data
  }

  private async generate(a: Actor, input: Json) {
    shape(
      input,
      'siteId',
      'requestId',
      'expectedRevision',
      'instruction',
      'environmentId',
      'modelId',
      'modelVersion',
      ...('lookupOnly' in input ? ['lookupOnly'] : []),
    )
    const task: { request?: EditRequest } = {}
    const receipt = this.access.resourceCommand(a, 'siteedit.aiEdit', input, () => {
      this.access.require(a, 'models.use')
      const site = this.sites.edit(a, input),
        base = this.sites.version(a, site, site.current_version)
      const content = this.sites.body(a, base),
        key = Database.id(),
        env = id(input, 'environmentId')
      requireInventorySku(content)
      const binding = {
        source: space(a),
        agent: '',
        id: id(input, 'modelId'),
        version: positive(input, 'modelVersion'),
      }
      this.models.authorize(a, binding, 'edit')
      const prompt =
        '仅按要求返回网页 HTML 片段，使用示例数据，不调用工具，不读取企业数据。\n' +
        text(input, 'instruction', 4096) +
        '\n当前草稿\n' +
        string(content, 'html')
      const run = this.runtime.isolated(a, 'edit-' + key, env, 'edit')
      changed(
        this.#siteeditStore.siteeditBegin({
          tenantId: a.tenant,
          spaceId: space(a),
          siteId: site.site_id,
          editId: key,
          baseVersion: site.current_version,
          baseRevision: site.revision,
          actor: a.actor,
          runId: run,
          jobId: base.job_id,
          environmentId: env,
          modelId: binding.id,
          modelVer: binding.version,
          expiresMs: Date.now() + 900000,
        }),
      )
      task.request = { edit: key, run, binding, prompt }
      return { editId: key }
    })
    if (task.request) await this.run(a, input, task.request)
    const edit = receipt.editId
    return this.db.transaction(() => {
      const result = this.approved(a, input, edit, 'ready'),
        data = this.snapshot(a, result)
      return {
        editId: edit,
        siteId: result.site_id,
        expiresAt: result.expires_ms,
        title: string(data, 'title'),
        html: frame(string(data, 'html')),
        sample: true,
      }
    })
  }

  private async run(a: Actor, input: Json, request: EditRequest) {
    let saved = false
    try {
      const html = await this.models.generate(
        a,
        'edit-' + request.edit,
        'edit',
        request.binding,
        request.prompt,
        () => this.approved(a, input, request.edit, 'running'),
      )
      if (
        typeof html !== 'string' ||
        !html.trim() ||
        html.length > 131072 ||
        html.includes('\0') ||
        /^(?:\{|\[|\x60{3})/.test(html.trimStart())
      )
        throw Failure.forbidden()
      this.db.transaction(() => {
        const candidate = this.approved(a, input, request.edit, 'running')
        const current = this.sites.version(a, this.sites.edit(a, input), candidate.base_version)
        const data = { ...this.sites.body(a, current), html }
        const ref = this.access.putContent(a, 'siteedit.candidate', data)
        changed(
          this.#siteeditStore.siteeditCheckpoint({
            candidateId: ref,
            candidateDigest: digest(data),
            tenantId: a.tenant,
            spaceId: space(a),
            editId: request.edit,
            actor: a.actor,
            expiresMs: Date.now(),
          }),
        )
        this.runtime.releaseIsolated(a, request.run, true)
      })
      saved = true
    } finally {
      if (!saved)
        this.db.transaction(() => {
          this.runtime.releaseIsolated(a, request.run, false)
          changed(
            this.#siteeditStore.siteeditFail({
              tenantId: a.tenant,
              spaceId: space(a),
              editId: request.edit,
              actor: a.actor,
            }),
          )
        })
    }
  }
}
