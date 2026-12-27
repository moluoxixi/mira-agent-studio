<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import type {
  UpgradeBatch,
  UpgradeHistory,
  UpgradeKey,
  UpgradePage,
  UpgradeReason,
  UpgradeResult,
  UpgradeSuggestion,
} from '@mira/contracts/upgrades'
import { can, principal, requestId } from '../../../../../utils/request/platform.ts'
import { go } from '../../../../../router/navigation.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import {
  advanceUpgrade,
  beginUpgrade,
  ignoreUpgrade,
  listUpgrades,
  readUpgradeResult,
  upgradeHistory,
} from '../../upgrades.ts'

const rights = [
  'creation.upgradeDrafts',
  'agents.list',
  'agents.draft',
  'agents.start',
  'agents.save',
  'capabilities.describe',
]
const allowed = computed(() => !!principal.value?.space && rights.every(can))
const kinds = { tool: '工具', skill: '技能', soul: '角色', knowledge: '知识' }
const changes = {
  compatible: '可保留现有范围起稿',
  route: '调用地址或操作已变，请先核对调用路径',
  policy: '权限要求或操作风险已变，请先核对审批和禁令',
  fields: '参数或原有字段已变，请先核对可用值和输出',
  definition: '业务含义已变，请先核对数据要求',
}
const phases = {
  denied: '当前无权查看此项，请核对权限和来源状态。',
  conflict: '原稿或版本已变化，请刷新建议后重新选择。',
  review: '需要人工核对来源、权限和字段，未创建草稿。',
}
const { busy, error, run } = useOperation()
const wait = computed(() => busy.value && '正在核对，请等当前操作完成。')
const page = ref<UpgradePage>()
const history = ref<UpgradeHistory[]>([])
const picks = ref<UpgradeSuggestion[]>([])
const ignoring = ref<UpgradeSuggestion>()
const reason = ref<UpgradeReason>('defer')
const confirming = ref(false)
const pending = ref('')
const retry = ref(false)
let pendingKeys: UpgradeKey[] = []
const original = ref('')
const active = ref<UpgradeBatch>()
const results = ref<UpgradeResult[]>([])
const note = ref('')
let generation = 0
function clearSelection() {
  confirming.value = false
  ignoring.value = undefined
  picks.value = []
}
function reset() {
  generation++
  clearSelection()
  page.value = undefined
  active.value = undefined
  history.value = []
  results.value = []
  pending.value = ''
  pendingKeys = []
  retry.value = false
  original.value = ''
  note.value = ''
  error.value = ''
}
watch(principal, reset, { flush: 'sync' })
onScopeDispose(reset)

