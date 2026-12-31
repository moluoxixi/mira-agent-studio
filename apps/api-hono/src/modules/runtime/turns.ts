import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  changed,
  found,
  hash,
  id,
  requiredColumn,
  shape,
  space,
  string,
  text,
  type Actor,
  type Json,
} from '../core/public.ts'
import type { Leases } from './leases.ts'
import { RuntimePart, state, type RuntimeService } from './service.ts'
import { RuntimeStore } from './store.generated.ts'

type Input = { job: string; question: string; prompt: string; synthetic: boolean }

function available(r: Views['RuntimeActiveView']) {
  state(r.state === 'active' && Date.now() + 1000 * r.reserve_seconds < Math.min(r.expires_ms, r.deadline_ms))
}
function inventory(prompt: string) {
  const label = '\n获准私稿\nstock='
  const at = prompt.lastIndexOf(label)
  state(at >= 0)
  const result = prompt.slice(at + label.length)
  state(/^[0-9]{1,9}$/.test(result))
  return result
}

// Only data read under current authorization enters a prompt. A node cannot supply business content.
export class Turns extends RuntimePart {
  readonly #runtimeStore = new RuntimeStore(this.db)
  private readonly leases: Leases
  constructor(runtime: RuntimeService, leases: Leases) {
    super(runtime)
    this.leases = leases
  }

  sample(a: Actor, job: string, input: Json) {
    const question = 'question' in input ? text(input, 'question', 2048) : 'inventory'
    const note = 'privateNote' in input ? text(input, 'privateNote', 2048) : 'stock=0'
    if (!/^stock=[0-9]{1,9}$/.test(note)) throw Failure.invalid()
    const ref = this.access.putContent(a, 'runtime.sample', { question, note })
    changed(
      this.#runtimeStore.runtimeSample({ tenantId: a.tenant, spaceId: space(a), jobId: job, contentId: ref }),
    )
  }

