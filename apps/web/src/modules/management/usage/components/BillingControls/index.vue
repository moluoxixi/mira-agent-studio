<script setup lang="ts">
import { computed } from 'vue'
import { admin } from '../../../../../permissions/access'
import { dateTime } from '../../../../../utils/time'
import { go } from '../../../../../router/navigation'
import { member, modelName, team, state } from '../../../../../composables/useSession'
import { logPath } from '@mira/domain/logs'
import {
  type Panel,
  type Dialog,
  type Target,
  type Balance,
  type Volume,
  type Alert,
  type PlatformRow,
  periods,
  dimensions,
  scopes,
  services,
  signals,
  sourceNames,
  grantStates,
  pricing,
  priceOf,
  yuan,
  showNumber,
  roundMoney,
  ratio,
} from '@mira/domain/billing'
import Empty from '../../../../../components/Empty/index.vue'
const props = defineProps<{
  tab: string
  panel: Panel
  open: Dialog
  focus: string
  platform: PlatformRow[]
  root: string
}>()
const emit = defineEmits<{ section: [tab: string]; task: [id: string] }>()
const label = (b: Target) =>
  b.scope === 'platform' || b.scope === 'team'
    ? team.value.name
    : b.scope === 'model'
      ? modelName(b.target)
      : b.scope === 'agent'
        ? team.value.agents.find((a) => a.id === b.target)?.draft.name || b.target
        : member(b.target)
const keys = (b: Balance) => (Object.keys(dimensions) as (keyof Volume)[]).filter((k) => b[k] > 0)
const amount = (k: keyof Volume, n: number) => (k === 'cost' ? yuan(n) : showNumber(n))
const progress = (b: Balance, k: keyof Volume) => (100 * (b.used[k] + b.held[k])) / (b[k] + b.extra[k])
const active = computed(() => props.panel.alerts.filter((a) => !a.recovered && !a.ack).length)
const matching = (id: string) => props.focus === id
const editable = (b: Balance) => admin.value && b.scope !== 'platform' && b.id !== 'daily'
const requestable = (b: Balance) => (b.cost || b.calls) && (b.scope !== 'platform' || admin.value)
const handleAlert = (op: string, a: Alert) =>
  props.open(op, { id: a.id, revision: a.revision || 0, currentOwner: a.owner })
