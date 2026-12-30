<script setup lang="ts">
import { NInput, NTable } from 'naive-ui'
import { computed, onMounted, ref } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { can } from '../../../../../utils/request/platform.ts'
import { moment, pendingReason } from '../../../governance/public.ts'
import { listAudit } from '../../client.ts'

const { run, busy, error } = useOperation()
const items = ref<Awaited<ReturnType<typeof listAudit>>>([])
const filter = ref('')
const more = ref(false)
const actions = new Map([
  ['knowledge.search', '知识检索'],
  ['knowledge.probe', '测试知识库'],
  ['knowledge.bind', '绑定知识库'],
  ['knowledge.disable', '停用知识库'],
  ['capabilities.search', '能力检索'],
  ['capabilities.describe', '更新能力说明'],
  ['catalog.search', '资源检索'],
  ['catalog.submit', '提交资源'],
  ['catalog.review', '审核资源'],
  ['souls.save', '保存角色'],
  ['souls.publish', '发布角色'],
  ['skills.save', '保存技能'],
  ['skills.publish', '发布技能'],
  ['connections.register', '登记系统连接'],
  ['connections.grant', '授予连接权限'],
  ['connections.revoke', '撤回连接授权'],
  ['connections.rotate', '轮换系统连接'],
  ['connections.disable', '停用系统连接'],
  ['runtime.configure', '配置运行组合'],
  ['runtime.check', '检查运行组合'],
  ['runtime.publish', '发布运行组合'],
  ['runtime.withdraw', '撤回运行组合'],
  ['runtime.bind', '绑定运行环境'],
  ['runtime.claim', '领取运行任务'],
  ['runtime.observe', '记录运行状态'],
  ['runtime.mount', '挂载工作区'],
  ['runtime.generate', '生成回答'],
  ['runtime.freeze', '锁定回答结果'],
  ['runtime.save', '保存工作区'],
  ['runtime.release', '释放运行资源'],
  ['models.draft', '保存模型草稿'],
  ['models.probe', '测试模型'],
  ['models.publish', '发布模型'],
  ['models.enable', '启用模型'],
  ['models.disable', '停用模型'],
  ['models.setDefault', '设置默认模型'],
  ['agents.save', '保存助手'],
  ['agents.submit', '提交助手审核'],
  ['agents.decide', '审核助手'],
  ['agents.publish', '发布助手'],
  ['agents.trial', '试跑助手'],
  ['jobs.submit', '提交任务'],
  ['jobs.cancel', '取消任务'],
  ['jobs.retry', '重试任务'],
  ['jobs.resume', '继续任务'],
  ['grants.issue', '发放授权'],
  ['grants.approve', '审批授权'],
  ['grants.revoke', '撤销授权'],
  ['bindings.accept', '接收助手授权'],
  ['deployments.activate', '启用助手投放'],
  ['budget.quota', '调整预算上限'],
  ['budget.correct', '更正结算'],
  ['budget.exception', '申请临时额度'],
  ['budget.decide', '审批临时额度'],
  ['budget.baseline', '记录历史基线'],
  ['governance.export', '导出治理摘要'],
  ['log.export', '导出系统日志'],
  ['recovery.policy', '保存保留策略'],
  ['recovery.preview', '预览清理'],
  ['recovery.cleanup', '清理过期记录'],
  ['spaces.create', '创建空间'],
  ['spaces.add', '添加空间成员'],
  ['spaces.remove', '移除空间成员'],
])
const copied = ref<{ id: string; message: string }>()
const visible = computed(() => {
  const term = filter.value.trim().toLowerCase()
  return items.value.filter((item) =>
    [item.action, actions.get(item.action), item.actor, item.traceId].some((value) =>
      value?.toLowerCase().includes(term),
    ),
  )
})
async function copy(id: string) {
  if (!can('audit.list') || !visible.value.some((item) => item.traceId === id)) return
  copied.value = undefined
  try {
    await navigator.clipboard.writeText(id)
    copied.value = { id, message: '已复制完整编号。' }
  } catch {
    copied.value = { id, message: '无法自动复制，请选中完整编号手动复制。' }
  }
}
async function load(append = false) {
  copied.value = undefined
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
      <Btn :why="busy && pendingReason" @click="run(() => load())">刷新记录</Btn>
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <section class="p-panel p-stack">
      <label class="p-row"
        >筛选已加载记录<NInput
          v-model:value="filter"
          placeholder="操作人、动作或追踪编号"
          :input-props="{ type: 'search' }"
      /></label>
      <div v-if="visible.length" class="p-table">
        <NTable>
          <thead>
            <tr>
              <th>动作</th>
              <th>操作人和时间</th>
              <th>追踪编号</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in visible" :key="item.traceId">
              <td>
                {{ actions.get(item.action) ?? item.action }}
                <small v-if="actions.has(item.action)" class="p-muted">{{ item.action }}</small>
              </td>
              <td>
                {{ item.actor }}
                <small class="p-muted">{{ moment(item.occurredMs) }}</small>
              </td>
              <td>
                <details>
                  <summary>
                    <span>追踪编号 </span
                    >{{
                      item.traceId.length > 12
                        ? item.traceId.slice(0, 6) + '…' + item.traceId.slice(-4)
                        : item.traceId
                    }}
                  </summary>
                  <code>{{ item.traceId }}</code>
                  <Btn text type="primary" :why="busy && pendingReason" @click="run(() => copy(item.traceId))"
                    >复制完整编号</Btn
                  >
                  <p v-if="copied?.id === item.traceId" role="status">{{ copied.message }}</p>
                </details>
              </td>
            </tr>
          </tbody>
        </NTable>
      </div>
      <p v-else-if="!busy" class="p-muted">
        {{ filter ? '未找到匹配记录，请调整筛选内容。' : '本企业暂无已登记的操作。' }}
      </p>
      <div v-if="more" class="p-actions">
        <Btn :why="busy && pendingReason" @click="run(() => load(true))">更早记录</Btn>
      </div>
    </section>
  </div>
</template>

<style scoped>
.p-table {
  container-type: inline-size;
}
small {
  display: block;
  font-variant-numeric: tabular-nums;
}
summary {
  display: list-item;
  color: var(--accent);
  cursor: pointer;
}
summary span {
  display: none;
}
code {
  display: block;
  overflow-wrap: anywhere;
  color: var(--soft);
  font-family: ui-monospace, monospace;
  user-select: all;
  margin-block: 6px;
}
@container (max-width: 500px) {
  .p-table :deep(table),
  thead,
  tbody {
    display: block;
  }
  summary span {
    display: inline;
  }
  tr {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .p-table th:last-child {
    display: none;
  }
  .p-table td:last-child {
    grid-column: 1 / -1;
    padding-top: 0;
  }
  .p-table td:not(:last-child) {
    border-bottom: none;
    padding-bottom: 6px;
  }
}
</style>
