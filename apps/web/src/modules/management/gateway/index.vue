<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Cable, Plus, Activity, ArrowRight } from '@lucide/vue'
import { requestGateway } from './api'
import { attempt, toast } from '../../../composables/useUi'
import { current } from '../../../router/navigation'
import { dateTime, now } from '../../../utils/time'
import { refresh } from '../../../composables/useWorkspace'
import { state, team } from '../../../composables/useSession'
import { InboxTarget } from '../../workbench/inbox/ui'
import { useInboxTarget } from '../../workbench/inbox/public'
import GatewayForm from './components/GatewayForm/index.vue'
import type { Action } from '@mira/domain/types'
import {
  audiences,
  enterprises,
  gatewayCaps,
  gatewayKinds,
  gatewayPeople,
  gatewayPurposes,
  gatewayServices,
  gatewayVersions,
  receivers,
  type GatewayApp,
  type GatewayCap,
  type GatewayGrant,
  type GatewayLimit,
  type GatewayPanel,
  type GatewayUsage,
  type GatewayView,
} from '@mira/domain/gateway'

const [, route, itemId] = current.value.split('/')
const { target, missing, deny, viewer } = useInboxTarget(
  ['grants', 'orders', 'versions'].includes(route) ? itemId : '',
)
const view = ref<GatewayView>(),
  panel = ref<GatewayPanel>()
const tab = ref('grants'),
  busy = ref(false),
  query = ref(''),
  filter = ref('all'),
  call = ref('')
const selected = ref<string[]>([]),
  matched = ref('')
const s = computed(() => view.value?.space)
const me = computed(() => state.value.me.id)
const pending = computed(() => view.value?.previews.filter((p) => p.status === '待审批').length || 0)
const openOrders = computed(() => view.value?.receipts.filter((r) => r.status === 'pending') || [])
const receipts = computed(
  () => view.value?.receipts.filter((r) => !target.value || r.id === target.value) || [],
)
const migrations = computed(
  () => s.value?.grants.filter((g) => g.state === 'active' && (!target.value || g.id === target.value)) || [],
)
const tabs = computed(() => [
  { key: 'grants', label: '应用授权', count: pending.value },
  { key: 'limits', label: '限额与停用' },
  { key: 'versions', label: '版本迁移' },
  ...(!view.value?.trusted ? [{ key: 'orders', label: '调价回执', count: openOrders.value.length }] : []),
  ...(view.value?.review ? [{ key: 'events', label: '核验记录' }] : []),
])
const busyWhy = computed(() => (busy.value ? '正在处理，请等待本次操作结束' : ''))
const applyWhy = computed(
  () =>
    busyWhy.value ||
    (!s.value?.owner
      ? '请先由管理员配置服务空间'
      : view.value?.manage && !s.value.reviewers.length
        ? '请先在服务空间指定独立复核人，或由其他成员申请'
        : ''),
)
const name = (id?: string) => view.value?.members.find((m) => m.id === id)?.name || '未在任'
const app = (id: string) => s.value?.apps.find((a) => a.id === id)
const appName = (id: string) => app(id)?.name || '应用 ' + id.slice(-5)
const caps = (keys: GatewayCap[]) => keys.map((k) => gatewayCaps[k].name).join('、') || '无'
const subject = (g: GatewayGrant) => g.binding?.label || gatewayPeople[g.principal].name
const purpose = (g: GatewayGrant) => gatewayPurposes[g.binding?.purpose || gatewayPeople[g.principal].purpose]
const receiver = (g: GatewayGrant) =>
  g.binding
    ? { self: '本人或服务', progress: '仅进度', conclusion: '仅结论' }[g.receiver]
    : receivers[g.receiver]
const source = (a: GatewayApp) =>
  view.value?.trusted ? (a.transport === 'gateway' ? '企业网关' : '企业身份服务') : gatewayKinds[a.transport]
const meter = (l: GatewayLimit) =>
  l.minute + ' 次 / 分钟 · 并发 ' + l.concurrent + ' · ' + l.daily + ' 次 / 24 小时'
