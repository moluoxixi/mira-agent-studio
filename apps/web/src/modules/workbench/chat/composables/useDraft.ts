import { ref, computed, watch, type Ref } from 'vue'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { AgentConfig } from '@mira/contracts/agents'
import { useAttachments } from '../../../../composables/useAttachments'
import { ui, attempt } from '../../../../composables/useUi'
import { team } from '../../../../composables/useSession'
import { now } from '../../../../utils/time'
import { extractFile } from '../../../../utils/files/extract'
import { lookupPrompt, operationChoices } from '../../../management/business/public'
import { scheduleReason } from '../../tasks/public'

export function useDraft(
  config: Readonly<Ref<AgentConfig | undefined>>,
  ready: Ref<boolean>,
  busy: Ref<boolean>,
  replaces: Ref<string>,
) {
  const prompt = ref('')
  const { files, reading, why: attachmentWhy, clear, append } = useAttachments((file) => extractFile(file))
  const operation = ref<ChatRequest['operation']>(),
    schedule = ref(''),
    approval = ref(false),
    reason = ref('')
  const operations = computed(() =>
    operationChoices(config.value, team.value.services, team.value.mcpServers),
  )
  const selected = computed(() =>
    operations.value.find(
      (o) => o.service.id === operation.value?.service && o.cap.id === operation.value?.cap,
    ),
  )
  const queryHint = computed(() =>
    lookupPrompt(config.value, team.value.services, !!selected.value, false, team.value.mcpServers),
  )
  const requiredApproval = computed(
    () =>
      !!(
        !!replaces.value ||
        team.value.approveTasks ||
        config.value?.approve ||
        selected.value?.service.approval ||
        selected.value?.service.type === 'http'
      ),
  )
  const review = computed(() => requiredApproval.value || approval.value)
  const why = computed(() =>
    !ready.value
      ? '正在加载对话，请稍候'
      : busy.value
        ? '正在提交，请稍候'
        : reading.value
          ? '正在读取附件，请稍候'
          : !config.value
            ? '请先选择可用的 Agent'
            : replaces.value && !operation.value
              ? '请先指定补救操作并确认参数'
              : operation.value && !selected.value
                ? '操作已不可用，请移除或重新选择'
                : queryHint.value ||
                  (!prompt.value.trim()
                    ? '输入问题后即可发送'
                    : scheduleReason(schedule.value, now.value, true)),
  )
  const nonce = ref(crypto.randomUUID())
  watch(
    [prompt, files, operation, schedule, approval, reason],
    () => {
      ui.dirty = !!(
        prompt.value ||
        files.value.length ||
        operation.value ||
        schedule.value ||
        approval.value ||
        reason.value
      )
      nonce.value = crypto.randomUUID()
    },
    { deep: true },
  )
  function clearPlan() {
    schedule.value = ''
    approval.value = false
    reason.value = ''
  }
  function reset() {
    clear()
    prompt.value = ''
    operation.value = undefined
    clearPlan()
  }
  async function addFiles(list: File[]) {
    if (reading.value || busy.value || !list.length) return
    await attempt(() => append(list), { background: true })
  }

  return {
    config,
    busy,
    replaces,
    prompt,
    files,
    reading,
    attachmentWhy,
    operation,
    schedule,
    approval,
    reason,
    operations,
    selected,
    requiredApproval,
    queryHint,
    review,
    why,
    nonce,
    reset,
    addFiles,
  }
}
