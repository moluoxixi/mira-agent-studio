import { ref, type Ref } from 'vue'
import { followJob } from '../job-stream'
import { terminalJob } from '@mira/domain/job-events'
import type { WorkList } from '@mira/domain/web'

// An SSE frame only updates the active answer. Only an authorised list can
// change a task, change a permission or advance the snapshot revision.
export function useJobFeed(
  id: string,
  user: string,
  view: Ref<WorkList>,
  focus: Ref<string>,
  valid: () => boolean,
  load: () => void,
) {
  const connection = ref(''),
    eventHead = ref(0)
  let live: { job: string; attempt: number; updated: number; answer: string } | undefined
  let stream: AbortController | undefined,
    streamJob = '',
    retry = 0,
    backoff = 750,
    delayed = 0
  function stop() {
    stream?.abort()
    clearTimeout(retry)
    clearTimeout(delayed)
    retry = delayed = 0
    stream = undefined
    live = undefined
    streamJob = ''
    connection.value = ''
    eventHead.value = 0
    backoff = 750
  }
  function follow() {
    const item = focus.value ? view.value.jobs.find((j) => j.id === focus.value) : view.value.items.at(-1)
    const job = item && !item.withheld && !terminalJob(item.status) ? item.id : ''
    if (job === streamJob) return
    stop()
    if (!job) return
    streamJob = job
    function subscribe() {
      const ctl = (stream = new AbortController())
      const current = () => valid() && stream === ctl && !ctl.signal.aborted
      connection.value = eventHead.value ? '正在补读进度' : '连接中'
      const reload = () => {
        if (!current()) return
        if (delayed) return
        delayed = window.setTimeout(() => {
          delayed = 0
          if (current()) load()
        }, 70)
      }
      void followJob(id, job, user, eventHead.value, ctl.signal, {
        online() {
          if (current()) connection.value = '实时更新'
        },
        reset() {
          if (!current()) return
          eventHead.value = 0
          live = undefined
          reload()
        },
        event(e) {
          if (!current()) return
          eventHead.value = e.seq
          backoff = 750
          if (e.type !== 'text') reload()
        },
        answer(frame) {
          if (!current()) return
          const last = view.value.items.at(-1)
          if (
            !last ||
            last.withheld ||
            last.id !== job ||
            last.attempt !== frame.attempt ||
            last.status !== 'running'
          )
            return
          if (
            last.updated > frame.updated ||
            (live && live.attempt === frame.attempt && live.updated > frame.updated)
          )
            return
          if (frame.offset && last.answer.length !== frame.offset) return reload()
          const answer = last.answer.slice(0, frame.offset) + frame.text
          live = { job, attempt: frame.attempt, updated: frame.updated, answer }
          // Only the server's full snapshot advances itemRevision. Other fields
          // (especially permissions and verification) may share this timestamp.
          view.value = { ...view.value, items: [...view.value.items.slice(0, -1), { ...last, answer }] }
        },
        revoked() {
          if (!current()) return
          stop()
          view.value = { jobs: [], items: [], conversations: [], approvals: [] }
          void load()
        },
        end() {
          if (current()) {
            // A retry may start on the same task before the next snapshot arrives.
            stop()
            load()
          }
        },
      }).catch(() => {
        if (!current()) return
        connection.value = '定时刷新中'
        retry = window.setTimeout(subscribe, backoff)
        backoff = Math.min(15000, backoff * 2)
        reload()
      })
    }
    subscribe()
  }

  function merge(next: WorkList) {
    if (next.order) {
      const byId = new Map([...view.value.items, ...next.items].map((j) => [j.id, j]))
      next.items = next.order.map((key) => byId.get(key)!).filter(Boolean)
    }
    const last = next.items.at(-1)
    if (
      live &&
      last?.id === live.job &&
      live.attempt === last.attempt &&
      !last.withheld &&
      last.status === 'running' &&
      last.updated < live.updated
    )
      next.items = [...next.items.slice(0, -1), { ...last, answer: live.answer }]
  }
  return { stop, follow, merge, connection, eventHead }
}