const used = (usage?: GatewayUsage) =>
  usage
    ? '已用 ' + usage.recent + ' 次 / 分钟 · 在途 ' + usage.active + ' · ' + usage.total + ' 次 / 24 小时'
    : ''
const waiting = (id: string) => openOrders.value.filter((r) => r.app === id).length
const statusLabels = { pending: '待审批', approved: '已执行', rejected: '已拒绝', expired: '已过期' }
const entries = computed(() => {
  const all = view.value
  if (!all) return []
  const needle = query.value.trim().toLowerCase()
  return all.space.grants
    .flatMap((g) => {
      const a = app(g.app),
        p = all.previews.find((p) => p.id === g.id)
      if (!a || !p || (target.value && g.id !== target.value)) return []
      if (
        (filter.value === 'pending' && p.status !== '待审批') ||
        (filter.value === 'active' && p.status !== '生效中') ||
        (filter.value === 'flag' && !p.flags.length)
      )
        return []
      const who = gatewayPeople[g.principal]
      const index = [
        a.name,
        a.id,
        a.client,
        a.origin,
        enterprises[a.origin],
        all.space.enterprise,
        enterprises[all.space.enterprise],
        gatewayServices[g.service],
        name(a.owner),
        subject(g),
        purpose(g),
        g.binding?.id,
        who.actor,
        'employee' in who ? who.employee : '',
        ...g.requested.flatMap((k) => [k, gatewayCaps[k].name, gatewayCaps[k].kind]),
        g.id,
        source(a),
      ]
      if (all.matched && matched.value === query.value) return all.matched.includes(g.id) ? [{ g, a, p }] : []
      return !needle || index.join(' ').toLowerCase().includes(needle) ? [{ g, a, p }] : []
    })
    .reverse()
})
const keepWhy = computed(
  () =>
    busyWhy.value ||
    (!selected.value.length
      ? '请先勾选要复核的授权'
      : selected.value.some((id) => s.value?.grants.find((g) => g.id === id)?.applicant === me.value)
        ? '请取消选择本人申请，交由独立复核人处理'
        : selected.value.some((id) => view.value?.previews.find((p) => p.id === id)?.status !== '生效中')
          ? '请仅选择仍在生效的授权'
          : ''),
)
let sequence = 0
function locate(data: GatewayView) {
  tab.value = route
  if (route === 'orders') {
    // A business approver can have a single authorized receipt without
    // access to the corresponding application or the grant inventory.
    if (data.trusted || !receipts.value.some((r) => r.status === 'pending' && r.code)) deny()
    return
  }
  const item = entries.value[0]
  if (!item) return deny()
  const { g, a, p } = item
  if (
    route === 'grants' &&
    data.review &&
    p.status === '待审批' &&
    g.applicant !== me.value &&
    a.owner !== me.value
  ) {
    panel.value = { mode: 'review', grant: g, app: a }
    return
  }
  if (
    a.owner !== me.value ||
    a.disabled ||
    g.state !== 'active' ||
    !['生效中', '已到期', '版本已下线'].includes(p.status)
  )
    return deny()
  if (route === 'versions' && (g.version === data.space.current || g.expires <= data.checkedAt)) deny()
}
function chooseTab(name: string) {
  target.value = ''
  selected.value = []
  tab.value = name
}
function closePanel() {
  panel.value = undefined
  target.value = ''
}
async function run(action: Action = { op: 'list' }, message = '') {
  if (missing.value) return
  const id = team.value.id,
    key = viewer.value,
    seq = ++sequence
  busy.value = true
  const data = await attempt(() => requestGateway<GatewayView>({ ...action, team: id }))
  if (seq !== sequence || viewer.value !== key || missing.value) return
  busy.value = false
  if (!data) {
    if (action.op === 'list') {
      view.value = undefined
      deny()
    } else if (target.value) await run()
    return
  }
  view.value = data
  matched.value = action.subject || ''
  panel.value = undefined
  selected.value = []
  if (target.value) {
    if (action.op === 'list') locate(data)
    else {
      target.value = ''
      void attempt(() => refresh(id))
    }
  }
  if (!tabs.value.some((t) => t.key === tab.value)) tab.value = 'grants'
  if (action.op !== 'list') call.value = ''
  if (action.op === 'apply') {
    query.value = ''
    filter.value = 'pending'
    tab.value = 'grants'
  }
  if (action.op === 'review') filter.value = 'all'
  if (message) toast(message)
}
function refreshAll() {
  call.value = ''
  void run()
}
function clearFilter() {
  filter.value = 'all'
  query.value = ''
}
function save(x: Action) {
  const msg: Record<string, string> = {
    trial: '本机业务联测已完成',
    configure: '服务空间已保存',
    apply: '申请已提交，等待独立审批',
    review: x.approve ? '授权已更新' : '申请已驳回',
    limit: '限额已保存',
    publish: '新版已发布，已通知受影响的应用',
  }
  void run(x, msg[x.op])
}
function confirmRun(x: Action, question: string, message: string) {
  if (window.confirm(question)) void run(x, message)
}
function batch(action: 'keep' | 'revoke') {
  confirmRun(
    { op: 'batch', ids: selected.value, action },
    (action === 'keep' ? '确认保留' : '立即收回') +
      '已选择的 ' +
      selected.value.length +
      ' 项授权？' +
      (action === 'keep' ? '有效期保持不变。' : '在途结果也将停止交付。'),
    '已完成批量复核',
  )
}
function changeApp(a: GatewayApp) {
  confirmRun(
    { op: 'application', app: a.id, disabled: !a.disabled },
    a.disabled
      ? '恢复「' + a.name + '」申请资格？已收回的权限仍需重新申请。'
      : '停用「' + a.name + '」并收回所有版本的授权？将影响 ' + waiting(a.id) + ' 项未结操作。',
    '已更新应用状态',
  )
}
function showCall(id: string) {
  tab.value = 'events'
  call.value = id
  void run({ op: 'list', call: id })
}
watch(
  [() => team.value.id, me, () => state.value.role],
  () => {
    view.value = undefined
    panel.value = undefined
    selected.value = []
    tab.value = 'grants'
    query.value = call.value = ''
    filter.value = 'all'
    void run()
  },
  { immediate: true },
)
watch(missing, () => {
  view.value = panel.value = undefined
  selected.value = []
  busy.value = false
})
watch(
  () => state.value.stamp,
  () => {
    if (!missing.value && !busy.value && (!panel.value || target.value))
      void run({ op: 'list', call: call.value })
  },
)
watch(now, (time) => {
  const v = view.value
  if (!v || busy.value || (panel.value && !target.value) || document.hidden) return
  const crossed = (end: number) => end > v.checkedAt && end <= time
  if (
    v.space.grants.some((g) => crossed(g.expires) || crossed(g.verifiedUntil || 0)) ||
    v.space.versions.some((ver) => crossed(ver.retire)) ||
    v.receipts.some((r) => r.status === 'pending' && crossed(r.expires))
  )
    void run({ op: 'list', call: call.value })
})
watch([query, filter], () => (selected.value = []))
</script>
<template>
  <header class="page-head web-header gateway-header">
    <div>
      <h1>MCP 网关联测</h1>
      <p>用于库存与财务的独立联测。团队自建服务请在「MCP 服务」的外部应用中申请开放。</p>
      <p>供其他应用调用 Mira 已发布的能力。在这里核对调用方、执行身份和返回范围。</p>
    </div>
    <div v-if="!missing" class="row wrap">
      <Btn class="secondary" :why="busyWhy" @click="refreshAll">刷新</Btn>
      <Btn v-if="view?.manage" class="secondary" :why="busyWhy" @click="panel = { mode: 'configure' }"
        >配置服务空间</Btn
      >
      <Btn v-if="view" class="primary" :why="applyWhy" @click="panel = { mode: 'apply' }"
        ><Plus />申请接入</Btn
      >
    </div>
  </header>
  <InboxTarget v-if="missing" list="gateway" label="查看应用授权" />
  <div v-else-if="view && s" class="stack gateway">
    <section class="web-card route" aria-label="服务开放状态">
      <div class="row wrap">
        <Cable class="purple" :size="21" />
        <h3>
          {{
            s.owner
              ? (view.trusted ? s.enterprise : enterprises[s.enterprise]) + ' · ' + s.department
              : '尚未配置服务空间'
          }}
        </h3>
        <span class="pill" :class="{ good: s.enabled && view.available }">{{
          s.enabled && view.available ? '入口已启用' : '入口已关闭'
        }}</span>
        <span class="muted push">{{ view.trusted ? '受信服务验收' : '本机联测' }} · v{{ s.current }}</span>
      </div>
      <p v-if="!view.available">当前环境禁止接入。请在隔离验收环境配置服务。</p>
      <p v-else-if="!s.owner">
        {{
          view.manage
            ? '先配置所属企业、业务部门和负责人，再由另一位成员发起申请或独立复核。'
            : '请联系团队管理员配置服务空间，再发起接入申请。'
        }}
      </p>
      <p v-else>
        负责人 {{ name(s.owner) }} ·
        {{
          view.trusted
            ? '仅接受服务端登记的企业应用，交付前重新核权。'
            : '只接受本机独立客户端，使用虚构身份和订单。请勿输入凭据或私人委托。'
        }}
      </p>
    </section>
    <div class="tabs slim">
      <button
        v-for="item in tabs"
        :key="item.key"
        :class="{ active: tab === item.key }"
        @click="chooseTab(item.key)"
      >
        {{ item.label }}<span v-if="item.count">{{ item.count }}</span>
      </button>
    </div>
    <button v-if="target" class="text-btn" @click="chooseTab(tab)">
      {{ tab === 'orders' ? '查看全部调价回执' : tab === 'versions' ? '查看全部迁移' : '查看全部授权' }}
    </button>
    <template v-if="tab === 'grants'">
      <div v-if="!target" class="row wrap">
        <input
          v-model="query"
          class="grow search"
          type="search"
          aria-label="搜索应用授权"
          placeholder="搜索应用、工号、服务、资料或 Skill"
        />
        <Btn
          v-if="view.trusted && view.review"
          class="secondary sm"
          :why="busyWhy || (!query.trim() && '请输入完整的企业工号再核对')"
          @click="run({ op: 'list', subject: query })"
          >核对工号</Btn
        >
        <select class="auto" v-model="filter" aria-label="筛选授权状态">
          <option value="all">全部授权</option>
          <option value="pending">待审批</option>
          <option value="active">生效中</option>
          <option value="flag">待复核</option>
        </select>
        <template v-if="view.review && s.grants.length">
          <Btn class="secondary sm" :why="keepWhy" @click="batch('keep')">复核保留</Btn>
          <Btn
            class="secondary sm danger-text"
            :why="busyWhy || (!selected.length && '请先勾选要收回的授权')"
            @click="batch('revoke')"
            >批量收回{{ selected.length ? ' · ' + selected.length : '' }}</Btn
          >
        </template>
      </div>
      <p v-if="view.trial" class="info">
        联测已返回 {{ view.trial.fields.join('、') }} · 调用编号 {{ view.trial.call }}
        <button v-if="view.trial.receipt" class="text-btn" @click="tab = 'orders'">
          查看回执 {{ view.trial.receipt }}
        </button>
      </p>
      <p v-if="view.probe" class="info">
        已用批准的身份核验目录 · 工具 {{ view.probe.tools.join('、') || '无' }} · 资源
        {{ view.probe.resources.join('、') || '无' }} · 调用编号 {{ view.probe.call }}
      </p>
      <section v-if="!entries.length" class="web-card empty">
        <div class="empty-mark"><Cable /></div>
        <h3>{{ s.grants.length ? '没有符合条件的授权' : '暂无接入申请' }}</h3>
        <p>
          {{
            s.grants.length
              ? '请更换搜索词或筛选条件。'
              : applyWhy || '申请时选择应用的服务、执行身份和期限。审批通过后可核对实际开放的目录。'
          }}
        </p>
        <button v-if="s.grants.length" class="text-btn" @click="clearFilter">清除筛选</button>
      </section>
      <article v-for="{ g, a, p } in entries" :key="g.id" class="web-card stack">
        <div class="row wrap">
          <input
            v-if="view.review && ['active', 'pending'].includes(g.state)"
            type="checkbox"
            v-model="selected"
            :value="g.id"
            :aria-label="'选择' + a.name + '的' + subject(g) + '授权'"
          />
          <h3>{{ a.name }}</h3>
          <span class="pill" :class="{ good: p.status === '生效中' }">{{
            p.ceiling ? '本地批准' : p.status
          }}</span>
          <span class="pill" v-for="flag in p.flags" :key="flag">{{ flag }}</span>
          <span class="subtle push"
            >{{ audiences[a.audience] }} · {{ view.trusted ? a.origin : enterprises[a.origin] }} · 负责人
            {{ name(a.owner) }}</span
          >
        </div>
        <div class="path">
          <div>
            <small>执行身份 · {{ purpose(g) }}</small
            ><strong
              >{{ subject(g)
              }}<template v-if="!g.binding">
                · {{ gatewayPeople[g.principal].actor
                }}{{ g.principal === 'personal' ? ' / P01' : '' }}</template
              ></strong
            >
          </div>
          <ArrowRight />
          <div>
            <small>{{ source(a) }}</small><strong>{{ gatewayServices[g.service] }} v{{ g.version }}</strong>
          </div>
          <ArrowRight />
          <div>
            <small>{{ p.ceiling ? '最近核验 · ' : '' }}交付给 {{ receiver(g) }}</small
            ><strong>{{ p.range }}</strong>
          </div>
        </div>
        <div class="stack small">
          <p v-if="g.state === 'pending'"><b>申请范围</b>　{{ caps(g.requested) }}</p>
          <template v-else-if="p.ceiling">
            <p><b>获批目录上限</b>　{{ caps(p.ceiling.listed) }}</p>
            <p><b>获批操作上限</b>　{{ caps(p.ceiling.approved) }}</p>
            <p><b>获批字段上限</b>　{{ p.ceiling.range }}</p>
            <p v-if="g.verifiedUntil && g.verifiedUntil > view.checkedAt">
              <b>最近核验结果</b>　目录 {{ caps(p.listed) }} · 操作 {{ caps(p.approved) }} · 凭据有效至
              {{ dateTime(g.verifiedUntil) }}
            </p>
            <p class="subtle">每次调用都要重新核验企业授权，实际范围以当次核验结果为准。</p>
          </template>
          <template v-else>
            <p><b>可见目录</b>　{{ caps(p.listed) }}</p>
            <p><b>允许使用</b>　{{ caps(p.approved) }}</p>
          </template>
          <p class="subtle">
            至 {{ dateTime(g.expires) }} · {{ g.reviewer ? '复核人 ' + name(g.reviewer) : '尚未复核' }} ·
            {{ g.verified ? '最近核验 ' + dateTime(g.verified) : '尚未核验' }}
          </p>
          <details>
            <summary>接入地址与授权依据</summary>
            <p>
              <code>{{ p.endpoint }}</code>
            </p>
            <p>申请编号 {{ g.id }} · {{ dateTime(g.at) }} · 修订 {{ g.revision }} · 入口修订 {{ s.epoch }}</p>
            <p>申请 {{ caps(g.requested) }} · 曾批准 {{ caps(g.approved) }}</p>
            <p v-if="g.binding">
              企业绑定 {{ g.binding.id }} · {{ g.binding.client }}。每次请求还需通过企业实时核验。
            </p>
            <p v-else>独立联测客户端从服务端获取短期授权。此页面不会签发或显示凭据。</p>
          </details>
        </div>
        <div class="row wrap">
          <Btn
            v-if="view.review && p.status === '待审批'"
            class="primary sm"
            :why="busyWhy || (g.applicant === me && '不能自批，请交给另一位有权复核人')"
            @click="panel = { mode: 'review', grant: g, app: a }"
            >审批范围</Btn
          >
          <Btn
            v-if="!view.trusted && p.status === '生效中'"
            class="secondary sm"
            :why="busyWhy"
            @click="run({ op: 'probe', id: g.id })"
            ><Activity />核验目录</Btn
          >
          <Btn
            v-if="!view.trusted && a.owner === me && p.approved.some((k) => gatewayCaps[k].kind === '工具')"
            class="secondary sm"
            :why="busyWhy"
            @click="panel = { mode: 'trial', grant: g, app: a }"
            >业务联测</Btn
          >
          <Btn
            v-if="!a.disabled && a.owner === me && ['active', 'revoked'].includes(g.state)"
            class="secondary sm"
            :why="applyWhy"
            @click="panel = { mode: 'apply', grant: g, app: a }"
            >扩权或续期</Btn
          >
          <Btn
            v-if="!a.disabled && a.owner === me"
            class="secondary sm"
            :why="applyWhy"
            @click="panel = { mode: 'apply', app: a }"
            >增加身份或服务</Btn
          >
          <Btn
            v-if="view.review && ['active', 'pending'].includes(g.state)"
            class="text-btn danger-text"
            :why="busyWhy"
            @click="
              confirmRun(
                { op: 'batch', action: 'revoke', ids: [g.id] },
                '立即收回此授权？在途结果也会停止交付。',
                '已收回授权',
              )
            "
            >收回授权</Btn
          >
        </div>
      </article>
    </template>
    <template v-else-if="tab === 'limits'">
      <p class="muted">每次业务调用同时受企业、服务和应用限额约束。目录核验与模型用量单独统计。</p>
      <section class="web-list">
        <div class="entry">
          <div class="grow">
            <h3>企业总额度</h3>
            <p class="subtle">{{ meter(view.enterpriseLimit) }}</p>
            <p v-if="view.usage.enterprise" class="hint">{{ used(view.usage.enterprise) }}</p>
          </div>
          <Btn
            v-if="view.manage"
            class="secondary sm"
            :why="busyWhy || (!view.operator && '请由同时负责部署和团队管理的成员调整企业额度')"
            @click="panel = { mode: 'limit', scope: 'enterprise' }"
            >调整企业限额</Btn
          >
        </div>
        <div class="entry" v-for="(title, id) in gatewayServices" :key="id">
          <div class="grow">
            <h3>{{ title }}</h3>
            <p class="subtle">{{ meter(s.limits[id]) }}</p>
            <p v-if="view.usage.services[id]" class="hint">{{ used(view.usage.services[id]) }}</p>
          </div>
          <Btn
            v-if="view.manage"
            class="secondary sm"
            :why="busyWhy"
            @click="panel = { mode: 'limit', scope: 'service', service: id }"
            >调整服务限额</Btn
          >
        </div>
      </section>
      <h3>接入应用</h3>
      <div class="web-list" v-if="s.apps.length">
        <div class="entry" v-for="a in s.apps" :key="a.id">
          <div class="grow">
            <h3>{{ a.name }} · {{ a.disabled ? '已停用' : audiences[a.audience] }}</h3>
            <p class="subtle">{{ meter(a.limit) }}</p>
            <p class="hint">{{ used(view.usage.apps[a.id]) }}</p>
          </div>
          <div class="row wrap" v-if="view.manage">
            <Btn class="secondary sm" :why="busyWhy" @click="panel = { mode: 'limit', scope: 'app', app: a }"
              >调整限额</Btn
            >
            <Btn
              class="text-btn"
              :class="{ 'danger-text': !a.disabled }"
              :why="busyWhy"
              @click="changeApp(a)"
              >{{ a.disabled ? '恢复申请资格' : '停用应用' }}</Btn
            >
          </div>
        </div>
      </div>
      <p class="muted" v-else>登记应用后可单独设置限额和暂停接入。</p>
      <template v-if="view.manage && !view.trusted">
        <h3>联测身份</h3>
        <p class="muted">停用会收回该身份参与的所有授权，包括其个人委托。恢复后须重新申请。</p>
        <div class="web-list">
          <template v-for="(person, key) in gatewayPeople" :key="key">
            <div class="entry" v-if="key !== 'verified'">
              <div class="grow">{{ person.name }} · {{ person.actor }}</div>
              <Btn
                class="text-btn"
                :why="busyWhy"
                @click="
                  confirmRun(
                    { op: 'identity', principal: key, paused: !s.paused.includes(key) },
                    '确认调整此身份的申请资格？停用会立即收回关联权限。',
                    '已调整身份状态',
                  )
                "
                >{{ s.paused.includes(key) ? '恢复申请资格' : '停用身份' }}</Btn
              >
            </div>
          </template>
        </div>
      </template>
    </template>
    <template v-else-if="tab === 'versions'">
      <div class="row wrap">
        <h3 class="grow">当前默认版本 v{{ s.current }}</h3>
        <Btn
          v-if="view.manage"
          class="primary sm"
          :why="
            busyWhy ||
            (s.versions.length >= gatewayVersions.length && '已发布全部版本，请在服务端加入新版本后再发布')
          "
          @click="panel = { mode: 'publish' }"
          >发布新版</Btn
        >
      </div>
      <section
        class="web-card stack small"
        v-for="v in [...s.versions].reverse().filter((v) => !target || v.version === migrations[0]?.version)"
        :key="v.version"
      >
        <div class="row wrap">
          <h3>
            v{{ v.version }} ·
            {{
              v.retire
                ? v.retire <= view.checkedAt
                  ? '已下线'
                  : '兼容至 ' + dateTime(v.retire)
                : '当前受支持'
            }}
          </h3>
          <Btn
            v-if="view.manage && v.version !== s.current"
            class="text-btn push"
            :why="
              busyWhy ||
              (Boolean(v.retire && v.retire <= view.checkedAt) && '此版本已下线，请选择仍受支持的版本')
            "
            @click="
              confirmRun(
                { op: 'rollback', version: v.version },
                '仅切换新申请的默认版本，已撤销的授权不会恢复。继续吗？',
                '默认版本已切换',
              )
            "
            >设为默认</Btn
          >
        </div>
        <p>
          {{ gatewayVersions[v.version - 1]?.note
          }}{{ view.trusted ? ' 受信验收仅支持批准的只读查询。' : '' }}
        </p>
        <p v-if="v.affected.length" class="hint">
          已发出站内迁移通知 · {{ v.affected.map(appName).join('、') }}
        </p>
      </section>
      <h3>应用迁移</h3>
      <p class="muted">
        先将客户端指向目标版本地址，再确认迁移并重新获取授权。定义改变的能力暂停使用，需重新申请。
      </p>
      <div v-for="g in migrations" :key="g.id" class="web-card stack small">
        <div class="row wrap">
          <strong class="grow">{{ appName(g.app) }} · {{ subject(g) }} · v{{ g.version }}</strong>
          <Btn
            v-if="g.version !== s.current && (view.manage || app(g.app)?.owner === me)"
            class="secondary sm"
            :why="busyWhy || (g.expires <= view.checkedAt && '授权已过期，请先重新申请')"
            @click="
              confirmRun(
                { op: 'migrate', id: g.id },
                '确认迁移到默认版本？旧票、未结审批及已变更的能力会失效。',
                '已迁移，请重新核验权限',
              )
            "
            >迁移至 v{{ s.current }}</Btn
          >
        </div>
        <p>
          负责人 {{ name(app(g.app)?.owner) }} · {{ waiting(g.app) }} 项未结操作 · 需重新审批
          {{ caps(view.previews.find((p) => p.id === g.id)?.migration || []) }}
        </p>
      </div>
    </template>
    <template v-else-if="tab === 'orders'">
      <p class="info">
        仅本机联测。单价不超过 10000 分，每个团队 24 小时最多 10 笔、合计 50000
        分。只有独立业务审批人可查看待审价格。
      </p>
      <p v-if="!view.receipts.length" class="muted">还没有可核对的调价回执。</p>
      <section class="web-card stack small" v-for="r in receipts" :key="r.id">
        <div class="row wrap">
          <h3>{{ appName(r.app) }} · {{ gatewayPeople[r.principal].name }}</h3>
          <span class="pill">{{ statusLabels[r.status] }}</span><span class="subtle push">{{
            dateTime(r.at)
          }}</span>
        </div>
        <p>回执编号 {{ r.id }} · v{{ r.version }} · 调用 {{ r.call }}</p>
        <template v-if="r.code && r.status === 'pending'">
          <div class="row wrap">
            <strong>{{ r.code }} · {{ r.from }} 分</strong><ArrowRight :size="16" /><strong
              >{{ r.to }} 分</strong
            ><small>至 {{ dateTime(r.expires) }}</small>
          </div>
          <div class="row wrap">
            <Btn
              v-for="approve in [false, true]"
              :key="String(approve)"
              class="secondary sm"
              :why="busyWhy || (app(r.app)?.owner === me && '不能自批，请由独立业务审批人处理')"
              @click="
                confirmRun(
                  { op: 'decide', id: r.id, approve },
                  approve ? '批准后立即更新模拟订单价格，确认执行？' : '确认拒绝此项调价？',
                  '已处理调价回执',
                )
              "
              >{{ approve ? '批准调价' : '拒绝调价' }}</Btn
            >
          </div>
        </template>
      </section>
    </template>
    <template v-else-if="tab === 'events' && view.review">
      <form class="row wrap" @submit.prevent="showCall(call.trim())">
        <input
          class="grow search"
          v-model="call"
          aria-label="调用编号"
          placeholder="输入调用编号，核对同一次请求"
        />
        <Btn class="secondary" :why="busyWhy" @click="showCall(call.trim())">查询</Btn>
        <button class="text-btn" type="button" @click="showCall('')">最近 100 条</button>
      </form>
      <p class="muted" v-if="!view.events.length">暂无匹配的脱敏记录。</p>
      <div class="web-list" v-else>
        <div class="entry" v-for="e in view.events" :key="e.id">
          <div class="grow">
            <div class="row wrap">
              <h3>{{ e.action }}</h3>
              <span class="pill" :class="{ good: e.decision === '允许' }">{{ e.decision }}</span>
              <small class="push">{{ dateTime(e.at) }}</small>
            </div>
            <p class="subtle">
              {{ e.app ? appName(e.app) + ' · ' : ''
              }}{{ e.capability ? gatewayCaps[e.capability].name + ' · ' : ''
              }}{{ view.members.find((m) => m.id === e.by)?.name || e.by }} {{ e.reason }}
            </p>
            <p v-if="e.before || e.after" class="hint">{{ e.before ? e.before + ' → ' : '' }}{{ e.after }}</p>
            <button class="text-btn" v-if="e.call" @click="showCall(e.call)">{{ e.call }}</button>
          </div>
        </div>
      </div>
    </template>
    <GatewayForm
      v-if="panel"
      :key="[panel.mode, panel.grant?.id, panel.grant?.revision, s.epoch].join('/')"
      :view="view"
      :panel="panel"
      :busy="busy"
      @close="closePanel"
      @save="save"
    />
  </div>
  <p v-else class="muted">
    {{ busy ? '正在读取服务空间…' : '暂时无法读取服务空间，请核对接入配置后刷新。' }}
  </p>
</template>
<style scoped>
.gateway-header {
  margin-bottom: 24px;
}
.gateway {
  overflow-wrap: anywhere;
}
.route {
  display: grid;
  gap: 10px;
}
.search {
  flex-basis: 230px;
}
.path {
  display: grid;
  grid-template-columns: 1fr auto 1fr auto 1.2fr;
  align-items: center;
  gap: 18px;
  background: var(--muted);
  border-radius: 10px;
  padding: 14px 16px;
}
.path div {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.path small {
  font-size: 12px;
}
.path strong {
  font-size: 13px;
}
.path svg {
  width: 16px;
  height: 16px;
  color: var(--soft);
}
.gateway summary {
  cursor: pointer;
  font-size: 13px;
  color: var(--purple);
}
.gateway details p {
  margin-top: 7px;
}
.gateway .empty {
  padding: 48px 18px;
}
@media (max-width: 700px) {
  .path {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }
  .path svg {
    transform: rotate(90deg);
    width: 14px;
    height: 14px;
  }
  .path div {
    gap: 2px;
  }
  .gateway .push {
    margin-left: 0;
  }
  .gateway-header .row {
    gap: 7px;
  }
  .gateway-header :deep(button) {
    padding-inline: 11px;
  }
}
</style>