</script>
<template>
  <template v-if="tab === 'budget'">
    <div class="row wrap">
      <h3 class="grow">预算与限制</h3>
      <button v-if="admin" class="primary" @click="open('limit.save')">添加配额</button>
      <button class="secondary" @click="emit('section', 'grants')">临时提额</button>
    </div>
    <p class="role-note">
      按服务器自然日和自然月重置，每个根任务跨重试和续办累计。模型请求先预留完整上下文，返回后按调用时单价结算。未返回用量时保留预留，等待对账。
    </p>
    <div v-if="admin && panel.limits.some((b) => b.period === 'task')" class="row wrap">
      <span>核对单次任务余额</span
      ><input
        class="auto"
        :value="root"
        placeholder="输入根任务编号后回车"
        aria-label="根任务编号"
        @change="emit('task', ($event.target as HTMLInputElement).value.trim())"
      /><button class="text-btn" v-if="root" @click="emit('task', '')">清除编号</button>
    </div>
    <div class="web-grid">
      <section class="web-card stack" v-for="b in panel.limits" :key="b.id">
        <div class="row wrap">
          <span class="pill accent">{{ periods[b.period] }}</span>
          <h3>{{ scopes[b.scope] }} · {{ label(b) }}</h3>
        </div>
        <p v-if="b.id === 'daily'" class="hint">团队每日总额度</p>
        <p v-if="b.scope === 'platform'" class="hint">由部署管理员分配，与团队限制同时生效。</p>
        <template v-for="k in keys(b)">
          <div class="stack small">
            <div class="row wrap">
              <span>{{ dimensions[k] }}</span><strong
                class="push"
                :class="{ 'danger-text': progress(b, k) >= 100 }"
                >{{ amount(k, b[k] + b.extra[k]) }}</strong
              >
            </div>
            <template v-if="b.period !== 'task' || b.root">
              <div class="bill-meter">
                <i
                  :class="{ warn: progress(b, k) >= 80 }"
                  :style="{ width: Math.min(100, progress(b, k)) + '%' }"
                />
              </div>
              <small
                >已用 {{ amount(k, b.used[k]) }} · 预留 {{ amount(k, b.held[k]) }} · 可用
                {{ amount(k, Math.max(0, roundMoney(b[k] + b.extra[k] - b.held[k] - b.used[k]))) }}
                <template v-if="b.extra[k]"> · 含临时 {{ amount(k, b.extra[k]) }}</template></small
              >
            </template>
          </div>
        </template>
        <span v-if="b.rpm">近 60 秒 {{ b.minute }} / {{ b.rpm }} 次</span>
        <span v-if="b.concurrent">并发 {{ b.running }} / {{ b.concurrent }} 条运行链</span>
        <p class="hint">
          {{
            b.reset ? '重置于 ' + dateTime(b.reset) : b.root ? '任务 ' + b.root : '输入根任务编号可核对余额'
          }}
        </p>
        <div class="row wrap bottom">
          <button v-if="admin && b.id === 'daily'" class="text-btn" @click="go('team')">调整额度</button>
          <template v-if="editable(b)"
            ><button class="text-btn" @click="open('limit.save', { ...b })">编辑配额</button
            ><button
              class="text-btn danger-text"
              @click="open('limit.remove', { id: b.id, description: label(b) })"
            >
              移除
            </button></template
          >
          <button
            class="text-btn push"
            v-if="requestable(b)"
            @click="open('grant.request', { limit: b.id, root: b.root, metric: b.cost ? 'cost' : 'calls' })"
          >
            申请临时额度
          </button>
        </div>
      </section>
    </div>
    <p class="hint" v-if="!panel.limits.length">本人暂无单独配额。团队统一预算仍然生效。</p>
    <section v-if="panel.requestable.length" class="web-card stack">
      <h3>申请团队额度</h3>
      <div class="row wrap" v-for="b in panel.requestable" :key="b.id">
        <span>{{ periods[b.period] }} · {{ b.id === 'daily' ? '团队总额度' : '全团队配额' }}</span>
        <button
          class="text-btn push"
          @click="open('grant.request', { limit: b.id, metric: b.cost ? 'cost' : 'calls' })"
        >
          申请临时额度
        </button>
      </div>
    </section>
    <section class="web-card stack">
      <div class="row wrap">
        <h3 class="grow">模型价格 · 元 / 百万 Token</h3>
        <button class="text-btn" v-if="state.me.operator" @click="go('connections/' + team.id)">
          补录价格 ↗
        </button>
      </div>
      <div v-for="m in state.providers" :key="m.id" class="row wrap">
        <strong>{{ m.name }}</strong><span class="pill">{{ pricing[priceOf(m)] }}</span
        ><span class="push" v-if="priceOf(m) === 'priced'"
          >输入 {{ yuan(m.inputPrice) }} · 输出 {{ yuan(m.outputPrice) }}</span
        >
      </div>
      <p class="hint">未定价的模型受金额硬上限限制。补录价格对后续调用生效，历史记录可通过账单核对调整。</p>
    </section>
    <section v-if="admin" class="web-card stack">
      <div class="row wrap">
        <h3 class="grow">外部服务和工作区计费</h3>
        <button class="secondary" @click="open('rate.save')">设置单价</button>
      </div>
      <div v-for="r in panel.rates" class="row wrap">
        <strong>{{ services[r.kind] }} · {{ r.service === '*' ? '默认' : r.service }}</strong
        ><span>{{ sourceNames[r.source] }} · {{ yuan(r.price) }} / {{ r.unit }}</span
        ><button class="text-btn push" @click="open('rate.save', { ...r })">调整</button>
      </div>
      <p v-if="!panel.rates.length" class="hint">
        可分别配置 MCP、外部知识库、远端 A2A 和执行环境的单位与费用来源。
      </p>
    </section>
  </template>
  <template v-if="tab === 'alerts'">
    <section class="web-card stack">
      <div class="row wrap">
        <h3 class="grow">告警中心 · 待确认 {{ active }}</h3>
        <button v-if="admin" class="primary" @click="open('rule.save')">添加规则</button>
      </div>
      <p class="hint">
        责任人和团队管理员可以认领、转交或标记解决。确认表示已查阅。限制在指标恢复、额度补足或规则调整后解除，不自动重放任务。
      </p>
      <article
        class="bill-entry stack small"
        v-for="a in panel.alerts"
        :key="a.id"
        :class="{ focused: matching(a.id) }"
      >
        <div class="row wrap">
          <strong>{{ a.title }}</strong><span class="pill">{{
            a.recovered
              ? '已恢复'
              : a.resolved
                ? '已解决，等待指标恢复'
                : a.ack
                  ? '已确认'
                  : a.claimed
                    ? '已认领'
                    : '待确认'
          }}</span
          ><span v-if="!a.recovered" :class="{ 'danger-text': a.restricted }">{{
            a.restricted ? '限制新增调用' : '仅提醒'
          }}</span>
        </div>
        <p>
          {{ scopes[a.scope] }} {{ a.target ? label(a) : ''
          }}<template v-if="a.event"> · 观测值 {{ a.value }}</template> · 责任人 {{ member(a.owner) }} ·
          {{ dateTime(a.at) }} <template v-if="a.until"> · 重置 {{ dateTime(a.until) }}</template>
        </p>
        <small v-if="a.event && a.from && a.to"
          >观测时段 {{ dateTime(a.from) }} 至 {{ dateTime(a.to) }} · 事件 {{ a.event }}</small
        >
        <small v-if="a.transferred"
          >{{ a.transferredBy ? member(a.transferredBy) : '上一位处理人' }} 于
          {{ dateTime(a.transferred) }} 转交</small
        >
        <small v-if="a.claimed">{{ member(a.owner) }} 于 {{ dateTime(a.claimed) }} 认领</small>
        <small v-if="a.ack && a.ack !== a.resolved"
          >{{ a.by ? member(a.by) : '处理人' }} 于 {{ dateTime(a.ack) }} 确认</small
        >
        <small v-if="a.resolved"
          >{{ a.resolvedBy ? member(a.resolvedBy) : '处理人' }} 于 {{ dateTime(a.resolved) }} 标记解决</small
        >
        <small v-if="a.recovered">{{ dateTime(a.recovered) }} · {{ a.reason }}</small>
        <div class="row wrap">
          <template v-if="!a.recovered && !a.resolved">
            <button v-if="!a.claimed && !a.ack" class="secondary sm" @click="handleAlert('alert.claim', a)">
              认领
            </button>
            <button v-if="!a.ack" class="secondary sm" @click="handleAlert('alert.ack', a)">确认告警</button>
            <button
              v-if="team.members.some((m) => !m.digital && m.id !== a.owner)"
              class="text-btn"
              @click="handleAlert('alert.transfer', a)"
            >
              转交
            </button>
            <button class="text-btn" @click="handleAlert('alert.resolve', a)">标记解决</button>
          </template>
          <button class="text-btn" @click="emit('section', 'budget')">查看预算</button
          ><button
            v-if="admin"
            class="text-btn"
            @click="go(logPath(a.event || a.id, team.id, { from: a.from, to: a.to }))"
          >
            回查日志 ↗
          </button>
        </div>
      </article>
      <Empty v-if="!panel.alerts.length" title="暂无运营告警" />
    </section>
    <section v-if="admin" class="web-card stack">
      <h3>通知与限制规则</h3>
      <p v-if="!panel.rules.length" class="hint">可设置预算使用率、异常消费、失败率和服务不可用阈值。</p>
      <div class="bill-entry stack small" v-for="r in panel.rules">
        <strong
          >{{ signals[r.signal] }} · {{ r.thresholds.join(' / ') }}
          {{ r.logSource ? ' · 日志中心' : '' }}</strong
        >
        <span
          >{{ scopes[r.scope] }} · {{ label(r) }} ·
          {{ r.limit ? dimensions[r.metric] : '近 ' + r.window + ' 分钟' }} ·
          {{ r.restrict ? '最高档自动限制' : '仅提醒' }} · {{ member(r.owner) }}</span
        >
        <div class="row">
          <button class="text-btn" @click="open('rule.save', { ...r })">编辑</button
          ><button class="text-btn danger-text" @click="open('rule.remove', { id: r.id })">移除</button>
        </div>
      </div>
    </section>
  </template>
  <section class="web-card stack" v-if="tab === 'grants'">
    <div class="row wrap">
      <h3 class="grow">临时额度申请与审批</h3>
      <button class="secondary" @click="emit('section', 'budget')">选择预算申请</button>
    </div>
    <p class="hint">批准后只提高指定限额，未用额度到期收回。其他上限保持生效，续办需要重新校验。</p>
    <article class="bill-entry stack small" v-for="g in panel.grants" :class="{ focused: matching(g.id) }">
      <div class="row wrap">
        <strong
          >{{ scopes[g.scope] }} · {{ label(g) }} · {{ amount(g.metric, g.amount)
          }}{{ g.metric === 'calls' ? ' 次' : '' }}</strong
        ><span class="pill">{{ grantStates[g.state] }}</span>
      </div>
      <p>
        {{ member(g.user) }} · {{ g.reason }} · {{ dateTime(g.at) }} 至 {{ dateTime(g.until) }}
        <template v-if="g.root"> · 任务 {{ g.root }}</template>
      </p>
      <small
        >申请编号 {{ g.id }} <template v-if="g.by"> · {{ member(g.by) }} · {{ g.note }}</template></small
      >
      <div class="row" v-if="g.state === 'pending' && (g.scope === 'platform' ? state.me.operator : admin)">
        <button
          class="primary sm"
          @click="open('grant.decide', { id: g.id, platform: g.scope === 'platform', approve: true })"
        >
          批准</button
        ><button
          class="secondary sm"
          @click="open('grant.decide', { id: g.id, platform: g.scope === 'platform', approve: false })"
        >
          驳回
        </button>
      </div>
    </article>
    <Empty v-if="!panel.grants.length" title="暂无提额申请" detail="从预算卡片选择对应对象和周期发起申请。" />
  </section>
  <template v-if="tab === 'platform' && state.me.operator">
    <p class="role-note">仅展示团队汇总。今日和本月按服务器当前周期统计，其余指标使用所选时间范围。</p>
    <section class="web-card stack" v-for="p in platform" :key="p.id">
      <div class="row wrap">
        <h3 class="grow">{{ p.name }}</h3>
        <button
          class="secondary"
          @click="
            open('limit.save', {
              ...p.allocation,
              platform: true,
              team: p.id,
              scope: 'platform',
              target: p.id,
              period: 'month',
              description: p.name,
            })
          "
        >
          分配月预算</button
        ><button
          v-if="p.allocation"
          class="text-btn"
          @click="
            open('limit.remove', { id: p.allocation.id, team: p.id, platform: true, description: p.name })
          "
        >
          取消月上限
        </button>
      </div>
      <div class="row wrap">
        <span>活跃用户 {{ p.users }}</span
        ><span>Agent {{ p.agents }}</span
        ><span>数字员工 {{ p.employees }}</span
        ><span>根任务 {{ p.totals.tasks }}</span
        ><span>完成率 {{ ratio(p.rates.tasks) }}（{{ p.rates.tasks.pass }} / {{ p.rates.tasks.total }}）</span
        ><span>平均 {{ p.mean }} 毫秒</span><span>P95 {{ p.p95 }} 毫秒</span>
      </div>
      <div class="row wrap">
        <strong
          >区间已计
          {{
            (p.totals.unpriced || p.totals.pending) && !p.totals.cost ? '未计价' : yuan(p.totals.cost)
          }}</strong
        ><span>未计价 {{ p.totals.unpriced }} 次</span
        ><span>今日 {{ p.unknownToday && !p.today.cost ? '未计价' : yuan(p.today.cost) }}</span
        ><span>本月 {{ p.unknown && !p.month.cost ? '未计价' : yuan(p.month.cost) }}</span
        ><span
          >月预算
          {{
            p.budget ? yuan(p.budget) + ' · ' + ratio({ pass: p.month.cost, total: p.budget }) : '未设置'
          }}</span
        >
      </div>
      <p v-if="p.unknown" class="hint">本月另有 {{ p.unknown }} 笔未结清或未计价调用。</p>
      <div v-for="g in p.requests" class="row wrap">
        <span>提额 {{ amount(g.metric, g.amount) }} · {{ g.reason }} · 至 {{ dateTime(g.until) }}</span>
        <button
          class="text-btn"
          @click="open('grant.decide', { id: g.id, team: p.id, platform: true, approve: true })"
        >
          批准
        </button>
        <button
          class="text-btn"
          @click="open('grant.decide', { id: g.id, team: p.id, platform: true, approve: false })"
        >
          驳回
        </button>
      </div>
    </section>
  </template>
</template>
