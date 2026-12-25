<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { ChevronRight, ShieldAlert, RefreshCw } from '@lucide/vue'
import { requestIncident } from '../../api'
import { attempt, toast, ui } from '../../../../../composables/useUi'
import { current, go } from '../../../../../router/navigation'
import { dateTime } from '../../../../../utils/time'
import { state, team } from '../../../../../composables/useSession'
import {
  incidentRules,
  incidentStages,
  incidentActions,
  incidentCopies,
  completedCopy,
  incidentRoutes,
  incidentFindings,
  incidentNotices,
  incidentScopes,
  type IncidentView,
  type IncidentSettings,
  type IncidentTarget,
} from '@mira/domain/incident'
import { dataFields } from '@mira/domain/egress'
import { type Action } from '@mira/domain/types'
import Empty from '../../../../../components/Empty/index.vue'
import { InboxTarget } from '../../../../workbench/inbox/ui'

const id = team.value.id,
  who = state.value.me.id
const focus = ref(current.value.split('/')[1] === 'incident' ? current.value.split('/')[2] || '' : '')
const view = ref<IncidentView>(),
  rules = ref<IncidentSettings>(),
  d = computed(() => view.value?.detail)
const reviewer = ref(''),
  finding = ref(''),
  proof = ref(''),
  target = ref(''),
  notice = ref('business'),
  missing = ref(false)
const lock = computed(() => (ui.pending ? '请等当前操作结束后再试' : ''))
const needRef = computed(
  () =>
    lock.value ||
    (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(proof.value.trim())
      ? '请先填写 2 至 64 位核对凭据编号，可用字母、数字、点、横线或下划线'
      : ''),
)
const open = computed(() => view.value?.items.filter((i) => i.stage !== 'closed').length || 0)
const nonce = ref(crypto.randomUUID())
const choices = computed(
  () =>
    d.value?.targets.filter(
      (s) => (!s.paused || s.held) && !d.value?.controls.some((c) => c.kind === s.kind && c.key === s.key),
    ) || [],
)
const keyOf = (v: IncidentTarget) => v.kind + '/' + v.key
const fields: Record<string, string> = {
  ...dataFields,
  order: '订单',
  amount: '金额',
  status: '状态',
  document: '文档',
  attachment: '附件',
  answer: '回答',
  identity: '身份',
  parameter: '参数',
  result: '结果',
  reference: '引用',
  summary: '摘要',
  cost: '费用',
  metadata: '记录信息',
}
const submitWhy = computed(
  () =>
    needRef.value ||
    (d.value?.pending || d.value?.totals.unknown
      ? '请先核实去向并跟进副本'
      : !finding.value
        ? '请选择处置结论'
        : !d.value?.drill && !reviewer.value
          ? '请选择另一位在岗发布人，缺少人选时请先分配角色'
          : ''),
)
let seq = 0,
  alive = true
