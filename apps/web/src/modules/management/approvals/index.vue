<script setup lang="ts">
import { onMounted, ref, computed } from 'vue'
import { RefreshCw, Check } from '@lucide/vue'
import { approvalPaths } from './api'
import { useEnterprise } from '../../../utils/request/session'
import { confirmAction, toast } from '../../../composables/useUi'
import { dateTime } from '../../../utils/time'
import Empty from '../../../components/Empty/index.vue'
type Request = {
  jobId: string
  approvalRequestId: string
  agentId: string
  agentVersion: number
  text: string
  requester: string
  revision: number
  expiresAt: number
}
const call = useEnterprise(),
  busy = ref(false),
  error = ref(''),
  items = ref<Request[]>([])
const wait = computed(() => (busy.value ? '正在核对审批结果，请稍候' : ''))
const commands = new Map<string, string>()
async function load(row?: Request, decision?: 'approve' | 'reject') {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (row && decision) {
      const key = [row.approvalRequestId, decision, row.revision].join('/')
      if (!commands.has(key)) commands.set(key, crypto.randomUUID())
      await call(approvalPaths.decide, {
        jobId: row.jobId,
        approvalRequestId: row.approvalRequestId,
        expectedRevision: row.revision,
        commandId: commands.get(key),
        decision,
      })
      toast(decision === 'approve' ? '已批准 Agent 执行' : '已驳回本次执行')
    }
    const data = await call<{ items: Request[] }>(approvalPaths.pending)
    items.value = data.items
  } catch (e) {
    items.value = []
    error.value =
      (e as { status?: number }).status === 403
        ? '没有执行审批权限，请联系企业管理员。'
        : '未能核对最新状态。请刷新，确认申请仍然有效后再处理。'
  } finally {
    busy.value = false
  }
}
function decide(row: Request, decision: 'reject' | 'approve') {
  const accept = decision === 'approve'
  confirmAction(
    accept ? '批准本轮 Agent 执行？' : '驳回本轮执行？',
    row.requester + ' 提交给 ' + row.agentId + ' 的申请。此决定仅影响本轮运行，出库仍须在仓储系统审批。',
    () => load(row, decision),
    accept ? '批准执行' : '确认驳回',
    !accept,
  )
}
onMounted(() => load())
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>执行审批</h1>
      <p>核对发起人和申请内容，决定是否允许 Agent 执行本轮任务。</p>
    </div>
    <Btn class="secondary" :why="wait" @click="load()"><RefreshCw />刷新</Btn>
  </header>
  <p class="info warn" role="alert" v-if="error">{{ error }}</p>
  <Empty
    v-if="!busy && !error && !items.length"
    title="暂无待审批任务"
    detail="指派给你的执行申请会出现在这里。出库审批请前往仓储系统。"
  />
  <div class="stack">
    <article class="web-card stack" v-for="row in items" :key="row.approvalRequestId">
      <div class="row wrap">
        <strong>{{ row.agentId }} · 第 {{ row.agentVersion }} 版</strong><span>{{ row.requester }} 发起</span
        ><span class="push">{{ dateTime(row.expiresAt) }} 前处理</span>
      </div>
      <p class="proposal">{{ row.text }}</p>
      <div class="row wrap">
        <Btn class="primary" :why="wait" @click="decide(row, 'approve')"><Check />批准执行</Btn
        ><Btn class="secondary" :why="wait" @click="decide(row, 'reject')">驳回</Btn>
      </div>
    </article>
  </div>
</template>
<style scoped>
.proposal {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.row span {
  color: var(--soft);
  font-size: 13px;
}
</style>
