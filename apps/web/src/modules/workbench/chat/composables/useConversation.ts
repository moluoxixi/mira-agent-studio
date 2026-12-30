import { Chat } from '@ai-sdk/vue'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { JobDetail } from '@mira/contracts/jobs/platform'
import type { JobSummary } from '@mira/contracts/platform'
import { can } from '../../../../utils/request/platform.ts'
import { activeJob, type Submission } from '../../tasks/public.ts'
import type { StreamTrace } from '../liveEvents.ts'
import { createConversation, sessionMessages, type SessionMessage } from '../conversation.ts'
import { jobTransport } from '../transport.ts'

export function useConversation(options: {
  input: (text: string) => Submission
  accepted: (job: JobSummary) => void
  failed: (cause: Error) => void
  historyFailed: (cause: unknown) => void
}) {
  const job = shallowRef<JobDetail>()
  const previous = shallowRef<JobSummary[]>([])
  const state = ref('')
  const receiving = ref(false)
  const trace = shallowRef<StreamTrace>()
  let updates: BroadcastChannel | undefined
  function failed(cause: Error) {
    if (signal.aborted) return
    chat.messages = []
    options.failed(cause)
  }
  const session = createConversation({
    current: () => job.value,
    input: options.input,
    accepted: (next) => {
      updates?.postMessage(null)
      options.accepted(next)
    },
    progress: (value) => {
      // The gateway can announce completion before it sends the final answer.
      if (activeJob(value)) state.value = value
    },
    complete: (value) => {
      job.value = value
      state.value = value.state
    },
    trace: can('governance.trace')
      ? (value) => {
          trace.value = value
        }
      : undefined,
  })
  const { signal } = session
  watch(
    () => job.value?.sessionId,
    (id, _, cleanup) => {
      if (!id || !can('jobs.list') || typeof BroadcastChannel === 'undefined') return
      const channel = new BroadcastChannel('mira:rounds:' + id)
      updates = channel
      let pending: AbortController | undefined
      // Another tab can invalidate the index. Only the gateway supplies the authorised rounds.
      channel.onmessage = async () => {
        pending?.abort()
        const request = new AbortController()
        pending = request
        try {
          const rounds = await session.rounds(id, request.signal)
          if (!request.signal.aborted) previous.value = rounds
        } catch (cause) {
          if (!request.signal.aborted) options.historyFailed(cause)
        }
      }
      cleanup(() => {
        pending?.abort()
        channel.close()
        updates = undefined
      })
    },
    { flush: 'sync' },
  )
  const chat = new Chat<SessionMessage>({ transport: jobTransport(session), onError: failed })
  onScopeDispose(() => {
    session.close()
    void chat.dispose()
  })
  const messages = computed(() =>
    job.value
      ? sessionMessages(
          job.value,
          receiving.value && activeJob(job.value.state)
            ? { state: state.value, message: chat.lastMessage }
            : undefined,
        )
      : [],
  )

  function clear() {
    job.value = undefined
    previous.value = []
    state.value = ''
    trace.value = undefined
    chat.messages = []
  }
  async function read(jobId: string) {
    if (receiving.value) await chat.stop()
    const turn = await session.read(jobId)
    signal.throwIfAborted()
    job.value = turn.job
    previous.value = turn.previous
    state.value = turn.job.state
  }
  async function stream() {
    if (signal.aborted || receiving.value || !job.value || !activeJob(job.value.state) || !can('jobs.events'))
      return
    receiving.value = true
    chat.clearError()
    chat.messages = []
    try {
      await chat.resumeStream()
    } catch (cause) {
      failed(cause instanceof Error ? cause : Error('进度连接中断，请重新连接原任务'))
    } finally {
      receiving.value = false
      chat.messages = []
    }
  }
  function sendText(text: string) {
    chat.messages = []
    chat.clearError()
    return chat.sendMessage({ text })
  }
  return { job, previous, state, receiving, messages, trace, signal, clear, read, stream, sendText }
}
