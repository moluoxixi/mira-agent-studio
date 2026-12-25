import { ref, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { state, team } from '../../../../composables/useSession'
import { requestJobs } from '../api'
import { attempt, toast } from '../../../../composables/useUi'
import { refresh } from '../../../../composables/useWorkspace'
import { sendA2A } from '../../directory/public'
import type { JobListRequest } from '@mira/contracts/jobs'
import type { Action } from '@mira/domain/types'
import { itemRevision, pendingJob, type WorkList } from '@mira/domain/web'
import { useJobFeed } from './useJobFeed'
export function useWork(session = '', search = ref(''), focus = ref('')) {
  const view = shallowRef<WorkList>({ jobs: [], items: [], conversations: [], approvals: [] })
  const busy = ref(false),
    ready = ref(false),
    error = ref('')
  const id = team.value.id,
    user = state.value.me.id
  const valid = () => alive && state.value?.me.id === user && team.value.id === id
  let seq = 0,
    alive = true,
    timer: number

  const { stop, follow, merge, connection, eventHead } = useJobFeed(id, user, view, focus, valid, load)
  async function load() {
    if (!valid()) return
    const index = ++seq
    clearTimeout(timer)
    try {
      const cached = view.value.items
      const known = cached.length ? Object.fromEntries(cached.map((j) => [j.id, itemRevision(j)])) : undefined
      const next = await requestJobs<WorkList>({
        op: 'list',
        team: id,
        session,
        search: search.value.trim(),
        known,
      } satisfies JobListRequest)
      if (!valid() || index !== seq) return
      const prev = view.value
      merge(next)
      view.value = next
      follow()
      error.value = ''

      const ongoing = new Set(next.jobs.filter((j) => pendingJob(j.status)).map((j) => j.id))
      if (
        ready.value &&
        (prev.approvals.length !== next.approvals.length ||
          prev.jobs.some((j) => pendingJob(j.status) && !ongoing.has(j.id)))
      )
        void refresh(id).catch(() => {})
      return next
    } catch (e) {
      if (valid() && index === seq) {
        if ([401, 403, 409].includes((e as { status: number }).status)) {
          stop()
          view.value = { jobs: [], items: [], conversations: [], approvals: [] }
        }
        error.value = (e as Error).message
      }
    } finally {
      if (valid() && index === seq) {
        ready.value = true
        const running = view.value.jobs.some((j) => ['running', 'queued'].includes(j.status))
        timer = window.setTimeout(
          load,
          document.hidden ? 12000 : running && connection.value !== '实时更新' ? 850 : 4500,
        )
      }
    }
  }
  watch(search, () => {
    seq++
    clearTimeout(timer)
    timer = window.setTimeout(load, 220)
  })
  watch(focus, follow)
  const sync = () => {
    if (valid() && !document.hidden) void load()
  }
  onMounted(() => {
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', sync)
    void load()
  })
  onBeforeUnmount(() => {
    alive = false
    stop()
    window.removeEventListener('online', sync)
    document.removeEventListener('visibilitychange', sync)
    clearTimeout(timer)
  })
  async function action(x: Action, success?: string) {
    if (busy.value || !valid()) return
    busy.value = true
    try {
      return await attempt(async () => {
        const result =
          x.op === 'a2a'
            ? await sendA2A(id, x.agent, x.text, session, x.nonce)
            : await requestJobs({ ...x, team: id })
        if (!valid()) return
        await load()
        if (!valid()) return
        if (success) toast(success)
        return result
      })
    } finally {
      busy.value = false
    }
  }
  return { view, busy, ready, error, load, action, connection, eventHead }
}
