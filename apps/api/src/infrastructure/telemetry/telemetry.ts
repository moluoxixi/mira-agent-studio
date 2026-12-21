import type { Run } from '@mira/domain/types'
import { check, digest } from '@mira/runner/guards'
import { safeUrl } from '../../modules/connections/public.ts'

type Destination = { url: string; headers: Record<string, string>; mode: 'otlp' | 'langfuse' }
const tag = (key: string, v: string | number | boolean) => ({
  key,
  value:
    typeof v === 'number'
      ? Number.isInteger(v)
        ? { intValue: String(v) }
        : { doubleValue: v }
      : typeof v === 'boolean'
        ? { boolValue: v }
        : { stringValue: v },
})
export const traceKey = (id: string) => digest(id).slice(0, 32)
export const spanKey = (id: string) => digest(id).slice(0, 16)
// Only an explicitly authorized A2A peer may participate in a shared trace.
// Ignore browser trace headers, baggage, state and unrecognized versions.
export function traceContext(value: string | undefined) {
  if (process.env.MIRA_A2A_TRACING !== '1') return
  const match = value?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/)
  if (!match || /^0+$/.test(match[1]) || /^0+$/.test(match[2])) return
  return { traceId: match[1], parentSpan: match[2] }
}
export function traceParent(run: Run) {
  if (process.env.MIRA_A2A_TRACING !== '1') return
  return '00-' + (run.telemetryId || traceKey(run.trace || run.id)) + '-' + spanKey(run.id) + '-01'
}
const nanos = (ms: number) => String(ms) + '000000'

// Allowlist only server-created metadata. No input, answer, endpoint, subject, file,
// raw failure, tool argument, agent title or resource name goes into a span.
export function span(team: string, run: Run) {
  const parentSpan = run.parentSpan && /^[0-9a-f]{16}$/.test(run.parentSpan) ? run.parentSpan : undefined
  const root = !run.parent && !parentSpan
  const attrs = [
    tag('mira.team', spanKey(team)),
    tag('mira.agent', spanKey(run.agentId)),
    tag('mira.model', spanKey(run.modelId || '')),
    tag('mira.status', run.status),
    tag('mira.version', run.v ?? -1),
    tag('mira.duration_ms', run.ms),
    tag('mira.tokens', run.tokens),
    tag('mira.estimated', !!run.estimated),
    tag('mira.cost', run.cost || 0),
    tag('mira.skills', run.skills.length),
    tag('mira.context_count', run.mcp.length),
    tag('mira.isolation', run.isolation?.provider || (run.modelId === 'a2a' ? 'external' : 'text')),
    tag('mira.policy_checked', !!run.isolation?.policyChecked),
    tag('mira.harness_completed', !!run.isolation?.harnessCompleted),
    tag('mira.released', run.isolation?.state === 'released'),
    tag('langfuse.observation.type', run.modelId === 'a2a' ? 'span' : 'generation'),
    tag(
      'langfuse.observation.level',
      run.status === 'error' ? 'ERROR' : run.status === 'cancelled' ? 'WARNING' : 'DEFAULT',
    ),
    tag('langfuse.observation.metadata.isolation', run.isolation?.state || 'none'),
    tag('langfuse.observation.metadata.outcome', run.status),
  ]
  if (root) attrs.push(tag('langfuse.trace.name', 'Mira Web'))
  if (run.inputTokens !== undefined && run.outputTokens !== undefined) {
    attrs.push(
      tag('gen_ai.usage.input_tokens', run.inputTokens),
      tag('gen_ai.usage.output_tokens', run.outputTokens),
      tag(
        'langfuse.observation.usage_details',
        JSON.stringify({ input: run.inputTokens, output: run.outputTokens, total: run.tokens }),
      ),
    )
  }
  return {
    traceId:
      run.telemetryId && /^[0-9a-f]{32}$/.test(run.telemetryId)
        ? run.telemetryId
        : traceKey(run.trace || run.id),
    spanId: spanKey(run.id),
    ...(run.parent ? { parentSpanId: spanKey(run.parent) } : parentSpan ? { parentSpanId: parentSpan } : {}),
    name: root ? 'mira.agent.run' : 'mira.agent.delegate',
    kind: 1,
    startTimeUnixNano: nanos(run.at),
    endTimeUnixNano: nanos(run.at + Math.max(run.ms, 1)),
    attributes: attrs,
    status: { code: run.status === 'error' ? 2 : run.status === 'done' ? 1 : 0 },
  }
}
export function telemetry(env: NodeJS.ProcessEnv = process.env) {
  let sink: Destination
  if (env.MIRA_LANGFUSE_URL || env.MIRA_LANGFUSE_PUBLIC || env.MIRA_LANGFUSE_SECRET) {
    const url = env.MIRA_LANGFUSE_URL,
      pk = env.MIRA_LANGFUSE_PUBLIC,
      sk = env.MIRA_LANGFUSE_SECRET
    check(
      url && pk && sk && new URL(safeUrl(url)).origin === url && !pk.includes(':'),
      '请完整填写 Langfuse 源地址和项目公私钥',
    )
    check(!env.MIRA_OTLP_URL && !env.MIRA_OTLP_TOKEN, '请选择 OTLP 收集器或直连 Langfuse，避免重复上报')
    sink = {
      mode: 'langfuse',
      url: url + '/api/public/otel/v1/traces',
      headers: {
        Authorization: 'Basic ' + Buffer.from(pk + ':' + sk).toString('base64'),
      },
    }
  } else if (env.MIRA_OTLP_URL || env.MIRA_OTLP_TOKEN) {
    check(env.MIRA_OTLP_URL, '请配置 OTLP HTTP 追踪地址')
    const headers: Record<string, string> = {}
    if (env.MIRA_OTLP_TOKEN) headers.Authorization = 'Bearer ' + env.MIRA_OTLP_TOKEN
    sink = { mode: 'otlp', url: safeUrl(env.MIRA_OTLP_URL), headers }
  } else return
  return new Exporter(sink)
}