onBeforeUnmount(() => {
  alive = false
  seq++
})
async function run(x: Action) {
  const token = ++seq
  const next = await attempt(() => requestIncident<IncidentView>({ team: id, ...x }, who))
  if (!alive || token !== seq || id !== team.value.id || state.value.me.id !== who) return
  if (!next) {
    if (x.op === 'detail' || x.op === 'list') {
      view.value = undefined
      missing.value = true
    } else await load()
    return
  }
  missing.value = false
  const changed = next.detail?.id !== focus.value
  view.value = next
  focus.value = next.detail?.id || ''
  if (changed || !rules.value || x.op === 'settings') rules.value = next.settings && { ...next.settings }
  if (changed || !['list', 'detail'].includes(x.op)) {
    proof.value = ''
    target.value = ''
    reviewer.value = ''
    finding.value = ''
    if (x.op === 'drill') nonce.value = crypto.randomUUID()
    if (x.op === 'review' && !next.detail) toast('复核决定已保存，事项已转回负责人')
    if (x.op === 'settings') toast('告警规则已更新')
  }
}
function load() {
  return run(focus.value ? { op: 'detail', id: focus.value } : { op: 'list' })
}
onMounted(load)
watch(
  () => state.value.stamp,
  () => {
    if (!ui.pending) void load()
  },
)
function act(op: string, extra: Record<string, unknown> = {}) {
  if (d.value && !lock.value)
    void run({ op, id: d.value.id, rev: d.value.rev, proof: proof.value.trim(), ...extra })
}
function control(s?: IncidentTarget) {
  const selected = s || choices.value.find((k) => keyOf(k) === target.value)
  if (!selected) return
  if (
    !d.value?.drill &&
    !window.confirm(
      '确认' +
        (s ? '解除此事件对' : '暂停') +
        '「' +
        selected.label +
        '」' +
        (s ? '的限制' : '') +
        '？已发送的操作不会自动重发。',
    )
  )
    return
  act(s ? 'restore' : 'pause', { kind: selected.kind, key: selected.key })
}
</script>
<template>
  <section class="events stack">
    <div class="row wrap">
      <div class="grow">
        <h3>{{ d ? '核对资料去向' : '异常处置' }}</h3>
        <p class="hint">
          {{
            d
              ? '按原始记录核对每次交付，外部副本需单独跟进。'
              : '检查批量导出、连续拒绝和数字员工外发。告警仅保留处理所需信息。'
          }}
        </p>
      </div>
      <Btn v-if="d" class="secondary sm" :why="lock" @click="run({ op: 'list' })">全部事件</Btn>
      <Btn v-else-if="view?.manage" class="secondary" :why="lock" @click="run({ op: 'drill', nonce })"
        ><ShieldAlert />开始模拟演练</Btn
      >
      <Btn class="ico" tip="刷新事件" :why="lock" @click="load"><RefreshCw /></Btn>
    </div>
    <InboxTarget v-if="missing" list="business/incident" label="查看可处理的事件" />
    <template v-else-if="view && !d">
      <details v-if="rules && view.manage">
        <summary>告警条件 · {{ view.settings?.minutes }} 分钟内累计</summary>
        <div class="row wrap form">
          <label class="field"
            >时间窗口（分钟）<input type="number" min="1" max="60" v-model.number="rules.minutes"
          /></label>
          <label class="field"
            >导出记录数<input type="number" min="1" max="1000000" v-model.number="rules.bulk"
          /></label>
          <label class="field"
            >连续拒绝次数<input type="number" min="1" max="1000" v-model.number="rules.denials"
          /></label>
          <label class="field"
            >工号外发次数<input type="number" min="1" max="10000" v-model.number="rules.outbound"
          /></label>
          <Btn class="primary" :why="lock" @click="run({ ...rules, op: 'settings', rev: rules.revision })"
            >保存条件</Btn
          >
        </div>
        <p class="hint">工号外发被拒绝或结果未知时立即提醒。新规则从保存后生效。</p>
      </details>
      <template v-if="view.items.length">
        <strong>{{ open }} 件待处理 · 共 {{ view.items.length }} 件</strong>
        <div class="entries">
          <button
            v-for="item in view.items"
            :key="item.id"
            class="row wrap line"
            @click="run({ op: 'detail', id: item.id })"
          >
            <span class="grow"
              ><b v-if="item.drill">演练 · </b>{{ item.rules.map((r) => incidentRules[r]).join('、')
              }}<small>{{ dateTime(item.updated) }} · {{ item.owner }}</small></span
            >
            <span>{{ incidentStages[item.stage] }}</span><ChevronRight />
          </button>
        </div>
      </template>
      <Empty v-else title="暂无需要处置的事件" detail="收到告警后，从首页待办可以回到这里。" />
    </template>
    <template v-else-if="d && view">
      <div class="row wrap">
        <strong>{{ d.rules.map((k) => incidentRules[k]).join('、') }}</strong><span class="pill">{{
          incidentStages[d.stage]
        }}</span
        ><span class="hint">{{ d.owner }} · {{ dateTime(d.from) }} 至 {{ dateTime(d.to) }}</span>
      </div>
      <p class="info" v-if="d.drill">模拟演练使用虚构数据，不会修改实际权限。演练中的复核人由你扮演。</p>
      <div class="outcomes">
        <div v-for="(label, key) in incidentRoutes" :key="key" :class="key">
          <span>{{ label }}</span><strong>{{ d.totals[key] }}</strong>
        </div>
      </div>
      <div v-if="d.stage === 'new' && view.manage">
        <Btn class="primary" :why="lock" @click="act('claim')">认领并核对</Btn>
      </div>
      <template v-if="view.manage && !['new', 'closed'].includes(d.stage)">
        <div class="row wrap form">
          <label class="field grow"
            >暂停范围<select v-model="target">
              <option value="">请选择需要暂停的对象</option>
              <option v-for="s in choices" :key="keyOf(s)" :value="keyOf(s)">
                {{ incidentScopes[s.kind] }} · {{ s.label }}{{ s.held ? '（已关联其他事件）' : '' }}
              </option>
            </select></label
          >
          <Btn
            class="secondary danger-text"
            :why="
              lock ||
              (!choices.length
                ? '当前没有可暂停的对象，请先核对已暂停范围或添加资源'
                : !target
                  ? '请先选择一个暂停对象'
                  : '')
            "
            @click="control()"
            >暂停所选对象</Btn
          >
        </div>
        <label class="field"
          >核对凭据编号<input
            v-model="proof"
            maxlength="64"
            placeholder="只填编号，例如 AC-239。每次登记后清空，请勿粘贴原文。"
        /></label>
      </template>
      <div v-for="s in d.controls" :key="keyOf(s)" class="row wrap">
        <span class="grow">已暂停 · {{ s.label }}</span>
        <Btn
          v-if="view.manage"
          class="secondary sm"
          :why="d.stage !== 'approved' ? '请先完成独立复核再恢复' : needRef"
          @click="control(s)"
          >授权恢复</Btn
        >
      </div>
      <div class="entries">
        <article class="line" v-for="f in d.destinations" :key="f.id">
          <div class="row wrap">
            <strong :class="f.route">{{ incidentRoutes[f.route] }}</strong>
            <div class="grow">
              {{ f.recipient }} · {{ f.fields.map((k) => fields[k] || '业务字段').join('、') || '仅状态'
              }}{{ f.count ? ' × ' + f.count : '' }}
              <small
                >{{ dateTime(f.at) }} · {{ f.id.slice(0, 8) }}{{ f.manual ? ' · 已人工核实' : '' }}</small
              >
            </div>
            <span v-if="f.copy" class="pill">{{ incidentCopies[f.copy] }}</span>
            <button v-if="f.path" class="text-btn" @click="go(f.path)">查看日志</button>
          </div>
          <div class="row wrap follow" v-if="view.manage && d.stage === 'handling'">
            <template v-if="f.route === 'unknown'">
              <Btn
                class="secondary sm"
                :why="needRef"
                @click="act('resolve', { fact: f.id, route: 'delivered' })"
                >确认已送达</Btn
              >
              <Btn
                class="secondary sm"
                :why="needRef"
                @click="act('resolve', { fact: f.id, route: 'blocked' })"
                >确认已阻止</Btn
              >
            </template>
            <template v-if="f.copy && !completedCopy(f.copy)">
              <Btn
                class="secondary sm"
                v-if="f.copy === 'pending'"
                :why="needRef"
                @click="act('copy', { fact: f.id, state: 'contacted' })"
                >已联系接收方</Btn
              >
              <Btn
                class="secondary sm"
                :why="needRef"
                @click="act('copy', { fact: f.id, state: 'confirmed' })"
                >对方已确认处置</Btn
              >
              <Btn class="secondary sm" :why="needRef" @click="act('copy', { fact: f.id, state: 'retained' })"
                >已核实合规留存</Btn
              >
            </template>
          </div>
        </article>
      </div>
      <div class="row wrap form" v-if="view.manage && d.stage === 'handling'">
        <label class="field grow"
          >处置结论<select v-model="finding">
            <option value="">请选择</option>
            <option v-for="(label, k) in incidentFindings" :value="k">{{ label }}</option>
          </select></label
        >
        <label class="field grow" v-if="!d.drill"
          >独立复核人<select v-model="reviewer">
            <option value="">请选择其他在岗发布人</option>
            <option v-for="r in view.reviewers" :value="r.id">{{ r.name }}</option>
          </select></label
        >
        <Btn class="primary" :why="submitWhy" @click="act('submit', { finding, reviewer })">提交复核</Btn>
      </div>
      <p class="hint" v-if="d.finding">{{ incidentFindings[d.finding] }} · 复核人 {{ d.reviewer }}</p>
      <div class="row wrap form" v-if="d.canReview">
        <label v-if="!view.manage" class="field grow"
          >复核凭据编号<input v-model="proof" maxlength="64" placeholder="只填编号，请勿粘贴原文"
        /></label>
        <Btn class="secondary" :why="needRef" @click="act('review', { approve: false })">退回补充</Btn>
        <Btn class="primary" :why="needRef" @click="act('review', { approve: true })">{{
          d.drill ? '模拟复核通过' : '复核通过'
        }}</Btn>
      </div>
      <div v-if="view.manage && ['approved', 'restored'].includes(d.stage)" class="row wrap form">
        <label class="field grow"
          >线下跟进<select v-model="notice">
            <option v-for="(label, key) in incidentNotices" :value="key">{{ label }}</option>
          </select></label
        >
        <Btn class="secondary" :why="needRef" @click="act('notify', { notice })">登记通知</Btn>
        <Btn
          class="primary"
          :why="lock || (d.paused ? '请先按范围授权恢复' : !d.notified ? '请登记已完成的后续通知' : '')"
          @click="act('close')"
          >结案</Btn
        >
      </div>
      <details>
        <summary>处置记录 · {{ d.history.length }} 条</summary>
        <div v-for="(h, index) in d.history" :key="index" class="log">
          <small>{{ dateTime(h.at) }} · {{ h.by }}</small
          >{{ incidentActions[h.action] }} {{ h.detail }} {{ h.proof }}
        </div>
      </details>
    </template>
  </section>
