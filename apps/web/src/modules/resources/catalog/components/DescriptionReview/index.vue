<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import type { CapabilityRef } from '@mira/contracts/capabilities'
import type { DescriptionReview } from '@mira/contracts/catalog-maintenance'
import { can, PlatformError } from '../../../../../utils/request/platform'
import { useResourceAction } from '../../../authoring/public'
import { ResourceNotice } from '../../../authoring/ui'
import { readDescription, changeDescription } from '../../client'

const props = defineProps<{ target: CapabilityRef }>()
const emit = defineEmits<{
  changed: [value: { title: string; revision: number }]
  protected: [active: boolean]
  unavailable: []
}>()
const current = shallowRef<DescriptionReview>()
const title = ref('')
const reason = ref('')
const op = useResourceAction(() => !!reason.value || !!title.value)
const state = { pending: '待复核', approved: '已核准', rejected: '已退回' }
const issue = computed(
  () =>
    op.reason ||
    (current.value?.review?.state === 'pending' &&
      current.value.review.own &&
      '本人不能复核自己的描述，请另一位维护者处理') ||
    (!reason.value.trim() && '请先填写修改或复核原因'),
)
watch(
  () => op.unsaved || op.busy,
  (value) => emit('protected', value),
  { flush: 'sync' },
)
function clear() {
  current.value = undefined
  reason.value = title.value = ''
}
function close() {
  if (op.discard()) clear()
}
function check(error: unknown): never {
  if (error instanceof PlatformError && [401, 403, 404].includes(error.status)) {
    clear()
    emit('unavailable')
  }
  throw error
}
async function load() {
  const result = await readDescription(props.target).catch(check)
  op.guard()
  current.value = result
  if (result.approved) emit('changed', result.approved)
}
function refresh() {
  if (!op.discard()) return
  clear()
  return op.run(load)
}
function change(action: 'propose' | 'approve' | 'reject') {
  if (issue.value || !current.value || (action === 'propose' && !title.value.trim())) return
  const pending = current.value.review?.state === 'pending'
  if (pending === (action === 'propose')) return
  const input = {
    ref: { ...props.target },
    sourceRevision: current.value.sourceRevision,
    expectedRevision: current.value.revision,
    reason: reason.value.trim(),
  }
  const update = action === 'propose' ? { action, title: title.value.trim() } : { action }
  const notice = {
    approve: '描述已核准。',
    reject: '已退回，已核准的描述不变。',
    propose: '已送交其他维护者复核。',
  }
  return op.submit(async (command) => {
    await changeDescription({ ...input, ...update, ...command }).catch(check)
    op.guard()
    clear()
    await load()
  }, notice[action])
}
</script>

<template>
  <div v-if="can('capabilities.reviewDescription') && can('capabilities.describe')" class="p-stack">
    <div class="p-row">
      <Btn class="secondary" :why="op.reason" @click="refresh">{{
        current ? '刷新复核记录' : '维护业务描述'
      }}</Btn>
      <Btn v-if="current" class="secondary" :why="op.reason" @click="close">收起复核</Btn>
    </div>
    <ResourceNotice :op="op" />
    <div v-if="current && !op.key && !op.busy" class="p-stack review">
      <div>
        <strong>{{ current.sourceTitle }} · 版本 {{ target.version }}</strong>
        <p class="p-muted">
          只改变当前版本的展示与检索描述。调用动作、字段和审批策略沿用来源定义，不调用模型。
        </p>
      </div>
      <p v-if="current.approved">生效描述 · {{ current.approved.title }}</p>
      <div v-if="current.review">
        <strong>{{ state[current.review.state] }} · 修订 {{ current.revision }}</strong>
        <p>{{ current.review.title }}</p>
        <p class="p-muted">修改原因 · {{ current.review.reason }}</p>
        <p v-if="current.review.decisionReason" class="p-muted">
          复核意见 · {{ current.review.decisionReason }}
        </p>
      </div>
      <p v-if="current.review?.state === 'pending' && current.review.own">
        你已提交这项修改，请另一位有权查看来源的维护者复核。
      </p>
      <template v-else>
        <label v-if="current.review?.state !== 'pending'" class="p-field">
          新的业务描述<input v-model="title" maxlength="256" @keydown.enter.prevent />
        </label>
        <label class="p-field">
          {{ current.review?.state === 'pending' ? '复核意见' : '修改原因' }}
          <input v-model="reason" maxlength="240" @keydown.enter.prevent />
        </label>
        <div v-if="current.review?.state === 'pending'" class="p-row">
          <Btn class="primary" :why="issue" @click="change('approve')">核准描述</Btn>
          <Btn class="secondary" :why="issue" @click="change('reject')">退回修改</Btn>
        </div>
        <div v-else class="p-row">
          <Btn
            class="primary"
            :why="issue || (!title.trim() && '请先填写新的业务描述')"
            @click="change('propose')"
          >
            提交复核
          </Btn>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.review {
  padding-inline-start: 14px;
  border-inline-start: 3px solid var(--purple);
  overflow-wrap: anywhere;
}
</style>
