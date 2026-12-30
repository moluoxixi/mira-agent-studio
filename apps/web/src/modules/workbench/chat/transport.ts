import type { ChatTransport, UIMessageChunk } from 'ai'
import type { createConversation, SessionMessage } from './conversation.ts'

export function jobTransport(session: ReturnType<typeof createConversation>): ChatTransport<SessionMessage> {
  return {
    close: session.close,
    resumeStreamIsReplay: true,
    async sendMessages({ messages, trigger, abortSignal }) {
      const latest = messages.at(-1)
      const part = latest?.parts[0]
      if (
        trigger !== 'submit-message' ||
        latest?.role !== 'user' ||
        latest.parts.length !== 1 ||
        part?.type !== 'text'
      )
        throw Error('每轮只能提交本次问题')
      await session.submit(part.text, abortSignal)
      // The host opens the accepted turn by id and resumes it without resending the question.
      return new ReadableStream<UIMessageChunk>({
        start(controller) {
          controller.close()
        },
      })
    },
    async reconnectToStream({ abortSignal }) {
      const subscription = new AbortController()
      const stream = session.resume(
        abortSignal ? AbortSignal.any([abortSignal, subscription.signal]) : subscription.signal,
      )
      if (!stream) return null
      return new ReadableStream<UIMessageChunk>({
        async pull(controller) {
          const next = await stream.next()
          if (next.done) controller.close()
          else controller.enqueue(next.value)
        },
        async cancel() {
          subscription.abort()
          await stream.return(undefined)
        },
      })
    },
  }
}
