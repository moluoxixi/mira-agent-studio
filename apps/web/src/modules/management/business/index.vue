<script setup lang="ts">
import { computed, ref, onMounted, watch } from 'vue'
import { ArrowRight, RefreshCw, ShieldAlert, FileCheck2, Search, Plus, ChevronRight } from '@lucide/vue'
import { admin } from '../../../permissions/access'
import { requestBusiness, requestEgress } from './api'
import { attempt, toast, ui } from '../../../composables/useUi'
import { current, go } from '../../../router/navigation'
import { dateTime } from '../../../utils/time'
import { refresh } from '../../../composables/useWorkspace'
import { state, team } from '../../../composables/useSession'
import {
  operationStates,
  outstanding,
  type BusinessView,
  type Stop,
  type ReceiptView,
  type BusinessRule,
} from '@mira/domain/business'
import { purposes, dataFields, type EgressView } from '@mira/domain/egress'
import type { Action } from '@mira/domain/types'
import Modal from '../../../components/Modal/index.vue'
import Empty from '../../../components/Empty/index.vue'
import { IncidentPanel, ExportPolicyPanel, ImpactPanel, RetentionPanel } from '../governance/ui'
import { InboxTarget } from '../../workbench/inbox/ui'
import { useInboxTarget } from '../../workbench/inbox/public'
import BusinessGrant from './components/BusinessGrant/index.vue'
import BusinessDestination from './components/BusinessDestination/index.vue'
const view = ref<BusinessView>(),
  dest = ref<EgressView>(),
  q = ref(''),
  openOnly = ref(false)
const labels = {
  receipts: '业务回执',
  rules: '操作授权',
  outbound: '外发范围',
  downloads: '下载与复制',
  incident: '异常处置',
  retention: '数据保留',
  impact: '授权复核',
  pause: '紧急停用',
}
type Tab = keyof typeof labels
const tab = ref<Tab>('receipts')
const path = current.value.split('/')[1]
if (admin.value && Object.hasOwn(labels, path)) tab.value = path as Tab
if (path === 'incident' && state.value.role === 'publisher') tab.value = 'incident'
const { target, missing, deny } = useInboxTarget(
  path === 'receipts' ? current.value.split('/')[2] : undefined,
)
let linked = false
function dismissReceipt() {
  selected.value = ''
  target.value = ''
}
watch(missing, (v) => {
  if (v) selected.value = ''
})
const lock = computed(() => (ui.pending ? '正在读取或保存，请稍候' : ''))
const settings = computed(() => view.value?.settings)
const receipts = computed(() => view.value?.receipts || [])
const pending = computed(() => receipts.value.filter((r) => outstanding(r.state)))
const tools = computed(() =>
  team.value.services.flatMap((s) =>
    s.capabilities
      .filter((c) => c.kind === 'tool')
      .map((c) => ({ service: s, cap: c, id: s.id + '/' + c.id, name: s.name + ' · ' + c.name })),
  ),
)
const member = (id?: string) => team.value.members.find((m) => m.id === id)?.name || '原办理人'
const name = (r: Pick<ReceiptView, 'service' | 'tool'>) =>
  tools.value.find((o) => o.service.id === r.service && o.cap.id === r.tool)?.name || '已变更的工具'
const filtered = computed(() =>
  (openOnly.value ? pending.value : receipts.value).filter((r) =>
    [r.id, r.receipt, r.job, r.approval, name(r)]
      .join(' ')
      .toLowerCase()
      .includes(q.value.toLowerCase().trim()),
  ),
)
const selected = ref(''),
  record = computed(() => receipts.value.find((r) => r.id === selected.value))
const conclusion = ref(''),
  receipt = ref(''),
  proof = ref('')
const editing = ref<BusinessRule>(),
  grantOpen = ref(false),
  outTarget = ref(''),
  outOpen = ref(false)
