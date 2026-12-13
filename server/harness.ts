import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { runtimeVersion, type Environment } from '../shared/execution.ts'
import type { IsolationRecord } from '../shared/types.ts'
import { AppError, check, digest } from './core.ts'
import type { Generate } from './models.ts'

type Generation = Parameters<Generate>[0]
export type Plan = {
  rounds: number
  conversation?: () => Pick<Generation, 'text' | 'history'>
  next: (action: unknown) => Promise<string>
}
export type HarnessGenerate = (g: Generation, plan?: Plan) => ReturnType<Generate>
const failure = '执行程序的消息或版本校验未通过'
function channel(proc: ChildProcessWithoutNullStreams, signal: AbortSignal) {
  const killed = new AbortController()
  const stopped = AbortSignal.any([signal, killed.signal])
  let remain = '',
    frames = 0,
    finished = false
  type Frame = Record<string, unknown>
  let waiting: ((msg: Frame) => void) | undefined
  const broken = () => killed.abort(new AppError('独立执行器已中断，请检查沙箱与镜像版本', 503))
  proc.on('error', broken)
  proc.stdin.on('error', broken)
  proc.stderr.resume()
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (s: string) => {
    if (stopped.aborted) return
    remain += s
    if (remain.length > 1048576) return broken()
    let nl
    while ((nl = remain.indexOf('\n')) >= 0) {
      const line = remain.slice(0, nl)
      remain = remain.slice(nl + 1)
      try {
        const msg = JSON.parse(line)
        if (!waiting || !msg || ++frames > 19 || msg.type === 'error') return broken()
        if (msg.type === 'done') finished = true
        waiting(msg)
      } catch {
        broken()
        return
      }
    }
  })
  proc.on('close', () => {
    if (!finished) broken()
  })
  const write = (s: string) => {
    stopped.throwIfAborted()
    check(
      proc.stdin.writable && proc.stdin.writableLength < 1048576 && Buffer.byteLength(s) < 1048576,
      '隔离运行输入过长或通道不可用',
    )
    proc.stdin.write(s + '\n')
  }
  function receive(type: string[], timeout: number, send?: string) {
    const stop = AbortSignal.any([stopped, AbortSignal.timeout(timeout)])
    stop.throwIfAborted()
    return new Promise<Frame>((resolve, reject) => {
      const abort = () => {
        waiting = undefined
        reject(stopped.aborted ? stopped.reason : new AppError('等待隔离执行器超时', 504))
      }
      stop.addEventListener('abort', abort, { once: true })
      waiting = (msg) => {
        waiting = undefined
        stop.removeEventListener('abort', abort)
        if (!type.includes(String(msg.type))) reject(new AppError(failure, 503))
        else resolve(msg)
      }
      if (send !== undefined) write(send)
    })
  }
  return { receive, write, stopped }
}

export async function connectHarness(
  proc: ChildProcessWithoutNullStreams,
  signal: AbortSignal,
  gateway: Generate,
  audit: IsolationRecord,
  profile: Environment,
  closing: () => boolean,
) {
  const pipe = channel(proc, signal)
  const ready = await pipe.receive(['ready'], 20000)
  const version = runtimeVersion[profile.engine]
  check(ready.engine === profile.engine && ready.version === version && ready.maxRounds === 9, failure, 503)
  audit.engineVersion = version
  let used = false
  const generate: HarnessGenerate = async (g, plan) => {
    check(!used && !closing(), failure, 503)
    used = true
    const rounds = plan?.rounds ?? 1
    check(rounds > 0 && rounds <= profile.steps && rounds <= 9, '本次任务已达最大模型轮数')
    let system = g.system,
      tokens = 0
    for (let n = 1; n <= rounds; n++) {
      const { text, history } = plan?.conversation?.() ?? g
      const payload = JSON.stringify({ system, text, history })
      const grant = await pipe.receive(
        ['generate'],
        20000,
        JSON.stringify({ type: 'turn', n, payload, plan: !!plan }),
      )
      check(grant.digest === digest(payload), failure, 503)
      const output = await gateway({
        ...g,
        system,
        text,
        history,
        signal: AbortSignal.any([pipe.stopped, g.signal]),
        emit: plan ? () => {} : g.emit,
      })
      tokens += output.tokens
      audit.rounds = n
      const response = await pipe.receive(
        ['request', 'done'],
        18000,
        JSON.stringify({ type: 'result', text: output.text, tokens: output.tokens }),
      )
      check(
        response.n === n && typeof response.text === 'string' && response.text.trim() === output.text.trim(),
        failure,
        502,
      )
      if (response.type === 'done') {
        audit.harnessCompleted = true
        if (plan) g.emit(output.text)
        return { text: output.text, tokens }
      }
      check(plan && n < rounds, '已达到执行轮次上限，未执行新的请求')
      // The guest cannot add capabilities or substitute a different proposal.
      const raw = output.text
        .trim()
        .replace(/^\x60{3}(?:json)?\s*/i, '')
        .replace(/\s*\x60{3}$/, '')
      check(JSON.stringify(response.action) === JSON.stringify(JSON.parse(raw)), failure, 503)
      system = await plan.next(response.action)
    }
    throw new AppError('执行轮次已用完')
  }
  return { ready, generate }
}
