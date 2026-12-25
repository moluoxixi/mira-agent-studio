<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import { Copy, History } from '@lucide/vue'
import { admin } from '../../../../../permissions/access'
import { requestLogs } from '../../api'
import { attempt, intoClipboard, toast } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { go } from '../../../../../router/navigation'
import { team } from '../../../../../composables/useSession'
import {
  logKinds,
  logStatuses,
  logStatusText,
  logLabels,
  logFieldKeys,
  logPurposes,
  logPath,
  deliveryLabels,
  type LogRow,
  type LogFilter,
} from '@mira/domain/logs'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ item: LogRow; filter: LogFilter }>()
const emit = defineEmits<{ close: []; find: [value: string]; changed: [] }>()
const chain = computed(
  () =>
    props.item.root ||
    props.item.job ||
    props.item.caseId ||
    props.item.operation ||
    props.item.trace ||
    props.item.call,
)
const fields = computed(() =>
  logFieldKeys.filter(
    (k) =>
      props.item[k] != null &&
      props.item[k] !== '' &&
      (!Array.isArray(props.item[k]) || props.item[k].length),
  ),
)
const status = ref('')
const pending = ref(false)
const reason = computed(() => (pending.value ? '正在提交，请等处理完成后再操作' : ''))
const correction = ref(false)
const identities = ['actor', 'owner', 'dispatcher', 'approver', 'receiver', 'staff']
function display(k: keyof typeof logLabels) {
  const value = props.item[k]
  if (Array.isArray(value)) return value.join('、')
  if (k === 'decision' && typeof value === 'string' && Object.hasOwn(logStatuses, value))
    return logStatuses[value as keyof typeof logStatuses]
  if (identities.includes(k)) {
    const who = team.value.members.find((m) => m.id === value)
    if (who) return who.name + ' · ' + value
  }
  return value
}
async function source() {
  pending.value = true
  await attempt(async () => {
    await requestLogs({ team: team.value.id, op: 'source', id: props.item.id })
    go('knowledge/' + props.item.library)
  })
  pending.value = false
}
async function correct() {
  pending.value = true
  await attempt(async () => {
    await requestLogs({ team: team.value.id, op: 'correct', id: props.item.id, status: status.value })
    toast('已追加更正记录，原记录保留')
    emit('changed')
  })
  pending.value = false
}
const link = () =>
  intoClipboard(
    location.origin + location.pathname + '#' + logPath(props.item.id, props.item.team, props.filter),
  )
const person = (id: string) => team.value.members.find((m) => m.id === id)?.name || id
let active = true,
  checking = false,
  timer = 0
