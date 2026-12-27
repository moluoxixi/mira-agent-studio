import {
  Database,
  Failure,
  changed,
  found,
  hash,
  id,
  shape,
  string,
  text,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import { RuntimePart, state, type RuntimeService } from './service.ts'
import type { Leases } from './leases.ts'

type Input = { job: string; question: string; prompt: string; synthetic: boolean }

function available(r: Row) {
  state(
    r.text('state') === 'active' &&
      Date.now() + 1000 * r.number('reserve_seconds') <
        Math.min(r.number('expires_ms'), r.number('deadline_ms')),
  )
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
  private readonly leases: Leases
  constructor(runtime: RuntimeService, leases: Leases) {
    super(runtime)
    this.leases = leases
  }

  sample(a: Db03Actor, job: string, input: Json) {
    const question = 'question' in input ? text(input, 'question', 2048) : 'inventory'
    const note = 'privateNote' in input ? text(input, 'privateNote', 2048) : 'stock=0'
    if (!/^stock=[0-9]{1,9}$/.test(note)) throw Failure.invalid()
    const ref = this.access.putContent(a, 'runtime.sample', { question, note })
    changed(this.db.update('runtime.sample', a.tenant, a.space, job, ref))
  }

  inspect(a: Db03Actor, input: Json) {
    shape(input, 'jobId')
    const r = found(this.db.one('runtime.inspect', a.tenant, a.space, a.actor, id(input, 'jobId')))
    this.leases.owner(r)
    const body = this.access.content(a, 'runtime.answer', r.text('result_id'))
    return {
      jobId: r.text('job_id'),
      input: string(body, 'input'),
      answer: string(body, 'answer'),
      simulated: true,
    }
  }

  private prepare(a: Db03Actor, r: Row): Input {
    const job = r.text('job_id'),
      synthetic = r.number('synthetic') === 1
    if (!synthetic && !this.jobs) throw Failure.unavailable()
    const history = this.db.all(
      'runtime.history',
      a.tenant,
      a.space,
      r.text('workspace_id'),
      r.number('base_version'),
    )
    state(history.length === r.number('base_version'))
    let prompt = ''
    for (const item of history) {
      const turn = this.access.content(a, 'runtime.answer', item.text('result_id'))
      const question = string(turn, 'question')
      if (!synthetic && this.jobs!.historyPrompt(a.tenant, job, item.text('job_id')) !== question)
        throw Failure.forbidden()
      prompt += '用户\n' + question + '\n助手\n' + string(turn, 'answer') + '\n'
      if (prompt.length > 262144) throw new Failure(409, 'CONTEXT_TOO_LARGE')
    }
    if (history.length) prompt += '用户\n'
    let question: string
    if (synthetic) {
      const sample = found(this.db.one('runtime.example', a.tenant, a.space, job))
      const data = this.access.content(a, 'runtime.sample', sample.text('content_id'))
      question = string(data, 'question')
      prompt += question + '\n获准私稿\n' + string(data, 'note')
    } else {
      question = this.jobs!.prompt(a.tenant, job)
      prompt += question
    }
    return { job, question, prompt, synthetic }
  }

  context(a: Db03Actor, r: Row) {
    available(r)
    const { prompt } = this.prepare(a, r)
    return { prompt, digest: hash(prompt) }
  }

  async generate(a: Db03Actor, input: Json) {
    shape(input, 'requestId', 'ticket', 'digest')
    const digest = id(input, 'digest'),
      t = a.tenant,
      s = a.space
    const request: { send?: Input } = {}
    this.access.command(a, 'runtime.generate', input, () => {
      const r = this.leases.ticket(a, input, false, false)
      available(r)
      const data = this.prepare(a, r)
      state(digest === hash(data.prompt))
      changed(this.db.update('runtime.turn', t, s, r.text('run_id'), Database.id(), digest))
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
        run = r.text('run_id')
      const current = this.prepare(a, r)
      state(hash(current.prompt) === digest)
      let answer: string
      if (!source) {
        const result = found(this.db.one('runtime.result', t, s, run))
        state(r.text('state') === 'answered' && result.fields.result_id != null)
        answer = string(this.access.content(a, 'runtime.answer', result.text('result_id')), 'answer')
      } else {
        state(
          r.text('state') === 'generating' &&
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
        changed(this.db.update('runtime.answer', ref, hash(answer), t, s, run, digest))
        this.leases.transition(r, 'answered')
      }
      return { answer, digest: hash(answer) }
    })
  }

  freeze(a: Db03Actor, r: Row, input: Json) {
    shape(input, 'ticket', 'requestId', 'answerDigest')
    state(r.text('state') === 'answered')
    const run = r.text('run_id')
    const result = found(this.db.one('runtime.result', a.tenant, a.space, run))
    state(id(input, 'answerDigest') === result.text('result_hash'))
    changed(this.db.update('runtime.finish', a.tenant, a.space, run, 'complete', Date.now()))
    this.leases.transition(r, 'finalizing')
    return { state: 'finalizing' }
  }

  complete(a: Db03Actor, r: Row) {
    this.leases.owner(r)
    state(r.fields.finish_kind === 'complete' && r.number('version') === r.number('base_version'))
    const t = a.tenant,
      s = a.space,
      run = r.text('run_id')
    const result = found(this.db.one('runtime.result', t, s, run))
    state(result.text('request_hash') === hash(this.prepare(a, r).prompt))
    const saved = found(this.db.one('runtime.candidate', t, s, r.text('candidate_id'), run))
    changed(
      this.db.update(
        'runtime.checkpoint',
        t,
        s,
        r.text('workspace_id'),
        r.number('base_version') + 1,
        run,
        r.text('candidate_id'),
        saved.text('thread_id'),
        saved.number('native_offset'),
      ),
    )
    changed(this.db.update('runtime.publish', t, s, r.text('workspace_id'), r.number('base_version') + 1))
    if (r.number('synthetic') === 0) {
      const answer = string(this.access.content(a, 'runtime.answer', result.text('result_id')), 'answer')
      this.jobs!.complete(t, r.text('job_id'), answer)
    }
  }
}
