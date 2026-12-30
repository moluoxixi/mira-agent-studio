<script setup lang="ts">
import { NInput, NTable } from 'naive-ui'
import { computed, onMounted, ref } from 'vue'
import { useLatest } from '../../../../../composables/useLatest.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { current, go } from '../../../../../router/navigation.ts'
import { csv } from '../../../../../utils/files/download.ts'
import { can, principal } from '../../../../../utils/request/platform.ts'
import { categories, moment, pendingReason, protectChanges, useReceipt } from '../../../governance/public.ts'
import { exportLogs, systemLogs } from '../../client.ts'

const { run, busy, error } = useOperation()
const { execute, pending } = useReceipt(exportLogs)
const latest = useLatest(() => current.value)
const entries = ref<Awaited<ReturnType<typeof systemLogs>>>([])
const more = ref(false)
const filter = ref('')
const statuses: Record<string, string> = { open: '待处理', assigned: '已交接', resolved: '已办结' }
const visible = computed(() => {
  const query = filter.value.trim().toLowerCase()
  return entries.value.filter((row) =>
    [row.traceId, row.category, categories[row.category], statuses[row.state]].some((text) =>
      text.includes(query),
    ),
  )
})
const exportReason = computed(
  () =>
    (busy.value && pendingReason) ||
    (!pending.value && !visible.value.length && '请先加载日志或调整筛选条件。') ||
    (!pending.value && visible.value.length > 100 && '一次最多导出 100 条，请缩小筛选范围。'),
)
protectChanges(() => !!pending.value)

async function load(append = false) {
  const active = latest.begin()
  const owner = principal.value
  const previous = append ? entries.value : []
  entries.value = []
  more.value = false
  if (!can('log.read')) return
  const result = await systemLogs(previous.at(-1))
  if (!active() || principal.value !== owner || !can('log.read')) return
  entries.value = [...previous, ...result]
  more.value = result.length === 100
}

async function download() {
  if (
    !can('log.read') ||
    !can('log.export') ||
    (!pending.value && (!visible.value.length || visible.value.length > 100))
  )
    return
  const owner = principal.value
  const active = latest.begin()
  const report = await execute(
    pending.value ? undefined : { traceIds: visible.value.map((item) => item.traceId) },
  )
  if (!active() || principal.value !== owner || !can('log.read') || !can('log.export')) return
  csv('系统日志-' + report.exportId, [
    ['发生时间（UTC）', '类别', '状态', '追踪编号'],
    ...report.items.map((item) => [
      new Date(item.occurredMs).toISOString(),
      categories[item.category],
      statuses[item.state],
      item.traceId,
    ]),
  ])
}
onMounted(() => run(() => load()))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>系统日志</h1>
        <p>
          按组件和追踪编号核对当前企业的异常。<template v-if="can('audit.list')"
            >操作人和配置变更请查<Btn text type="primary" :why="busy && pendingReason" @click="go('audit')"
              >操作审计</Btn
            >。</template
          >
        </p>
      </div>
      <Btn :why="busy && pendingReason" @click="run(() => load())">刷新日志</Btn>
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <section class="p-panel p-stack">
      <label class="p-row"
        >筛选已加载日志<NInput
          v-model:value="filter"
          placeholder="组件、类别、状态或追踪编号"
          :input-props="{ type: 'search' }"
      /></label>
      <div class="p-between">
        <span class="p-muted" role="status">已匹配 {{ visible.length }} 条</span>
        <Btn v-if="can('log.export')" :why="exportReason" @click="run(download)">
          {{ pending ? '按原号核对并下载' : '导出匹配日志' }}
        </Btn>
      </div>
      <p v-if="pending && !busy" class="p-muted" role="status">
        上次导出结果待核对。操作号 {{ pending.requestId }}，核对时沿用原来的
        {{ pending.fields.traceIds.length }} 条记录。
      </p>
      <div v-if="visible.length" class="p-table">
        <NTable>
          <thead>
            <tr>
              <th>发生时间</th>
              <th>类别</th>
              <th>状态</th>
              <th>追踪编号</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in visible" :key="item.traceId">
              <td>{{ moment(item.occurredMs) }}</td>
              <td>
                {{ categories[item.category] }}<br /><small class="p-muted">{{ item.category }}</small>
              </td>
              <td>{{ statuses[item.state] }}</td>
              <td>
                <code>{{ item.traceId }}</code>
              </td>
            </tr>
          </tbody>
        </NTable>
      </div>
      <p v-else-if="!busy && !error" class="p-muted">
        {{ filter ? '没有匹配记录，请调整筛选内容。' : '当前企业暂无系统日志。' }}
      </p>
      <div v-if="more" class="p-actions">
        <Btn :why="busy && pendingReason" @click="run(() => load(true))">加载更早的日志</Btn>
      </div>
    </section>
  </div>
</template>

<style scoped>
code {
  display: block;
  max-width: 32ch;
  overflow-wrap: anywhere;
}
td:first-child {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
</style>
