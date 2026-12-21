import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Environment } from '@mira/contracts/execution'
import {
  incompatible as failure,
  maxFrame,
  maxRounds,
  protocolVersion,
  validateCommand,
  type Command,
  type Frame,
  type RuntimeChannel,
  proposal,
} from './runtime-protocol.ts'
import type { IsolationRecord } from '@mira/domain/types'
import { AppError, check, digest } from './guards.ts'
import type { Generate } from './ports.ts'

type Generation = Parameters<Generate>[0]
export type Plan = {
  rounds: number
  conversation?: () => Pick<Generation, 'text' | 'history'>
  next: (action: unknown) => Promise<string>
}
export type HarnessGenerate = (g: Generation, plan?: Plan) => ReturnType<Generate>
export function channel(proc: ChildProcessWithoutNullStreams, signal: AbortSignal): RuntimeChannel {
  const killed = new AbortController()
  const stopped = AbortSignal.any([signal, killed.signal])
  let remain = '',
    frames = 0,
    finished = false
  let waiting: ((msg: Frame) => void) | undefined
  const broken = () => killed.abort(new AppError('独立执行器已中断，请检查沙箱与镜像版本', 503))
  proc.on('error', broken)
  proc.stdin.on('error', broken)
  proc.stderr.resume()
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (s: string) => {
    if (stopped.aborted) return
    remain += s
    if (Buffer.byteLength(remain) > maxFrame) return broken()
    let nl
    while ((nl = remain.indexOf('\n')) >= 0) {
      const line = remain.slice(0, nl)
      remain = remain.slice(nl + 1)
      try {
        const msg = JSON.parse(line)
        if (!waiting || !msg || ++frames > 1 + maxRounds * 2 || msg.type === 'error') return broken()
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
      proc.stdin.writable && proc.stdin.writableLength < maxFrame && Buffer.byteLength(s) < maxFrame,
      '隔离运行输入过长或通道不可用',
    )
    proc.stdin.write(s + '\n')
  }
  function receive(type: string[], timeout: number, send?: Command) {
    check(!waiting && !finished, failure, 503)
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
      if (send !== undefined) write(JSON.stringify(send))
    })
  }
  return { receive, stopped }
}

export function connectHarness(
  pipe: RuntimeChannel,
  gateway: Generate,
  audit: IsolationRecord,
  profile: Environment,
  closing: () => boolean,
) {
  let seq = 0
  const exchange = async (command: Command) => {
    pipe.stopped.throwIfAborted()
    check(!closing(), failure, 503)
    validateCommand(command, ++seq, profile.steps)
    const model = command.type === 'turn'
    const result = await pipe.receive(
      model ? ['generate'] : ['request', 'done'],
      model ? 20000 : 18000,
      command,
    )
    pipe.stopped.throwIfAborted()
    check(!closing(), failure, 503)
    return result
  }
  let used = false
  const generate: HarnessGenerate = async (g, plan) => {
    check(!used && !closing(), failure, 503)
    used = true
    const rounds = plan?.rounds ?? 1
    check(
      Number.isInteger(rounds) && rounds > 0 && rounds <= profile.steps && rounds <= maxRounds,
      '本次任务已达最大模型轮数',
    )
    let system = g.system,
      tokens = 0
    for (let n = 1; n <= rounds; n++) {
      const { text, history } = plan?.conversation?.() ?? g
      const payload = JSON.stringify({ system, text, history })
      const grant = await exchange({ type: 'turn', n, payload, plan: !!plan, protocol: protocolVersion })
      check(grant.type === 'generate' && grant.digest === digest(payload), failure, 503)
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
      const response = await exchange({ type: 'result', text: output.text, tokens: output.tokens })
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
      check(response.type === 'request', failure, 503)
      check(plan && n < rounds, '已达到执行轮次上限，未执行新的请求')
      // The guest cannot add capabilities or substitute a different proposal.
      check(JSON.stringify(response.action) === JSON.stringify(proposal(output.text)), failure, 503)
      system = await plan.next(response.action)
    }
    throw new AppError('执行轮次已用完')
  }
  return generate
}
