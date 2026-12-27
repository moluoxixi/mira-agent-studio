<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { moment, pendingReason } from '../../../governance/public.ts'
import { listAudit } from '../../client.ts'

const { run, busy, error } = useOperation()
const items = ref<Awaited<ReturnType<typeof listAudit>>>([])
const filter = ref('')
const more = ref(false)
const visible = computed(() => {
  const term = filter.value.trim().toLowerCase()
  return items.value.filter((item) =>
    [item.action, item.actor, item.traceId].some((value) => value.toLowerCase().includes(term)),
  )
})
async function load(append = false) {
  const result = await listAudit(append ? items.value.at(-1) : undefined)
  items.value = append ? [...items.value, ...result] : result
  more.value = result.length === 100
}
onMounted(() => run(() => load()))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>操作审计</h1>
        <p>按时间追溯企业内的操作记录。此处仅显示动作、操作人和追踪编号。</p>
      </div>
      <Btn class="secondary" :why="busy && pendingReason" @click="run(() => load())">刷新记录</Btn>
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <section class="p-panel p-stack">
      <label class="p-row"
        >筛选已加载记录<input v-model="filter" type="search" placeholder="操作人、动作或追踪编号"
      /></label>
      <div v-if="visible.length" class="p-table">
        <table>
          <thead>
            <tr>
              <th>操作时间</th>
              <th>操作人</th>
              <th>动作</th>
              <th>追踪编号</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in visible" :key="item.traceId">
              <td>{{ moment(item.occurredMs) }}</td>
              <td>{{ item.actor }}</td>
              <td>{{ item.action }}</td>
              <td>
                <code>{{ item.traceId }}</code>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!busy" class="p-muted">
        {{ filter ? '未找到匹配记录，请调整筛选内容。' : '本企业暂无已登记的操作。' }}
      </p>
      <div v-if="more" class="p-actions">
        <Btn class="secondary" :why="busy && pendingReason" @click="run(() => load(true))">更早记录</Btn>
      </div>
    </section>
  </div>
</template>

<style scoped>
td:first-child {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
code {
  display: block;
  max-width: 32ch;
  overflow-wrap: anywhere;
  color: var(--soft);
  font-family: ui-monospace, monospace;
}
</style>
