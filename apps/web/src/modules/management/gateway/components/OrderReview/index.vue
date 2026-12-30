<script setup lang="ts">
import { NInput } from 'naive-ui'
import { computed, ref, watch } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { principal } from '../../../../../utils/request/platform.ts'
import { reviewDecision, reviewDetails, type OrderCheck } from '../../client.ts'

const call = ref('')
const item = ref<OrderCheck>()
const { run, busy, success, error } = useOperation()
const waiting = computed(() => (busy.value ? '正在核对，请稍候' : ''))
const lookup = computed(
  () => waiting.value || (!/^[a-zA-Z0-9_-]{1,96}$/.test(call.value.trim()) ? '请填写申请人提供的原单号' : ''),
)
const reason = computed(
  () =>
    waiting.value ||
    (item.value?.reviewed
      ? '你已复核该单，请由另一名指定审核人完成复核'
      : item.value && item.value.votes >= 2
        ? '两名审核人已同意，请由申请人提交原单'
        : ''),
)
watch([call, principal], () => {
  item.value = undefined
  success.value = ''
  error.value = ''
})
function inspect() {
  const id = call.value.trim(),
    user = principal.value
  if (lookup.value) return
  return run(async () => {
    item.value = undefined
    const result = await reviewDetails(id)
    if (call.value.trim() === id && principal.value === user) item.value = result
  })
}
function decide(decision: 'approved' | 'rejected') {
  const order = item.value
  if (!order || reason.value) return
  return run(
    async () => {
      item.value = undefined
      await reviewDecision(order, decision)
    },
    decision === 'approved' ? '已同意本次出库，企业仍需独立审批。' : '已拒绝本次出库。',
  )
}
</script>
<template>
  <section class="p-panel p-stack">
    <h2>出库原单复核</h2>
    <p class="p-muted">按申请人提供的原单号核对商品、数量和用途。两名指定审核人需分别核对同一笔申请。</p>
    <form class="p-row" @submit.prevent="inspect">
      <label class="p-field"
        >原单号<NInput v-model:value="call" maxlength="96" :input-props="{ autocomplete: 'off' }"
      /></label>
      <Btn attr-type="submit" :why="lookup">核对原单</Btn>
    </form>
    <template v-if="item">
      <div class="p-between">
        <strong>出库 {{ item.args.sku }} × {{ item.args.quantity }}</strong>
        <span class="p-badge">{{ item.votes }} / 2 人已同意</span>
      </div>
      <dl class="p-form">
        <div>
          <dt>申请人</dt>
          <dd>{{ item.actor }} · {{ item.scope }}</dd>
        </div>
        <div>
          <dt>用途</dt>
          <dd>{{ item.purpose }}</dd>
        </div>
        <div>
          <dt>服务与工具</dt>
          <dd>{{ item.serviceId }} v{{ item.version }} · {{ item.name }} v{{ item.toolVersion }}</dd>
        </div>
        <div>
          <dt>本人确认有效期至</dt>
          <dd>{{ new Date(item.expiresMs).toLocaleString() }}</dd>
        </div>
      </dl>
      <div class="p-actions">
        <Btn :why="reason" @click="decide('rejected')">拒绝出库</Btn>
        <Btn type="primary" :why="reason" @click="decide('approved')">同意本次出库</Btn>
      </div>
    </template>
    <p v-if="success" role="status">{{ success }}</p>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
  </section>
</template>
