<script setup lang="ts">
import { NInput } from 'naive-ui'
import { computed, nextTick, onMounted, ref, shallowRef } from 'vue'
import type { CatalogHealth } from '@mira/contracts/catalog-maintenance'
import { useResourceAction } from '../../../authoring/public'
import { ResourceNotice } from '../../../authoring/ui'
import { catalogHealth } from '../../client'

const props = defineProps<{ showHealth: boolean }>()
const panel = ref<HTMLElement>()
const status = shallowRef<CatalogHealth>()
const reason = ref('')
const op = useResourceAction(() => !!reason.value)
const issue = computed(
  () =>
    op.reason ||
    (!status.value && '请先读取目录状态') ||
    (!status.value?.backlog && !status.value?.invalid && '当前没有积压或待清理项，出现异常后可修复') ||
    (!reason.value.trim() && '请先填写修复原因'),
)
function close() {
  if (!op.discard()) return
  reason.value = ''
  status.value = undefined
}
function refresh() {
  if (!op.discard()) return
  reason.value = ''
  status.value = undefined
  return op.run(async () => {
    const current = await catalogHealth({ action: 'status' })
    op.guard()
    status.value = current
  })
}
onMounted(async () => {
  if (!props.showHealth) return
  await refresh()
  await nextTick()
  panel.value?.focus()
})
function repair() {
  if (issue.value || !status.value) return
  const expectedRevision = status.value.revision
  const explanation = reason.value.trim()
  if (!window.confirm('按当前授权补齐本空间索引，清理失效副本？')) return
  status.value = undefined
  return op.submit(async (command) => {
    const current = await catalogHealth({
      action: 'rebuild',
      ...command,
      expectedRevision,
      reason: explanation,
    })
    op.guard()
    reason.value = ''
    status.value = current
  }, '已核对本次修复结果，请检查剩余积压。')
}
</script>

<template>
  <div ref="panel" tabindex="-1" class="p-stack" role="region" aria-label="目录异常">
    <div class="p-row">
      <Btn :why="op.reason" @click="refresh">{{ status ? '刷新目录状态' : '核对目录异常' }}</Btn>
      <Btn v-if="status" :why="op.reason" @click="close"> 收起异常 </Btn>
    </div>
    <ResourceNotice :op="op" />
    <template v-if="status">
      <p>
        当前空间可核验的本地来源共有 {{ status.head }} 条变更，已按顺序处理 {{ status.watermark }} 条。
        {{ status.checkedMs ? '上次核对 ' + new Date(status.checkedMs).toLocaleString() : '尚无核对时间' }}
      </p>
      <dl class="metrics">
        <div>
          <dt>积压</dt>
          <dd>{{ status.backlog }}</dd>
        </div>
        <div>
          <dt>已失效</dt>
          <dd>{{ status.invalid }}</dd>
        </div>
        <div>
          <dt>缺少描述</dt>
          <dd>{{ status.missing }}</dd>
        </div>
        <div>
          <dt>疑似重复</dt>
          <dd>{{ status.duplicates }}</dd>
        </div>
        <div>
          <dt>可用索引</dt>
          <dd>{{ status.processed }}</dd>
        </div>
        <div>
          <dt>已清理</dt>
          <dd>{{ status.cleaned }}</dd>
        </div>
      </dl>
      <p class="p-muted">
        当前统计只含你仍可查看的本地来源。修复按空间分批进行，疑似重复的资源须回到来源分别核实。本次费用
        {{ status.costE8 / 100000000 }} 元。
      </p>
      <div v-if="status.backlog || status.invalid" class="p-row">
        <label class="p-field">修复原因<NInput v-model:value="reason" maxlength="240" /></label>
        <Btn type="primary" :why="issue" @click="repair">修复当前空间</Btn>
      </div>
    </template>
  </div>
</template>

<style scoped>
.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
  gap: 10px;
  margin: 0;
  padding-block: 10px;
  border-block: 1px solid var(--line);
}
.metrics dt {
  color: var(--text);
  font-size: 13px;
}
.metrics dd {
  margin: 2px 0 0;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
</style>