class Exporter {
  private destination: Destination
  private pending: { team: string; data: ReturnType<typeof span> }[] = []
  private observer?: (team: string, source: string, dropped: number) => void
  onDelivery(observer: (team: string, source: string, dropped: number) => void) {
    this.observer = observer
  }
  private observe(team: string, dropped: number) {
    // Local routing metadata must never be serialized to the collector.
    try {
      this.observer?.(team, this.destination.mode, dropped)
    } catch {
      // A collector outage must not interrupt execution or re-send a batch.
      this.online = false
    }
  }
  private work?: Promise<void>
  private delay?: ReturnType<typeof setTimeout>
  private sent = 0
  private dropped = 0
  private online: boolean | undefined
  private stop = new AbortController()
  constructor(dest: Destination) {
    this.destination = dest
  }
  info() {
    return { mode: this.destination.mode, online: this.online, sent: this.sent, dropped: this.dropped }
  }
  record(team: string, run: Run) {
    if (this.pending.length >= 256 || this.stop.signal.aborted) {
      this.dropped++
      this.observe(team, 1)
      return
    }
    this.pending.push({ team, data: span(team, run) })
    if (!this.delay && !this.work) {
      this.delay = setTimeout(() => void this.flush(), 300)
      this.delay.unref()
    }
  }
  flush() {
    clearTimeout(this.delay)
    this.delay = undefined
    return (this.work ??= this.deliver().finally(() => {
      this.work = undefined
    }))
  }
  private async deliver() {
    while (this.pending.length) {
      const batch = this.pending.splice(0, 32)
      const spans = batch.map((item) => item.data)
      const counts = new Map<string, number>()
      for (const { team } of batch) counts.set(team, (counts.get(team) || 0) + 1)
      const body = JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: [tag('service.name', 'mira-web')] },
            scopeSpans: [{ scope: { name: 'mira.runtime' }, spans }],
          },
        ],
      })
      try {
        const response = await fetch(this.destination.url, {
          method: 'POST',
          redirect: 'error',
          headers: { ...this.destination.headers, 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(5000)]),
        })
        await response.body?.cancel()
        if (!response.ok) throw Error()
        this.sent += spans.length
        this.online = true
      } catch {
        this.dropped += spans.length
        this.online = false
      }
      const ok = this.online
      for (const [team, count] of counts) this.observe(team, ok ? 0 : count)
    }
  }
  async close() {
    const timer = setTimeout(() => this.stop.abort(), 5500)
    try {
      await this.flush()
    } finally {
      clearTimeout(timer)
      this.stop.abort()
    }
  }
}