const names: Record<Stop['kind'], string> = {
  agent: '指定助手',
  staff: '指定工号',
  tool: '指定工具',
  connection: '指定连接',
  share: '指定技能',
  team: '整个团队',
}
const stopping = ref<Stop['kind']>('agent'),
  stopKey = ref(''),
  reason = ref(''),
  restoring = ref<Stop>()
function targets(kind: Stop['kind']) {
  if (kind === 'team') return [{ id: team.value.id, name: team.value.name }]
  if (kind === 'staff')
    return team.value.members
      .filter((m) => m.digital && m.staffVisible)
      .map((m) => ({ id: m.id, name: m.name + ' · ' + m.staffCode }))
  if (kind === 'tool') return tools.value
  if (kind === 'share') return team.value.skills
  if (kind === 'connection') return dest.value?.targets.filter((d) => !d.local) || []
  return team.value.agents.map((a) => ({ id: a.id, name: a.draft.name }))
}
const targetName = (s: Stop) => targets(s.kind).find((t) => t.id === s.key)?.name || s.key
watch(stopping, () => {
  stopKey.value = stopping.value === 'team' ? team.value.id : ''
})
function show(r: ReceiptView) {
  selected.value = r.id
  receipt.value = r.receipt || ''
  proof.value = ''
  conclusion.value = ''
}
function edit(r?: BusinessRule) {
  editing.value = r
  grantOpen.value = true
}
function editTarget(id = '') {
  outTarget.value = id
  outOpen.value = true
}
const id = team.value.id
async function load() {
  const data = await attempt(() => requestBusiness<BusinessView>({ team: id, op: 'list' }))
  if (team.value.id !== id) return
  view.value = data
  if (target.value && data) {
    const row = data.receipts.find((r) => r.id === target.value)
    if (!row) deny()
    else if (!linked) {
      linked = true
      show(row)
    }
  }
  if (admin.value) dest.value = await attempt(() => requestEgress<EgressView>({ team: id, op: 'list' }))
  else dest.value = undefined
}
onMounted(load)
watch(
  () => state.value.stamp,
  () => {
    if (!ui.pending) void load()
  },
)
async function submit(x: Action, out = false) {
  const body = { team: id, rev: out ? dest.value?.settings.revision : settings.value?.revision, ...x }
  if (out) {
    const result = await attempt(() => requestEgress<EgressView>(body))
    if (!result || team.value.id !== id) return
    dest.value = result
  } else {
    const result = await attempt(() => requestBusiness<BusinessView>(body))
    if (!result || team.value.id !== id) return
    view.value = result
  }
  grantOpen.value = outOpen.value = false
  if (x.op !== 'lookup') dismissReceipt()
  restoring.value = undefined
  reason.value = ''
  await refresh(id)
  toast(
    x.op === 'lookup'
      ? '查单完成，请核对当前状态'
      : x.op === 'check'
        ? '核对结论已登记'
        : x.op === 'stop'
          ? '已停用，未结操作请逐项核对'
          : '已保存变更',
  )
}
function suspend(s?: Stop) {
  const kind = s?.kind || stopping.value,
    key = s?.key || stopKey.value
  const target = targets(kind).find((t) => t.id === key)?.name || key
  const action = s ? '恢复' : '停用'
  if (confirm('确认' + action + '「' + target + '」？已有操作不会自动重发。'))
    void submit({ op: s ? 'resume' : 'stop', kind, key, reason: reason.value })
}
function disable(r: BusinessRule) {
  if (confirm('关闭「' + name(r) + '」的授权？待办任务将重新核对。'))
    void submit({ op: 'disable', tool: r.tool, service: r.service, reason: '管理员收回操作权限' })
}
function revoke(target: string) {
  if (confirm('关闭该接收方的外发权限？')) void submit({ op: 'disable', target }, true)
}
const manualWhy = computed(
  () =>
    lock.value ||
    (!conclusion.value || !receipt.value.trim() || !proof.value.trim()
      ? '请先填写单号、证据编号并选择核对结论'
      : ''),
)
function recordCheck() {
  if (confirm('只登记已经核实的结论。结案后不能再次修改，确认登记？'))
    void submit({
      op: 'check',
      id: selected.value,
      state: conclusion.value,
      receipt: receipt.value,
      evidence: proof.value,
    })
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>{{ admin ? '业务权限与回执' : '业务回执' }}</h1>
      <p>按操作编号核对结果。对方尚未确认时，请勿重复办理。</p>
    </div>
    <div class="row wrap">
      <Btn class="secondary" :why="lock" @click="load"><RefreshCw />刷新</Btn>
      <button v-if="admin" class="secondary stop-button" @click="tab = 'pause'">
        <ShieldAlert />紧急停用
      </button>
    </div>
  </header>
  <section class="business-page stack">
    <nav v-if="admin" class="switches" aria-label="业务权限">
      <button v-for="(label, key) in labels" :class="{ chosen: tab === key }" @click="tab = key">
        {{ label }} <span v-if="key === 'receipts' && pending.length">{{ pending.length }}</span>
      </button>
    </nav>
    <p v-if="!view" class="info">{{ ui.pending ? '正在读取业务回执…' : '读取失败，请刷新后再试' }}</p>
    <IncidentPanel v-else-if="tab === 'incident' && (admin || state.role === 'publisher')" :key="team.id" />
    <ExportPolicyPanel v-else-if="admin && tab === 'downloads'" :key="team.id" />
    <ImpactPanel v-else-if="admin && tab === 'impact'" :key="team.id" />
    <RetentionPanel v-else-if="admin && tab === 'retention'" :key="team.id" />
    <template v-else-if="tab === 'receipts'">
      <InboxTarget v-if="missing" list="business" label="全部回执" />
      <div class="row wrap filters">
        <label class="row search"
          ><Search /><input
            v-model="q"
            placeholder="搜索操作、回执、审批编号或工具"
            aria-label="搜索业务回执"
        /></label>
        <label class="row"
          ><input type="checkbox" v-model="openOnly" />只看待核对的 {{ pending.length }} 项</label
        >
      </div>
      <div v-if="filtered.length" class="ledger">
        <button v-for="r in filtered" :key="r.id" class="ledger-row" @click="show(r)">
          <span class="ticket" :class="{ waiting: outstanding(r.state) }"><FileCheck2 /></span>
          <span
            ><b>{{ name(r) }}</b
            ><small>{{ member(r.owner) }} · {{ dateTime(r.at) }}</small></span
          >
          <span class="ident"><small>操作编号</small>{{ r.id }}</span>
          <span class="signal" :class="{ waiting: outstanding(r.state), good: r.state === 'done' }">{{
            operationStates[r.state]
          }}</span><ChevronRight />
        </button>
      </div>
      <Empty
        v-else
        :title="receipts.length ? '没有匹配的回执' : '还没有业务回执'"
        detail="通过对话工作台办理业务后，可在这里查单。删除对话也能保留必要的核对记录。"
      >
        <button class="secondary" @click="go('chat')">前往对话工作台<ArrowRight /></button>
      </Empty>
    </template>
    <template v-else-if="settings && tab === 'rules'">
      <div class="row wrap">
        <div class="grow">
          <h3>谁能办、谁来批</h3>
          <p class="hint">外部业务系统还会按实际身份核对权限。付款和批量删除等高影响操作默认关闭。</p>
        </div>
        <Btn
          class="primary"
          :why="
            !tools.some((t) => t.service.enabled && t.service.allowed.includes(t.cap.id))
              ? '请先在「MCP 工具」中启用并授权对应工具'
              : lock
          "
          @click="edit()"
          ><Plus />添加授权</Btn
        >
      </div>
      <div class="ledger" v-if="settings.rules.length">
        <article v-for="r in settings.rules" :key="r.tool + r.service" class="entry">
          <div class="grow">
            <b>{{ name(r) }}</b> ·
            {{ r.kind === 'critical' ? '高影响' : r.kind === 'write' ? '变更业务' : '只读' }}
            <small
              >{{ r.people.map(member).join('、') }} 办理　由
              {{ r.approvers.map(member).join('、') }} 审批</small
            >
            <small
              >到期 {{ dateTime(r.until) }}
              {{ r.amountLimit ? ' · 单笔不超过 ' + r.amountLimit + ' 元' : '' }}
              {{ r.dayLimit ? ' · 每日 ' + r.dayLimit + ' 次' : '' }}</small
            >
          </div>
          <span>{{ !r.enabled ? '已停用' : r.until <= Date.now() ? '已到期' : '已授权' }}</span>
          <button class="text-btn" @click="edit(r)">查看与修改</button>
          <Btn v-if="r.enabled" class="text-btn" :why="lock" @click="disable(r)">收回</Btn>
        </article>
      </div>
      <Empty
        v-else
        title="还没有单独的操作授权"
        detail="新接入的写操作需先授权。仅有发布权限的成员不能审批采购。"
      >
        <button class="secondary" @click="go('mcp')">查看 MCP 工具<ArrowRight /></button>
      </Empty>
    </template>
    <template v-else-if="settings && tab === 'outbound'">
      <div class="row wrap">
        <div class="grow">
          <h3>允许接收资料的目标</h3>
          <p class="hint">连接通过测试后仍需明确授权。未开放的外部模型、检索与协作不会收到问题。</p>
        </div>
        <Btn
          class="primary"
          :why="lock || (!dest?.targets.length ? '请先登记接收方或发布团队助手' : '')"
          @click="editTarget()"
          ><Plus />添加接收方</Btn
        >
      </div>
      <div class="ledger" v-if="dest?.settings.rules.length">
        <article v-for="r in dest.settings.rules" :key="r.target" class="entry">
          <div class="grow">
            <b>{{ dest.targets.find((t) => t.id === r.target)?.name || '原接收方已移除' }}</b> ·
            {{ purposes[r.kind] }}
            <small>{{
              r.fields.map((k) => dataFields[k]).join('、') || r.params.join('、') || '仅读公开资料'
            }}</small>
            <small
              >{{ r.all ? '所有助手' : r.agents.length + ' 个指定助手' }} · 到期
              {{ dateTime(r.until) }}</small
            >
          </div>
          <span v-if="!r.enabled">已停用</span>
          <span v-else-if="r.until <= Date.now()">已到期</span>
          <span v-else-if="!dest.targets.some((d) => d.id === r.target && d.enabled)">接收方不可用</span>
          <span v-else-if="dest.targets.some((d) => d.id === r.target && d.needsReview)">需重新确认</span>
          <span v-else>已登记</span>
          <button class="text-btn" @click="editTarget(r.target)">修改</button>
          <Btn v-if="r.enabled" class="text-btn" :why="lock" @click="revoke(r.target)">停用</Btn>
        </article>
      </div>
      <Empty
        v-else
        title="尚未授权外发"
        detail="只转交订单号时，协作者只会收到编号和任务说明。企业身份工具的参数和结果在操作授权里限制。"
      />
    </template>
    <template v-else-if="settings && tab === 'pause'">
      <div class="ledger" v-if="settings.stops.length">
        <article v-for="s in settings.stops" :key="s.kind + s.key" class="entry">
          <div class="grow">
            <b>{{ names[s.kind] }} · {{ targetName(s) }}</b
            ><small>{{ dateTime(s.at) }} 由 {{ member(s.by) }} 停用 · {{ s.reason }}</small>
          </div>
          <button class="secondary" @click="restoring = s">申请恢复</button>
        </article>
      </div>
      <div class="box stack">
        <div>
          <h3>只暂停受影响的范围</h3>
          <p class="hint">停止后续操作。已发出的请求请在业务回执中核对，恢复后不会自动重发。</p>
        </div>
        <div class="row wrap">
          <label class="field grow"
            >停用范围<select v-model="stopping">
              <option v-for="(n, k) in names" :value="k">{{ n }}</option>
            </select></label
          >
          <label class="field grow"
            >具体对象<select v-model="stopKey">
              <option value="">请选择</option>
              <option v-for="t in targets(stopping)" :value="t.id">{{ t.name }}</option>
            </select></label
          >
        </div>
        <label class="field"
          >停用原因<input v-model="reason" placeholder="简要说明原因，请勿填写敏感信息" maxlength="180"
        /></label>
        <div>
          <Btn
            class="secondary stop-button"
            :why="lock || (!stopKey || !reason.trim() ? '请选择停用对象并填写原因' : '')"
            @click="suspend()"
            >确认停用</Btn
          >
        </div>
      </div>
    </template>
  </section>
  <Modal v-if="record" title="核对业务回执" :exit="dismissReceipt" :width="620">
    <div class="stack detail">
      <div>
        <h3>{{ name(record) }}</h3>
        <p>{{ operationStates[record.state] }} · {{ dateTime(record.updated) }}</p>
      </div>
      <div class="trail">
        <div><small>提交</small>{{ member(record.owner) }}</div>
        <div><small>审批</small>{{ record.approver ? member(record.approver) : '无需单独审批' }}</div>
        <div :class="{ waiting: outstanding(record.state) }">
          <small>业务结果</small>{{ operationStates[record.state] }}
        </div>
      </div>
      <dl>
        <dt>操作编号</dt>
        <dd>{{ record.id }}</dd>
        <dt>原任务</dt>
        <dd>{{ record.job }}</dd>
        <template v-if="record.approval"
          ><dt>审批依据</dt>
          <dd>{{ record.approval }}</dd></template
        >
        <template v-if="record.receipt"
          ><dt>业务单号</dt>
          <dd>{{ record.receipt }}</dd></template
        >
        <template v-if="record.evidence"
          ><dt>证据编号</dt>
          <dd>{{ record.evidence }}</dd></template
        >
        <template v-if="record.checkedBy"
          ><dt>核对人</dt>
          <dd>{{ member(record.checkedBy) }}</dd></template
        >
        <template v-if="record.previous"
          ><dt>原操作</dt>
          <dd>{{ record.previous }}</dd></template
        >
        <template v-if="record.next"
          ><dt>关联补救</dt>
          <dd>{{ record.next }}</dd></template
        >
      </dl>
      <p v-if="outstanding(record.state)" class="info warn">
        请先查单或联系负责人。对方可能已经办理，请勿重复发送。
      </p>
      <template v-if="record.canCheck">
        <label class="field">业务单号<input v-model="receipt" maxlength="96" /></label>
        <label class="field"
          >证据编号<input v-model="proof" maxlength="96" placeholder="仅填写凭证编号，请勿粘贴原文"
        /></label>
        <label class="field"
          >实际结果<select v-model="conclusion">
            <option value="">请选择</option>
            <option value="done">已办成</option>
            <option value="denied">业务拒绝</option>
          </select></label
        >
      </template>
    </div>
    <template #footer>
      <Btn
        class="secondary"
        :why="lock"
        v-if="record.canLookup"
        @click="submit({ op: 'lookup', id: selected })"
        >按原编号查单</Btn
      >
      <Btn class="primary" v-if="record.canCheck" :why="manualWhy" @click="recordCheck">登记核对结论</Btn>
      <button
        class="secondary"
        v-if="record.state === 'done' && !record.next && record.owner === state.me.id"
        @click="go('chat/' + record.agent + '/' + team.id + '//' + record.id)"
      >
        另行申请补救
      </button>
      <button class="secondary" @click="dismissReceipt">关闭</button>
    </template>
  </Modal>
  <Modal v-if="restoring" title="确认恢复" :exit="() => (restoring = undefined)">
    <div class="stack">
      <p>{{ names[restoring.kind] }} · {{ targetName(restoring) }}</p>
      <label class="field"
        >恢复依据<input v-model="reason" maxlength="180" placeholder="例如事件处理单号"
      /></label>
    </div>
    <template #footer
      ><Btn
        class="primary"
        :why="lock || (!reason.trim() ? '请先填写恢复依据' : '')"
        @click="suspend(restoring)"
        >确认恢复</Btn
      ></template
    >
  </Modal>
  <BusinessGrant
    v-if="grantOpen"
    :previous="editing"
    :tools="tools"
    @close="grantOpen = false"
    @save="submit"
  />
  <BusinessDestination
    v-if="outOpen && dest"
    :view="dest"
    :selected="outTarget"
    @close="outOpen = false"
    @save="submit($event, true)"
  />
</template>
<style scoped>
.business-page {
  margin-top: 24px;
  min-width: 0;
  padding-bottom: 40px;
}
.switches {
  display: flex;
  gap: 22px;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.switches button {
  margin: 0 0 -1px;
  padding: 8px 0 13px;
  color: var(--text);
  border-bottom: 2px solid transparent;
}
.switches .chosen {
  color: var(--dark);
  font-weight: 600;
  border-color: var(--purple);
}
.ledger,
.box {
  border: 1px solid var(--line);
  border-radius: 15px;
  overflow: hidden;
}
.box {
  max-width: 720px;
  padding: 22px;
}
.entry,
.ledger-row {
  width: 100%;
  text-align: left;
  padding: 18px;
  gap: 18px;
  align-items: center;
  overflow-wrap: anywhere;
}
.entry {
  display: flex;
  flex-wrap: wrap;
}
.entry .grow {
  flex: 1 1 220px;
}
.ledger-row {
  display: grid;
  grid-template-columns: 34px minmax(160px, 1fr) minmax(210px, 1fr) auto 18px;
}
.ledger-row:hover {
  background: var(--muted);
}
.ledger-row + .ledger-row,
.entry + .entry {
  border-top: 1px solid var(--line);
}
.ledger small,
.trail small {
  display: block;
  color: var(--soft);
  margin-top: 3px;
  font-family: inherit;
}
.ticket {
  display: grid;
  place-content: center;
  height: 36px;
  background: var(--muted);
  border-radius: 10px;
  color: var(--dark);
}
.ident,
dd {
  font-family: ui-monospace, Menlo, monospace;
  font-size: 13px;
}
.good {
  color: #187661;
}
.waiting,
.stop-button {
  color: #a34c00;
}
.search {
  position: relative;
  min-width: 0;
  flex: 1 1 300px;
  max-width: 440px;
}
.search svg {
  position: absolute;
  left: 12px;
  color: var(--soft);
}
.search input {
  padding-left: 36px;
}
.filters {
  justify-content: space-between;
}
.trail {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  position: relative;
  gap: 8px;
}
.trail > div {
  border-top: 2px solid var(--purple);
  padding-top: 12px;
  min-width: 0;
  overflow-wrap: anywhere;
  position: relative;
}
.trail > div::before {
  content: '';
  position: absolute;
  top: -6px;
  left: 0;
  width: 10px;
  height: 10px;
  background: var(--purple);
  border-radius: 50%;
}
.trail > .waiting {
  border-color: currentColor;
  border-top-style: dashed;
}
.trail > .waiting::before {
  background: currentColor;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 10px 16px;
  margin: 0;
}
dt {
  color: var(--text);
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
@media (max-width: 720px) {
  .switches {
    gap: 4px 14px;
  }
  .ledger-row {
    grid-template-columns: 1fr auto;
    gap: 4px;
    padding: 14px;
  }
  .ledger-row svg,
  .ticket {
    display: none;
  }
  .ledger-row .signal {
    grid-area: 1/2;
    max-width: 100px;
  }
  .ident {
    grid-column: 1/-1;
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  .box {
    padding: 16px;
  }
  .box .row > label {
    flex: 1 1 100%;
    min-width: 0;
  }
}
</style>
