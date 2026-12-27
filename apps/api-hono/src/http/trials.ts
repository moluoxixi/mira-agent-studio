import { Database, Failure, id, shape, type Db03Actor, type Json } from '../modules/core/public.ts'
import type { TrialCall, TrialDelivery } from '../modules/release/public.ts'

type Pending = { actor: Db03Actor; runId: string; receive: () => void }

export class TrialEvents {
  private readonly receipts = new Map<string, Pending>()

  confirm(actor: Db03Actor, input: Json) {
    shape(input, 'runId', 'receiptId')
    const pending = this.receipts.get(id(input, 'receiptId'))
    if (
      !pending ||
      pending.runId !== id(input, 'runId') ||
      pending.actor.tenant !== actor.tenant ||
      pending.actor.space !== actor.space ||
      pending.actor.actor !== actor.actor ||
      pending.actor.sessionId !== actor.sessionId ||
      pending.actor.identityEpoch !== actor.identityEpoch ||
      actor.node
    )
      throw Failure.invisible()
    pending.receive()
    return { runId: pending.runId, received: true }
  }

  async serve(request: Request, actor: Db03Actor, trial: TrialCall) {
    const format = request.headers
      .get('accept')
      ?.split(',')
      .map((item) => item.split(';')[0].trim())
      .find((item) => item === 'text/event-stream' || item === 'application/x-ndjson')
    if (!format) return Response.json(await trial())
    const encoder = new TextEncoder()
    const receipts = this.receipts
    let runId = ''
    const ended = new AbortController()
    const signal = AbortSignal.any([request.signal, ended.signal])
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        function send(type: string, data: Json) {
          if (signal.aborted) return
          const json = JSON.stringify({ type, ...data })
          const frame =
            format === 'text/event-stream' ? 'event: ' + type + '\ndata: ' + json + '\n\n' : json + '\n'
          controller.enqueue(encoder.encode(frame))
        }
        const delivery: TrialDelivery = {
          started(id, delivery) {
            if (signal.aborted) throw Failure.unavailable()
            runId = id
            send('started', { runId, delivery })
          },
          snapshot(answer) {
            if ((controller.desiredSize ?? 0) > 0) send('snapshot', { runId, answer })
          },
          async received(answer) {
            if (signal.aborted) return false
            const receiptId = Database.id()
            let settle!: (ok: boolean) => void
            const pending = new Promise<boolean>((resolve) => {
              settle = resolve
            })
            const cancel = () => settle(false)
            const timer = setTimeout(cancel, 8000)
            receipts.set(receiptId, { actor, runId, receive: () => settle(true) })
            signal.addEventListener('abort', cancel, { once: true })
            try {
              send('receipt', { runId, receiptId, answer })
              return await pending
            } finally {
              receipts.delete(receiptId)
              signal.removeEventListener('abort', cancel)
              clearTimeout(timer)
            }
          },
        }
        void trial(delivery)
          .then(
            (result) => send('result', { result }),
            (error) =>
              send('error', { code: error instanceof Failure ? error.code : 'CAPABILITY_UNAVAILABLE' }),
          )
          .finally(() => {
            if (!ended.signal.aborted) controller.close()
          })
      },
      cancel() {
        ended.abort()
      },
    })
    return new Response(body, {
      headers: { 'Content-Type': format + '; charset=utf-8', 'X-Accel-Buffering': 'no' },
    })
  }
}
