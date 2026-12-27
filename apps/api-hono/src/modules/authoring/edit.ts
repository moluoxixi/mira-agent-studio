import {
  Database,
  Failure,
  changed,
  conflict,
  digest,
  found,
  id,
  positive,
  shape,
  space,
  string,
  text,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import type { AuthoringModel, Binding } from './services.ts'
import { frame, requireInventorySku, type Sites } from './sites.ts'

type EditRequest = { edit: string; run: string; binding: Binding; prompt: string }

// A model response is a sealed proposal. Saving a draft and changing its audience require separate commands.
export class Edit {
  private readonly db: Database
  private readonly access: Db03Access
  private readonly sites: Sites
  private readonly models: AuthoringModel
  private readonly runtime: Db03Runtime
  constructor(db: Database, access: Db03Access, sites: Sites, models: AuthoringModel, runtime: Db03Runtime) {
    this.db = db
    this.access = access
    this.sites = sites
    this.models = models
    this.runtime = runtime
  }

  handle(a: Db03Actor, op: string, input: Json) {
    if (op === 'siteedit.aiEdit') return this.generate(a, input)
    const receipt = this.access.command(a, op, input, () => {
      const site = this.sites.edit(a, input),
        key = site.text('site_id')
      const current = site.number('current_version'),
        base = this.sites.version(a, site, current)
      if (op === 'siteedit.restoreAsDraft') {
        shape(input, 'siteId', 'requestId', 'expectedRevision', 'version')
        const version = positive(input, 'version')
        if (version >= current) throw Failure.invalid()
        const old = this.sites.version(a, site, version)
        this.sites.append(a, site, old.text('job_id'), this.sites.body(a, old), 'restore', version)
      } else {
        shape(input, 'siteId', 'requestId', 'expectedRevision', 'editId')
        const edit = id(input, 'editId'),
          candidate = this.approved(a, input, edit, 'ready')
        this.sites.append(a, site, base.text('job_id'), this.snapshot(a, candidate), 'edit', current)
        changed(this.db.update('siteedit.save', a.tenant, a.space, edit, a.actor, Date.now()))
      }
      return this.sites.stamp(a, key)
    })
    return this.db.transaction(() => {
      this.access.require(a, op)
      return this.sites.draft(a, receipt)
    })
  }

  private approved(a: Db03Actor, input: Json, edit: string, state: string) {
    this.access.require(a, 'siteedit.aiEdit')
    this.access.require(a, 'models.use')
    const site = this.sites.edit(a, input)
    const candidate = found(
      this.db.one('siteedit.byId', a.tenant, a.space, site.text('site_id'), edit, a.actor),
    )
    if (
      state !== candidate.text('state') ||
      site.number('revision') !== candidate.number('base_revision') ||
      site.number('current_version') !== candidate.number('base_version')
    )
      throw conflict()
    if (candidate.number('expires_ms') <= Date.now()) throw new Failure(409, 'EDIT_EXPIRED')
    const version = this.sites.version(a, site, site.number('current_version'))
    if (version.text('job_id') !== candidate.text('job_id')) throw Failure.forbidden()
    this.runtime.requireEnvironment(a, candidate.text('environment_id'))
    const binding = {
      source: space(a),
      agent: '',
      id: candidate.text('model_id'),
      version: candidate.number('model_ver'),
    }
    this.models.authorize(a, binding, 'edit')
    return candidate
  }

  private snapshot(a: Db03Actor, candidate: Row) {
    const data = this.access.content(a, 'siteedit.candidate', candidate.text('candidate_id'))
    if (digest(data) !== candidate.text('candidate_digest')) throw Failure.unavailable()
    return data
  }

  private async generate(a: Db03Actor, input: Json) {
    shape(
      input,
      'siteId',
      'requestId',
      'expectedRevision',
      'instruction',
      'environmentId',
      'modelId',
      'modelVersion',
    )
    const task: { request?: EditRequest } = {}
    const receipt = this.access.command(a, 'siteedit.aiEdit', input, () => {
      this.access.require(a, 'models.use')
      const site = this.sites.edit(a, input),
        base = this.sites.version(a, site, site.number('current_version'))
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
        this.db.update(
          'siteedit.begin',
          a.tenant,
          a.space,
          site.text('site_id'),
          key,
          site.number('current_version'),
          site.number('revision'),
          a.actor,
          run,
          base.text('job_id'),
          env,
          binding.id,
          binding.version,
          Date.now() + 900000,
        ),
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
        siteId: result.text('site_id'),
        expiresAt: result.number('expires_ms'),
        title: string(data, 'title'),
        html: frame(string(data, 'html')),
        sample: true,
      }
    })
  }

  private async run(a: Db03Actor, input: Json, request: EditRequest) {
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
        const current = this.sites.version(a, this.sites.edit(a, input), candidate.number('base_version'))
        const data = { ...this.sites.body(a, current), html }
        const ref = this.access.putContent(a, 'siteedit.candidate', data)
        changed(
          this.db.update(
            'siteedit.checkpoint',
            ref,
            digest(data),
            a.tenant,
            a.space,
            request.edit,
            a.actor,
            Date.now(),
          ),
        )
        this.runtime.releaseIsolated(a, request.run, true)
      })
      saved = true
    } finally {
      if (!saved)
        this.db.transaction(() => {
          this.runtime.releaseIsolated(a, request.run, false)
          changed(this.db.update('siteedit.fail', a.tenant, a.space, request.edit, a.actor))
        })
    }
  }
}