function load(token?: string) {
  const scope = generation
  return run(async () => {
    clearSelection()
    page.value = undefined
    active.value = undefined
    results.value = []
    history.value = []
    note.value = ''
    const recent = await upgradeHistory()
    if (scope !== generation) return
    history.value = recent
    const data = await listUpgrades(token)
    if (scope === generation) page.value = data
  })
}
function blocked(item: UpgradeSuggestion) {
  if (wait.value) return wait.value
  if (pending.value) return '上次操作结果未确认，请先按原操作号核对。'
  if (item.difference !== 'compatible') return changes[item.difference] + '，核对完成后从原版单独起稿。'
  if (
    picks.value.some(
      (p) => p !== item && p.key.agentId === item.key.agentId && p.key.version === item.key.version,
    )
  )
    return '这版助手已选其他更新，请先取消该选择。'
  return false
}
function toggle(item: UpgradeSuggestion) {
  if (blocked(item)) return
  confirming.value = false
  ignoring.value = undefined
  picks.value = picks.value.includes(item) ? picks.value.filter((p) => p !== item) : [...picks.value, item]
}
function chooseReason(item: UpgradeSuggestion) {
  confirming.value = false
  ignoring.value = item
  reason.value = 'defer'
}
function confirmPicks() {
  confirming.value = true
  ignoring.value = undefined
}
function ignore(item: UpgradeSuggestion) {
  const scope = generation
  return run(async () => {
    const key = item.key
    clearSelection()
    page.value = undefined
    await ignoreUpgrade(key, reason.value)
    if (scope !== generation) return
    note.value = '已忽略这次更新。'
    const data = await listUpgrades()
    if (scope === generation) page.value = data
  })
}
function completed(batch: UpgradeBatch) {
  return 'processed' in batch && batch.processed === batch.count
}
async function openBatch(batch: UpgradeBatch, scope: number) {
  clearSelection()
  page.value = undefined
  note.value = ''
  results.value = []
  active.value = batch
  const loadItem = completed(batch) ? readUpgradeResult : advanceUpgrade
  for (let slot = 0; slot < batch.count; slot++) {
    const row = await loadItem(batch.batchId, slot)
    if (scope !== generation) return
    results.value.push(row)
  }
  const recent = await upgradeHistory()
  if (scope === generation) history.value = recent
}
function resume(batch: UpgradeBatch) {
  const scope = generation
  return run(() => openBatch(batch, scope))
}
function submitOriginal() {
  const scope = generation
  return run(async () => {
    retry.value = false
    page.value = undefined
    const batch = await beginUpgrade(pendingKeys, pending.value)
    if (scope !== generation) return
    pending.value = ''
    pendingKeys = []
    await openBatch(batch, scope)
  })
}
function create() {
  if (!confirming.value || !picks.value.length || picks.value.some(blocked)) return
  pendingKeys = picks.value.map((item) => item.key)
  clearSelection()
  pending.value = requestId()
  return submitOriginal()
}
function recover() {
  const scope = generation
  return run(async () => {
    const number = pending.value
    active.value = undefined
    history.value = []
    results.value = []
    const rows = await upgradeHistory(number ? { requestId: number } : { batchId: original.value.trim() })
    if (scope !== generation) return
    clearSelection()
    history.value = rows
    note.value = rows.length
      ? '已找到原批次，请核对进度后继续。'
      : '没有可查看的记录，请核对编号、空间和权限。'
    retry.value = !!number && !rows.length
    if (rows.length) {
      pending.value = ''
      pendingKeys = []
    }
  })
}
</script>
<template>
  <section v-if="allowed" class="p-panel p-stack" aria-label="版本更新建议">
    <div class="p-between">
      <h2>版本更新建议</h2>
      <Btn class="secondary" :why="wait" @click="load()">核对版本更新</Btn>
    </div>
    <p class="p-muted">按所选原版分别创建新草稿。默认版本、试点和在途任务保持原样。新稿仍需试跑和审核。</p>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <p v-if="busy" role="status">正在核对本次操作…</p>
    <p v-if="note" role="status">{{ note }}</p>
    <div v-if="pending" class="p-row">
      <span>请核对原操作号 {{ pending }}</span>
      <Btn class="secondary" :why="wait" @click="recover">按原操作号核对</Btn>
      <Btn v-if="retry" class="secondary" :why="wait" @click="submitOriginal"
        >按原号重试所选 {{ pendingKeys.length }} 项</Btn
      >
    </div>
    <template v-if="page">
      <div v-if="page.partial" class="p-row">
        <span>网关还有更新待核对，完成后再选择原版。</span>
        <Btn class="secondary" :why="wait" @click="load()">继续核对更新</Btn>
      </div>
      <p v-else-if="!page.items.length" role="status">本页没有待处理的建议。</p>
      <article
        v-for="item in page.items"
        :key="[item.key.eventId, item.key.agentId, item.key.version, item.key.sourceId].join('/')"
        class="upgrade-item p-stack"
      >
        <div class="p-between">
          <h3>{{ item.title }} · 原版 v{{ item.key.version }}</h3>
          <span class="p-muted">{{ item.key.agentId }}</span>
        </div>
        <p>{{ kinds[item.kind] }} {{ item.resourceId }} · v{{ item.from }} → v{{ item.to }}</p>
        <p v-if="item.service">
          服务 {{ item.service.id }} · v{{ item.service.from }} → v{{ item.service.to }} ·
          {{ item.service.effect === 'read' ? '读取' : '写入' }} · 原字段 {{ item.service.fields.join('、') }}
        </p>
        <p>{{ changes[item.difference] }}</p>
        <div v-if="ignoring === item" class="p-row">
          <label
            >忽略原因
            <select v-model="reason">
              <option value="defer">稍后再评估</option>
              <option value="incompatible">与当前任务不兼容</option>
              <option value="not_needed">无需更新</option>
            </select>
          </label>
          <Btn class="secondary" :why="wait" @click="ignoring = undefined">取消</Btn>
          <Btn class="secondary" :why="wait" @click="ignore(item)">确认忽略本次更新</Btn>
        </div>
        <div v-else class="p-row">
          <Btn
            class="secondary"
            :aria-pressed="picks.includes(item)"
            :why="blocked(item)"
            @click="toggle(item)"
          >
            {{ picks.includes(item) ? '已选，取消选择' : '选中此原版' }}
          </Btn>
          <Btn class="secondary" :why="wait" @click="chooseReason(item)">忽略</Btn>
        </div>
      </article>
      <div v-if="picks.length" class="p-row">
        <template v-if="confirming">
          <span>将分别创建 {{ picks.length }} 份新草稿，保留原有字段和禁令。</span>
          <Btn class="secondary" :why="wait" @click="confirming = false">返回选择</Btn>
          <Btn class="primary" :why="wait" @click="create">确认起稿</Btn>
        </template>
        <Btn v-else class="primary" :why="wait" @click="confirmPicks">核对所选 {{ picks.length }} 项</Btn>
      </div>
      <Btn
        v-if="page.next"
        class="secondary"
        :why="wait || (picks.length > 0 && '本页仍有选择，请先起稿或取消选择。')"
        @click="load(page.next)"
        >下一页建议</Btn
      >
    </template>
    <div v-if="active" class="p-stack">
      <h3>已核对 {{ results.length }} / {{ active.count }} · 批次 {{ active.batchId }}</h3>
      <div v-for="row in results" :key="row.slot" class="p-row">
        <span>第 {{ row.slot + 1 }} 项</span>
        <template v-if="row.phase === 'created'">
          <span>{{ row.agentId }} · 原版 v{{ row.version }} · 稿号 {{ row.draftId }}</span>
          <Btn class="secondary" :why="wait" @click="go('agents/edit/' + row.agentId + '/' + row.draftId)"
            >打开新稿</Btn
          >
        </template>
        <span v-else>{{ phases[row.phase] }}</span>
      </div>
      <Btn v-if="results.length < active.count" class="secondary" :why="wait" @click="resume(active)">{{
        completed(active) ? '重新核对结果' : '按原批次继续'
      }}</Btn>
    </div>
    <details v-if="page || history.length || active || error">
      <summary>按批次查看或继续</summary>
      <div class="p-stack">
        <div class="p-row">
          <label>原批次号 <input v-model="original" maxlength="96" /></label>
          <Btn
            class="secondary"
            :why="wait || (!!pending && '请先核对上次操作号。') || (!original.trim() && '请先输入原批次号。')"
            @click="recover"
            >查找原批次</Btn
          >
        </div>
        <div v-for="batch in history" :key="batch.batchId" class="p-between">
          <span
            >{{ new Date(batch.createdMs).toLocaleString('zh-CN') }} · {{ batch.batchId }} · 已处理
            {{ batch.processed }} / {{ batch.count }}</span
          >
          <Btn class="secondary" :why="wait" @click="resume(batch)">{{
            completed(batch) ? '核对结果' : '按原号继续'
          }}</Btn>
        </div>
      </div>
    </details>
  </section>
</template>
<style scoped>
.upgrade-item {
  padding-block: 0.8rem;
  border-block-start: 1px solid var(--p-border, currentColor);
}
section {
  overflow-wrap: anywhere;
}
</style>
