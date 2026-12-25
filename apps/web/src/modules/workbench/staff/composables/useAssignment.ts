import { computed, ref, watch, type Ref } from 'vue'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { Lane } from '@mira/contracts/staff'
import type { EmployeeView } from '@mira/domain/staff'
import { team } from '../../../../composables/useSession'
import { attempt } from '../../../../composables/useUi'
import { extractFile } from '../../../../utils/files/extract'
import { useAttachments } from '../../../../composables/useAttachments'

export function useAssignment(employee: EmployeeView, lane: Ref<Lane>, initialAgent?: string) {
  const available = computed(() =>
    employee.abilities.filter((a) => a.ready && (lane.value === 'post' || a.personal)),
  )
  const agent = ref(available.value.find((a) => a.id === initialAgent)?.id || available.value[0]?.id || '')
  const tools = computed(() =>
    employee.status === 'active' ? available.value.find((a) => a.id === agent.value)?.tools || [] : [],
  )
  const op = ref<ChatRequest['operation']>()
  const toolOpen = ref(false)
  const confirmed = ref(false)
  const approval = ref(false)
  const reason = ref('')
  const tool = computed(() =>
    tools.value.find((t) => t.service.id === op.value?.service && t.cap.id === op.value?.cap),
  )
  const approvalNeeded = computed(() => team.value.approveTasks || tool.value?.service.approval)
  const attachments = useAttachments((file) => extractFile(file))
  const nonce = crypto.randomUUID()

  function change(next?: ChatRequest['operation']) {
    op.value = next
    toolOpen.value = false
    confirmed.value = false
  }
  watch(agent, () => change(), { flush: 'sync' })
  watch(
    lane,
    () => {
      attachments.clear()
      agent.value = available.value[0]?.id || ''
      change()
      approval.value = false
      reason.value = ''
    },
    { flush: 'sync' },
  )

  const blocked = computed(() => {
    if (attachments.reading.value) return '正在读取附件，完成后可提交'
    if (op.value && !tool.value) return '本次操作已不可用，请移除后重新选择'
    if (op.value && !confirmed.value) return '请先核对并确认本次 MCP 操作'
    if ((approvalNeeded.value || approval.value) && !reason.value.trim())
      return '请填写提供给审批人的申请说明'
    return ''
  })
  function submission() {
    return {
      nonce,
      files: attachments.files.value,
      operation: op.value,
      confirmed: confirmed.value,
      approval: approval.value,
      reason: reason.value,
    }
  }
  async function addFiles(list: File[]) {
    if (!list.length || attachments.reading.value) return
    await attempt(() => attachments.append(list), { background: true })
  }

  return {
    available,
    agent,
    tools,
    tool,
    op,
    toolOpen,
    change,
    confirmed,
    approval,
    approvalNeeded,
    reason,
    blocked,
    files: attachments.files,
    attachmentWhy: attachments.why,
    addFiles,
    submission,
  }
}
export type Assignment = ReturnType<typeof useAssignment>
