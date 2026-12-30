<script setup lang="ts">
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, ref, shallowRef } from 'vue'
import type { MatchingPlan } from '@mira/contracts/matching'
import type { FeedbackPage, FeedbackReason, FeedbackTarget } from '@mira/contracts/catalog-maintenance'
import { can, PlatformError } from '../../../../../utils/request/platform.ts'
import { useResourceAction } from '../../../../resources/authoring/public'
import { ResourceNotice } from '../../../../resources/authoring/ui'
import { recordMatchFeedback, readMatchFeedback } from '../../client'

const props = defineProps<{ plan: MatchingPlan }>()
const emit = defineEmits<{ unavailable: [] }>()
const op = useResourceAction()
const page = shallowRef<FeedbackPage>()
const selected = ref('')
const reasons = { scope: '数据口径不对', fields: '缺少必要字段', missed: '已有合适能力却没找到' }
const kinds = {
  tool: '工具',
  service: '服务',
  skill: '技能',
  agent: '助手',
  soul: '角色',
  knowledge: '知识来源',
}
const allowed = () => can('creation.feedback')
const targets = computed(() => {
  const { selections, gaps, requirements } = props.plan
  const label = (id: string) => requirements.items.find((row) => row.id === id)?.object ?? id
  return [
    ...selections.map(({ requirementId, ref, title, digest }) => ({
      key: requirementId + ':' + ref.kind,
      requirementId,
      kind: ref.kind,
      label: label(requirementId) + ' · ' + title + ' · 版本 ' + ref.version,
      target: { ref, digest } satisfies FeedbackTarget,
    })),
    ...gaps.map(({ requirementId, expectedKind }) => ({
      key: requirementId + ':' + expectedKind,
      requirementId,
      kind: expectedKind,
      label: label(requirementId) + ' · 缺少' + kinds[expectedKind],
      target: { expectedKind } satisfies FeedbackTarget,
    })),
  ]
})
const choice = computed(() => targets.value.find((row) => row.key === selected.value))
const prior = computed(() =>
  page.value?.items.find(
    (item) => item.requirementId === choice.value?.requirementId && item.kind === choice.value.kind,
  ),
)

async function checked<T>(operation: () => Promise<T>) {
  const scope = props.plan
  try {
    if (!allowed()) throw new PlatformError(403, 'FORBIDDEN')
    const result = await operation()
    op.guard()
    if (scope !== props.plan || !allowed()) throw new PlatformError(409, 'STALE_SCOPE')
    return result
  } catch (error) {
    page.value = undefined
    if (
      error instanceof PlatformError &&
      [403, 404, 409].includes(error.status) &&
      !PlatformError.uncertain(error)
    )
      emit('unavailable')
    throw error
  }
}

function refresh() {
  if (!allowed() || op.reason) return
  page.value = undefined
  return op.run(async () => {
    page.value = await checked(() => readMatchFeedback(props.plan))
    selected.value = targets.value[0]?.key ?? ''
  })
}
function record(reason: FeedbackReason) {
  if (!allowed() || !choice.value || !page.value || prior.value || op.reason) return
  const { requirementId, target } = choice.value
  const { creationId, planId, revision: expectedRevision } = props.plan
  const current = page.value
  return op.submit(async (command) => {
    const result = await checked(() =>
      recordMatchFeedback({
        action: 'record',
        creationId,
        planId,
        expectedRevision,
        ...command,
        requirementId,
        reason,
        ...target,
      }),
    )
    page.value = { ...current, items: [...current.items, { requirementId, kind: result.kind, reason }] }
  }, '已记录反馈。原建议和企业词表保持不变。')
}
</script>

<template>
  <section v-if="allowed() && targets.length" class="p-stack" aria-label="建议反馈">
    <div class="p-row">
      <Btn :why="op.reason" @click="refresh">{{ page ? '刷新反馈' : '反馈建议或缺项' }}</Btn>
      <Btn v-if="page" :why="op.reason" @click="page = undefined">收起反馈</Btn>
    </div>
    <ResourceNotice :op="op" />
    <template v-if="page">
      <p class="p-muted">
        本批有 {{ page.unmet }} 项需求未满足，预计使用
        {{ page.estimatedE8 / 100000000 }} 元。反馈只用于改进匹配。
      </p>
      <label class="p-field"
        >选择需要反馈的建议或缺项
        <output v-if="op.reason">{{ choice?.label }} · {{ op.reason }}</output>
        <BaseSelect
          v-else
          v-model:value="selected"
          :options="targets.map((row) => ({ value: row.key, label: row.label }))"
        />
      </label>
      <p v-if="prior" role="status">已反馈「{{ reasons[prior.reason] }}」</p>
      <div v-else class="p-row">
        <Btn
          v-for="(label, code) in reasons"
          :key="code"
          :why="op.reason || (!choice && '请先选择一项建议或缺项')"
          @click="record(code)"
          >{{ label }}</Btn
        >
      </div>
    </template>
  </section>
</template>