async function recheck() {
  if (!active || checking || document.hidden) return
  checking = true
  try {
    const result = await requestLogs<{ allowed: boolean }>({
      team: props.item.team,
      op: 'access',
      id: props.item.id,
    })
    if (!result.allowed && active) {
      toast('该日志已不可访问，已刷新可见范围', true)
      emit('changed')
    }
  } catch {
    if (active) emit('changed')
  } finally {
    checking = false
  }
}
onMounted(() => {
  timer = window.setInterval(recheck, 20000)
  document.addEventListener('visibilitychange', recheck)
})
onBeforeUnmount(() => {
  active = false
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', recheck)
})
</script>
<template>
  <Modal title="事件详情" side flush :width="610" :exit="() => emit('close')">
    <div class="row wrap">
      <h3 class="grow">{{ item.action }}</h3>
      <span class="state-dot" :class="{ off: item.level === 'error', live: item.status === 'done' }">{{
        logStatusText(item)
      }}</span>
    </div>
    <p class="hint">
      {{ dateTime(item.at) }} · {{ logKinds[item.kind] }} · {{ item.ms }} ms ·
      {{ item.archived ? '归档记录' : '在线记录' }}
    </p>
    <div class="row wrap links">
      <button class="secondary sm" @click="link"><Copy />复制链接</button>
      <button class="secondary sm" v-if="chain" @click="emit('find', chain)"><History />完整时间线</button>
      <button
        v-if="item.caseId && item.caseId !== chain"
        class="secondary sm"
        @click="emit('find', item.caseId)"
      >
        全部办理轮次
      </button>
      <button
        v-if="item.operation && item.operation !== chain"
        class="secondary sm"
        @click="emit('find', item.operation)"
      >
        操作与回执
      </button>
    </div>
    <div class="log-data">
      <p v-if="item.gatewayMode">
        <span>接入环境</span>{{ item.gatewayMode === 'trusted' ? '受信接入' : '本机演练' }}
      </p>
      <p v-if="item.lane"><span>办理场景</span>{{ item.lane === 'post' ? '岗位工作' : '个人委托' }}</p>
      <p v-if="item.delivery"><span>送达状态</span>{{ deliveryLabels[item.delivery] }}</p>
      <p v-if="item.origin"><span>知识来源</span>{{ item.origin === 'local' ? '自建库' : '外部知识库' }}</p>
      <p v-if="item.purpose"><span>调用用途</span>{{ logPurposes[item.purpose] }}</p>
      <p v-if="item.usage">
        <span>计量引用</span>
        <b
          >输入 {{ item.usage.input ?? '—' }} · 输出 {{ item.usage.output ?? '—' }} Token<br />
          {{ item.usage.amount == null ? '未定价' : '¥' + item.usage.amount
          }}{{ item.usage.estimated ? '（估算）' : '' }}{{ item.usage.pending ? ' · 待结算' : '' }}</b
        >
      </p>
      <p v-if="item.since">
        <span>缺口时段</span>{{ dateTime(item.since) }} 至
        {{ item.recoveredAt ? dateTime(item.recoveredAt) : '尚未恢复' }}
      </p>
      <p v-for="k in fields" :key="k">
        <span>{{ logLabels[k] }}</span>
        <button
          v-if="
            [
              'root',
              'job',
              'run',
              'step',
              'trace',
              'call',
              'caseId',
              'operation',
              'approval',
              'corrects',
              'remote',
              'receipt',
            ].includes(k)
          "
          class="text-btn"
          @click="emit('find', String(item[k]))"
        >
          {{ display(k) }}
        </button>
        <b v-else>{{ display(k) }}</b>
      </p>
    </div>
    <template v-if="item.alerts?.length">
      <h4>关联告警</h4>
      <div class="web-card rule" v-for="a in item.alerts" :key="a.id">
        <strong
          >{{
            a.recovered
              ? '已恢复'
              : a.resolved
                ? '已解决，等待指标恢复'
                : a.ack
                  ? '已确认'
                  : a.claimed
                    ? '已认领'
                    : '待确认'
          }}
          · 责任人 {{ person(a.owner) }}</strong
        >
        <p>
          {{ dateTime(a.at) }} 触发<span v-if="a.transferred">
            · {{ a.transferredBy ? person(a.transferredBy) : '' }} 于 {{ dateTime(a.transferred) }} 转交</span
          >
          <span v-if="a.claimed"> · {{ person(a.owner) }} 于 {{ dateTime(a.claimed) }} 认领</span>
          <span v-if="a.ack && a.ack !== a.resolved">
            · {{ a.by ? person(a.by) : '' }} 于 {{ dateTime(a.ack) }} 确认</span
          >
          <span v-if="a.resolved">
            · {{ a.resolvedBy ? person(a.resolvedBy) : '' }} 于 {{ dateTime(a.resolved) }} 标记解决</span
          >
        </p>
        <p v-if="a.recovered">{{ dateTime(a.recovered) }} 恢复</p>
        <div class="row wrap">
          <button class="text-btn" @click="go('usage/alerts/' + a.id)">前往告警中心</button>
          <button class="text-btn" @click="emit('find', a.id)">查看处置记录</button>
        </div>
      </div>
    </template>
    <template v-if="item.rules?.length">
      <h4>决定时的规则</h4>
      <div v-for="rule in item.rules" :key="rule.id" class="web-card rule">
        <strong>{{ rule.id }}</strong>
        <p>
          调用 {{ rule.calls || '不限' }} · Token {{ rule.tokens || '不限' }} · 费用 {{ rule.cost || '不限' }}
        </p>
        <p>每分钟 {{ rule.rpm || '不限' }} · 并发 {{ rule.concurrent || '不限' }}</p>
        <p v-for="(name, k) in { used: '已用', held: '预留', extra: '提额' }" :key="k" class="hint">
          {{ name }} · {{ rule[k].calls }} 次 · {{ rule[k].tokens }} Token · ¥{{ rule[k].cost }}
        </p>
        <p class="hint" v-if="rule.reset">重置时间 {{ dateTime(rule.reset) }}</p>
        <p class="hint" v-if="rule.grants.length">提额依据 {{ rule.grants.join('、') }}</p>
      </div>
    </template>
    <Btn class="secondary" v-if="item.library && item.doc" :why="reason" @click="source"
      >核对权限并前往知识库</Btn
    >
    <div v-if="admin && item.kind === 'audit' && !item.corrects" class="correct">
      <button class="text-btn" @click="correction = !correction">
        {{ correction ? '取消更正' : '追加更正' }}
      </button>
      <template v-if="correction">
        <p class="hint">更正只追加一条审计记录，业务单据、审批和账单保持不变。</p>
        <div class="row wrap">
          <select v-model="status" class="auto" aria-label="更正结论">
            <option value="">选择核实后的结论</option>
            <option v-for="k in ['done', 'error', 'rejected', 'uncertain', 'partial'] as const" :value="k">
              {{ logStatuses[k] }}
            </option>
          </select>
          <Btn
            class="primary"
            :why="reason || (!status ? '选择核实后的结论即可追加更正' : '')"
            @click="correct"
            >确认追加</Btn
          >
        </div>
      </template>
    </div>
  </Modal>
</template>
<style scoped>
.links,
.correct {
  margin: 18px 0;
}
.log-data {
  border-block: 1px solid var(--line);
  margin-bottom: 18px;
  padding: 10px 0;
}
.log-data p {
  display: grid;
  grid-template-columns: 106px minmax(0, 1fr);
  gap: 12px;
  padding: 7px 0;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.log-data p span {
  color: var(--soft);
}
.log-data b {
  font-weight: 500;
  color: var(--ink);
}
.log-data button {
  justify-self: start;
  overflow-wrap: anywhere;
  white-space: normal;
  text-align: left;
  min-width: 0;
}
.rule {
  margin-top: 10px;
  font-size: 13px;
}
.correct p {
  margin: 8px 0;
}
@media (max-width: 540px) {
  .log-data p {
    grid-template-columns: 78px minmax(0, 1fr);
    gap: 8px;
  }
}
</style>
