<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { ui } from '../../../../../composables/useUi.ts'
import { requestId, PlatformError } from '../../../../../utils/request/platform.ts'
import { changeDelivery, deliveryStatus, type Delivery, type Change } from '../../recipients.ts'

const props = defineProps<{ jobId: string }>()
const { run, busy, error, success } = useOperation()
const data = ref<Delivery>()
const pending = ref<Change>()
const recipient = ref('')
watch(
  [recipient, pending],
  () => {
    ui.dirty = !!(recipient.value || pending.value)
  },
  { flush: 'sync' },
)
const labels = {
  none: '未指定收件人',
  waiting: '等待最终答复',
  available: '收件人可查看最终答复',
  revoked: '已撤回交付',
  blocked: '收件条件已失效，旧链接不可用',
}
const reason = computed(
  () =>
    (busy.value && '正在核对收件条件，请稍候。') ||
    (!recipient.value && '请先填写当前空间的收件成员编号。') ||
    (!/^[\w-]{1,96}$/.test(recipient.value) && '请核对企业成员编号后重试。') ||
    (recipient.value === data.value?.recipient && '当前收件人已具备资格，请填写其他成员编号。'),
)
const active = computed(() => data.value && ['available', 'waiting', 'blocked'].includes(data.value.state))
async function load() {
  data.value = undefined
  data.value = await deliveryStatus(props.jobId)
}
function recheck() {
  const command = pending.value
  if (!command) return
  return run(
    async () => {
      try {
        await changeDelivery(command)
      } catch (cause) {
        if (
          cause instanceof PlatformError &&
          [400, 401, 403, 404, 409].includes(cause.status) &&
          !['BAD_RESPONSE', 'STALE_SCOPE', 'DELIVERY_UNKNOWN'].includes(cause.code)
        ) {
          pending.value = undefined
          recipient.value = ''
        }
        data.value = undefined
        throw cause
      }
      pending.value = undefined
      recipient.value = ''
      await load()
    },
    command.recipient ? '已更新指定收件人。' : '已撤回交付。',
  )
}
function submit(target: string | null) {
  if (!data.value || busy.value || pending.value) return
  if (target === null ? !active.value : !data.value.allowed || reason.value || target !== recipient.value)
    return
  const description = target === null ? '撤回这份答复的交付？' : '把最终答复交给成员 ' + target + '？'
  if (!confirm(description + '原收件链接将失效，已经查看的内容无法收回。')) return
  pending.value = {
    requestId: requestId(),
    jobId: props.jobId,
    expectedRevision: data.value.revision,
    recipient: target,
  }
  return recheck()
}
onMounted(() => run(load))
</script>

<template>
  <section
    v-if="pending || error || data?.allowed || active || success"
    class="p-panel p-stack"
    :aria-busy="busy"
  >
    <h2>指定收件人</h2>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <p v-if="success" class="p-success" role="status">{{ success }}</p>
    <div v-if="pending" class="p-stack">
      <p>
        {{ pending.recipient ? '更换为 ' + pending.recipient : '撤回交付' }}的结果待确认，请按原编号核对。
      </p>
      <div class="p-row">
        <Btn :why="busy && '正在核对提交结果，请稍候。'" @click="recheck">核对原提交</Btn>
      </div>
    </div>
    <template v-else-if="data">
      <p>
        <span class="p-badge">{{ labels[data.state] }}</span>
        <strong v-if="data.recipient">{{ data.recipient }}</strong>
      </p>
      <p class="p-muted">仅交付这一次的最终答复，不共享问题、附件或会话记录。换人或撤回后旧链接失效。</p>
      <label v-if="data.allowed" class="p-field">
        当前空间的收件成员编号
        <TrimInput
          v-model="recipient"
          maxlength="96"
          placeholder="填写企业成员编号"
          :input-props="{ autocomplete: 'off' }"
        />
      </label>
      <div class="p-actions">
        <Btn v-if="data.allowed" type="primary" :why="reason" @click="submit(recipient)">{{
          active ? '更换收件人' : '指定收件人'
        }}</Btn>
        <Btn v-if="active" :why="busy && '正在核对收件条件，请稍候。'" @click="submit(null)">撤回交付</Btn>
      </div>
    </template>
    <div v-else class="p-row">
      <Btn :why="busy && '正在核对收件条件，请稍候。'" @click="run(load)">重新核对</Btn>
    </div>
  </section>
</template>
