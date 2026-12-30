<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Check, RefreshCw, ShieldCheck } from '@lucide/vue'
import type { ReviewItem } from '@mira/contracts/agent-studio'
import { go } from '../../../../../router/navigation'
import { can, principal } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { toolLabel } from '../../../../workbench/tasks/public'
import { decideReview, listReviews, type ReviewAction } from '../../client'

const { busy, error, success, run } = useOperation()
const rows = ref<ReviewItem[]>([]),
  history = ref(false)
const selected = ref<{ id: string; action: ReviewAction }>()
const states: Record<string, string> = {
  approved: '审核通过',
  rejected: '已驳回',
  pending: '待审核',
  cancelled: '已撤回',
}
const modes = { answer: '直接回答', auto: '自动选择', flow: '按流程办理' }
const actions = { approved: '同意', rejected: '驳回', publish: '发布', cancel: '撤回送审' }
const ended = (row: ReviewItem) =>
  Boolean(row.version) || row.state === 'rejected' || row.state === 'cancelled'
const items = computed(() => rows.value.filter((row) => ended(row) === history.value))
async function refresh() {
  selected.value = undefined
  rows.value = []
  rows.value = await listReviews()
}
onMounted(() => run(refresh))
function choose(row: ReviewItem, action: ReviewAction) {
  selected.value = { id: row.reviewId, action }
}
function apply(row: ReviewItem) {
  if (!selected.value || selected.value.id !== row.reviewId) return
  const action = selected.value.action
  return run(
    async () => {
      const result = await decideReview(row, action)
      await refresh()
      history.value = !!result.version || ['cancelled', 'rejected'].includes(result.state)
    },
    action === 'publish' ? '已发布，可在 Agent 中心单独授权。' : '审核状态已更新。',
  )
}
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>审核中心</h1>
        <p>按送审时的草稿修订核验。发布后还需要授权、接收和投放。</p>
      </div>
      <Btn :why="busy && '正在核对审核记录，完成后即可刷新'" @click="run(refresh)"><RefreshCw />刷新</Btn>
    </header>
    <nav class="p-tabs" aria-label="审核状态">
      <Btn
        text
        :aria-pressed="!history"
        @click="
          () => {
            history = false
            selected = undefined
          }
        "
      >
        待处理
      </Btn>
      <Btn
        text
        :aria-pressed="history"
        @click="
          () => {
            history = true
            selected = undefined
          }
        "
      >
        已结束
      </Btn>
    </nav>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <p v-if="success" role="status">{{ success }}</p>
    <article v-for="row in items" :key="row.reviewId" class="p-panel p-stack">
      <header class="p-between">
        <h2 class="p-row"><ShieldCheck />{{ row.title }} · 稿件修订 {{ row.draftRevision }}</h2>
        <span class="p-badge">{{ row.version ? '已发布 v' + row.version : states[row.state] }}</span>
      </header>
      <p>
        提交人 {{ row.author }} · {{ row.verified ? '试跑已通过' : '未验证' }} · {{ modes[row.execution] }} ·
        {{ row.delivery === 'stream' ? '流式' : '整段' }}回答
      </p>
      <div class="p-row">
        <span v-if="row.knowledge" class="p-badge">企业知识</span>
        <span v-if="row.collaborators" class="p-badge">{{ row.collaborators }} 位协作者</span>
        <span v-if="row.inventoryReviewers" class="p-badge"
          >{{ row.inventoryReviewers }} 位可接收只读库存回执</span
        >
        <span v-for="tool in row.tools" :key="tool.serviceDigest + tool.definitionDigest" class="p-badge"
          >{{ toolLabel(tool.name) }} · {{ tool.serviceId }} v{{ tool.version }} ·
          {{ tool.policy.effect === 'write' ? '写入' : '只读' }}</span
        >
        <span v-if="!row.tools.length" class="p-muted">无业务工具</span>
        <span v-if="row.reservedVersion">预留 v{{ row.reservedVersion }}</span>
      </div>
      <p v-if="row.votesRequired === 2">涉及业务写入，须由两位不同的审核人确认。</p>
      <div class="p-between">
        <small>已表决 {{ row.votesCast }} / {{ row.votesRequired }} 人</small>
        <div v-if="row.version && principal?.space && can('agents.list')" class="p-row">
          <Btn @click="go('agents/versions')">查看发布版本</Btn>
          <Btn
            v-if="can('grants.list') && can('grants.issue')"
            @click="go('agents/grants/' + row.agentId + '/' + row.version)"
            >授权此版本</Btn
          >
        </div>
        <div v-if="!ended(row)" class="p-row">
          <template v-if="row.state === 'pending' && row.canDecide && can('agents.decide')">
            <Btn @click="choose(row, 'rejected')">驳回</Btn>
            <Btn type="primary" @click="choose(row, 'approved')"><Check />同意</Btn>
          </template>
          <Btn
            v-if="row.state === 'pending' && row.author === principal?.actor && can('agents.cancel')"
            @click="choose(row, 'cancel')"
            >撤回送审</Btn
          >
          <Btn
            v-if="row.state === 'approved' && row.author === principal?.actor && can('agents.publish')"
            type="primary"
            @click="choose(row, 'publish')"
            >发布</Btn
          >
        </div>
      </div>
      <details>
        <summary>核对送审信息</summary>
        <p>编号 {{ row.reviewId }}</p>
        <p>稿号 {{ row.draftId }}</p>
        <p>内容摘要 {{ row.digest }}</p>
      </details>
      <div v-if="selected?.id === row.reviewId" class="p-between">
        <p>已核对助手、修订和权限范围，确认{{ actions[selected.action] }}这份候选？</p>
        <div class="p-row">
          <Btn :why="busy && '正在处理，请稍候'" @click="selected = undefined">返回</Btn>
          <Btn type="primary" :why="busy && '正在处理，请稍候'" @click="apply(row)"
            >确认{{ actions[selected.action] }}</Btn
          >
        </div>
      </div>
    </article>
    <p v-if="!items.length && !busy && !error" class="p-panel p-muted">
      {{ history ? '暂无已结束记录。' : '当前空间没有待处理的送审记录。' }}
    </p>
  </div>
</template>