</template>
<style scoped>
.events {
  max-width: 1060px;
  overflow-wrap: anywhere;
}
.events .grow {
  min-width: 0;
  flex: 1 1 175px;
}
.entries,
details {
  border: 1px solid var(--line);
  border-radius: 14px;
}
.line {
  padding: 17px;
  width: 100%;
  text-align: left;
}
.line + .line,
.log + .log {
  border-top: 1px solid var(--line);
}
button.line:hover {
  background: var(--muted);
}
small {
  display: block;
  color: var(--soft);
  margin-top: 4px;
}
details {
  padding: 15px 18px;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
.log {
  padding: 9px 0;
}
.form {
  align-items: flex-end;
}
details .form,
.follow:not(:empty) {
  margin-top: 14px;
}
.form label {
  min-width: 0;
  flex: 1 1 128px;
}
.outcomes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.outcomes div {
  border-top: 3px solid currentColor;
  display: grid;
  gap: 6px;
  padding: 10px 0;
}
.outcomes strong {
  font-size: 25px;
  font-variant-numeric: tabular-nums;
}
.delivered {
  color: #216f64;
}
.unknown {
  color: #a34c00;
}
.blocked {
  color: var(--dark);
}
@media (max-width: 620px) {
  .line {
    padding: 14px;
  }
  .events label.grow {
    flex-basis: 100%;
  }
  .events .form {
    gap: 10px;
  }
  .outcomes {
    gap: 9px;
  }
  .form label {
    flex-basis: 110px;
  }
}
</style>