  inspect(a: Actor, input: Json) {
    shape(input, 'jobId')
    const r = found(
      this.#runtimeStore.runtimeInspect({
        tenantId: a.tenant,
        spaceId: space(a),
        ownerId: a.actor,
        jobId: id(input, 'jobId'),
      }),
    )
    this.leases.owner(r)
    const body = this.access.content(a, 'runtime.answer', requiredColumn(r.result_id))
    return {
      jobId: r.job_id,
      input: string(body, 'input'),
      answer: string(body, 'answer'),
      simulated: true,
    }
  }

  private prepare(a: Actor, r: Views['RuntimeActiveView']): Input {
    const job = r.job_id,
      synthetic = r.synthetic === 1
    if (!synthetic && !this.jobs) throw Failure.unavailable()
    const history = this.#runtimeStore.runtimeHistory({
      tenantId: a.tenant,
      spaceId: space(a),
      workspaceId: r.workspace_id,
      version: r.base_version,
    })
    state(history.length === r.base_version)
    let prompt = ''
    for (const item of history) {
      const turn = this.access.content(a, 'runtime.answer', requiredColumn(item.result_id))
      const question = string(turn, 'question')
      if (!synthetic && this.jobs!.historyPrompt(a.tenant, job, item.job_id) !== question)
        throw Failure.forbidden()
      prompt += '用户\n' + question + '\n助手\n' + string(turn, 'answer') + '\n'
      if (prompt.length > 262144) throw new Failure(409, 'CONTEXT_TOO_LARGE')
    }
    if (history.length) prompt += '用户\n'
    let question: string
    if (synthetic) {
      const sample = found(
        this.#runtimeStore.runtimeExample({ tenantId: a.tenant, spaceId: space(a), jobId: job }),
      )
      const data = this.access.content(a, 'runtime.sample', sample.content_id)
      question = string(data, 'question')
      prompt += question + '\n获准私稿\n' + string(data, 'note')
    } else {
      question = this.jobs!.prompt(a.tenant, job)
      prompt += question
    }
    return { job, question, prompt, synthetic }
  }

  context(a: Actor, r: Views['RuntimeActiveView']) {
    available(r)
    const { prompt } = this.prepare(a, r)
    return { prompt, digest: hash(prompt) }
  }

  async generate(a: Actor, input: Json) {
    shape(input, 'requestId', 'ticket', 'digest')
    const digest = id(input, 'digest'),
      t = a.tenant,
      s = space(a)
    const request: { send?: Input } = {}
    this.access.command(a, 'runtime.generate', input, () => {
      const r = this.leases.ticket(a, input, false, false)
      available(r)
      const data = this.prepare(a, r)
      state(digest === hash(data.prompt))
      changed(
        this.#runtimeStore.runtimeTurn({
          tenantId: t,
          spaceId: s,
          runId: r.run_id,
          origin: Database.id(),
          requestHash: digest,
        }),
      )
      this.leases.transition(r, 'generating')
      request.send = data
      return { dispatched: true }
    })
    // Replaying the receipt can read a result, never trigger an unknown second call.
    const source = request.send
    const generated = !source
      ? null
      : source.synthetic
        ? inventory(source.prompt)
        : await this.jobs!.generate(t, source.job, source.prompt)
    return this.db.transaction(() => {
      this.access.require(a, 'runtime.generate')
      const r = this.leases.ticket(a, input, false, false),
        run = r.run_id
      const current = this.prepare(a, r)
      state(hash(current.prompt) === digest)
      let answer: string
      if (!source) {
        const result = found(this.#runtimeStore.runtimeResult({ tenantId: t, spaceId: s, runId: run }))
        state(r.state === 'answered' && result.result_id != null)
        answer = string(this.access.content(a, 'runtime.answer', result.result_id), 'answer')
      } else {
        state(
          r.state === 'generating' &&
            source.job === current.job &&
            source.prompt === current.prompt &&
            source.question === current.question &&
            source.synthetic === current.synthetic,
        )
        if (typeof generated !== 'string' || !generated.trim() || generated.length > 262144)
          throw Failure.malformed()
        answer = generated
        const body = {
          question: source.question,
          answer,
          ...(source.synthetic ? { input: source.prompt } : {}),
        }
        const ref = this.access.putContent(a, 'runtime.answer', body)
        changed(
          this.#runtimeStore.runtimeAnswer({
            resultId: ref,
            resultHash: hash(answer),
            tenantId: t,
            spaceId: s,
            runId: run,
            requestHash: digest,
          }),
        )
        this.leases.transition(r, 'answered')
      }
      return { answer, digest: hash(answer) }
    })
  }

  freeze(a: Actor, r: Views['RuntimeActiveView'], input: Json) {
    shape(input, 'ticket', 'requestId', 'answerDigest')
    state(r.state === 'answered')
    const run = r.run_id
    const result = found(
      this.#runtimeStore.runtimeResult({ tenantId: a.tenant, spaceId: space(a), runId: run }),
    )
    state(id(input, 'answerDigest') === result.result_hash)
    changed(
      this.#runtimeStore.runtimeFinish({
        tenantId: a.tenant,
        spaceId: space(a),
        runId: run,
        kind: 'complete',
        createdMs: Date.now(),
      }),
    )
    this.leases.transition(r, 'finalizing')
    return { state: 'finalizing' }
  }

  complete(a: Actor, r: Views['RuntimeActiveView']) {
    this.leases.owner(r)
    state(r.finish_kind === 'complete' && r.version === r.base_version)
    const t = a.tenant,
      s = space(a),
      run = r.run_id
    const result = found(this.#runtimeStore.runtimeResult({ tenantId: t, spaceId: s, runId: run }))
    state(result.request_hash === hash(this.prepare(a, r).prompt))
    const saved = found(
      this.#runtimeStore.runtimeCandidate({ tenantId: t, spaceId: s, copyId: r.candidate_id, runId: run }),
    )
    changed(
      this.#runtimeStore.runtimeCheckpoint({
        tenantId: t,
        spaceId: s,
        workspaceId: r.workspace_id,
        version: r.base_version + 1,
        runId: run,
        copyId: r.candidate_id,
        threadId: saved.thread_id,
        nativeOffset: saved.native_offset,
      }),
    )
    changed(
      this.#runtimeStore.runtimePublish({
        tenantId: t,
        spaceId: s,
        workspaceId: r.workspace_id,
        version: r.base_version + 1,
      }),
    )
    if (r.synthetic === 0) {
      const answer = string(
        this.access.content(a, 'runtime.answer', requiredColumn(result.result_id)),
        'answer',
      )
      this.jobs!.complete(t, r.job_id, answer)
    }
  }
}
