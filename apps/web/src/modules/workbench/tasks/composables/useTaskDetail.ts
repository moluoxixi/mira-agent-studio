import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { ActionSummary } from '@mira/contracts/execution'
import type { WorkSummary } from '@mira/domain/web'
import type { useInboxTarget } from '../../inbox/public'
import { requestJobs } from '../api'
import { toast } from '../../../../composables/useUi'
import { team, state } from '../../../../composables/useSession'
import { dateInput } from '../../../../utils/time'
import { retryReason, scheduleReason } from '../presentation'
import type { useWork } from './useWork'

export function useTaskDetail(
  work: ReturnType<typeof useWork>,
  tab: Ref<string>,
  key: Ref<string>,
  inbox: ReturnType<typeof useInboxTarget>,
) {
  const { view, busy, action, load, connection, eventHead } = work
  const { target, missing } = inbox
  // Closing and reopening the same task can preserve both its id and revision.
  // Keep visits separate, and invalidate parameter lookups even within a visit.
  let visit = 0,
    inspection = 0
  let openedRequest: string | undefined
  onBeforeUnmount(() => {
    visit++
    inspection++
  })

  const mode = ref<'detail' | 'reject' | 'time'>('detail'),
    reason = ref(''),
    date = ref('')
  const selected = computed(() =>
    tab.value === '待我审批' ? undefined : view.value.jobs.find((j) => j.id === key.value),
  )

  const retryWhy = computed(() => (selected.value ? retryReason(selected.value) : ''))
  const application = computed(() =>
    tab.value === '待我审批' ? view.value.approvals.find((a) => a.id === key.value) : undefined,
  )
  // A task can leave the active filter while the user is viewing its progress.
  // Resolve it from the same authorised collection, never from a different role.
  const picked = computed(() =>
    missing.value ? undefined : tab.value === '待我审批' ? application.value : selected.value,
  )
  const canReschedule = computed(() => {
    const job = selected.value
    return (
      !!job &&
      !job.withheld &&
      !job.actions?.length &&
      ['approval', 'scheduled', 'queued'].includes(job.status)
    )
  })
  watch(canReschedule, (allowed) => {
    if (!allowed && mode.value === 'time') mode.value = 'detail'
  })
  const reviewAction = computed(() => application.value?.actions?.find((a) => a.status === 'review'))
  const manual = ref<ActionSummary>()
  const inspecting = ref('')
  const manualKey = computed(() =>
    application.value?.operationName &&
    !reviewAction.value &&
    application.value.approvalRequestId === openedRequest
      ? [team.value.id, key.value, application.value.updated, openedRequest].join('/')
      : undefined,
  )
  watch(
    manualKey,
    async (stamp) => {
      const request = ++inspection
      manual.value = undefined
      inspecting.value = ''
      if (!stamp) return
      inspecting.value = '正在读取原始参数，请稍候'
      try {
        const result = await requestJobs<ActionSummary>({
          op: 'inspect',
          team: team.value.id,
          id: key.value,
          approvalRequestId: openedRequest,
        })
        if (request !== inspection) return
        manual.value = result
        inspecting.value = ''
      } catch {
        if (request === inspection) inspecting.value = '参数已不可用，请关闭弹窗并刷新任务列表'
      }
    },
    { flush: 'sync' },
  )
  const proposed = computed(() => reviewAction.value || manual.value)
  const shown = computed(() =>
    picked.value && manual.value ? { ...picked.value, actions: [manual.value] } : picked.value,
  )
  const canDecide = computed(() => !!application.value)
  const selfWhy = computed(() =>
    (picked.value?.owner === state.value.me.id || picked.value?.requestedBy === state.value.me.id) &&
    (picked.value?.via === 'staff' ||
      team.value.requireReview ||
      team.value.approveTasks ||
      picked.value?.requiredApproval ||
      !!proposed.value ||
      !!manualKey.value)
      ? '请另一位发布人或管理员处理此申请'
      : '',
  )
  const isBusy = computed(() => (busy.value ? '正在处理，请稍候' : ''))
  function open(item: WorkSummary) {
    visit++
    openedRequest = item.approvalRequestId
    key.value = item.id
    mode.value = 'detail'
    reason.value = ''
    date.value = dateInput(Math.max(item.due, Date.now() + 120000))
  }
  function closeDetail() {
    visit++
    openedRequest = undefined
    target.value = key.value = ''
  }
  watch(missing, closeDetail)
  watch(picked, (item) => {
    // A refreshed list can contain another request for the same job. Never
    // carry an open confirmation or rejection reason into that request.
    if (item && application.value && item.approvalRequestId !== openedRequest) {
      closeDetail()
      if (!busy.value) toast('审批申请已更新，请重新打开核对', true)
      return
    }
    if (key.value && !target.value && !item) closeDetail()
  })
  async function update(op: 'approve' | 'reject' | 'reschedule' | 'cancel' | 'resume' | 'retry') {
    const origin = visit
    const deciding = op === 'approve' || op === 'reject'
    const request = application.value
    if (deciding && (inspecting.value || !request || request.approvalRequestId !== openedRequest)) return
    if (op === 'approve' && selfWhy.value) return
    if (!picked.value || busy.value) return
    if (op === 'reschedule') {
      if (!canReschedule.value) return
      const why = scheduleReason(date.value, Date.now())
      if (why) return toast(why, true)
    }
    if (
      op === 'approve' &&
      !confirm(
        proposed.value?.kind === 'review'
          ? '已核对意见，批准继续办理？'
          : proposed.value
            ? '确认按以上参数执行这一次操作？'
            : '确认按原申请的权限运行该任务？',
      )
    )
      return
    if (
      op === 'cancel' &&
      picked.value?.operationName &&
      !confirm('已执行的外部操作不会自动撤回。继续停止吗？')
    )
      return
    const changed = await action(
      {
        op,
        id: key.value,
        ...(op === 'reschedule' && { due: Date.parse(date.value) }),
        ...(op === 'reject' && { reason: reason.value }),
        ...(deciding && { proof: proposed.value?.proof }),
        ...(deciding &&
          request?.approvalRequestId && {
            approvalRequestId: request.approvalRequestId,
            expectedRevision: request.updated,
            commandId: 'review-' + request.approvalRequestId,
          }),
      },
      '已处理任务',
    )
    if (origin !== visit) return
    if (changed) closeDetail()
    else if (target.value) await load()
  }

  return {
    open,
    closeDetail,
    picked,
    selected,
    application,
    canDecide,
    canReschedule,
    retryWhy,
    mode,
    reason,
    date,
    shown,
    inspecting,
    proposed,
    selfWhy,
    isBusy,
    action,
    update,
    connection,
    eventHead,
  }
}
