<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue'
import { RefreshCw, ShieldCheck } from '@lucide/vue'
import { api, close, confirmAction, go, show, state, team, toast } from '../studio'
import {
  defaultPlan,
  invalidPlan,
  planFields,
  recoveryLabels,
  type RecoveryBoard,
  type PlanField,
  type EventKind,
} from '../../shared/recovery'
import RecoveryButton from './RecoveryButton.vue'
import RecoveryResult from './RecoveryResult.vue'

const tabs = ['备份计划', '升级与恢复', '容量与故障', '管理员交接', '执行记录'] as const
const selected = ref<(typeof tabs)[number]>(tabs[0])
const expanded = ref(false)
const board = shallowRef<RecoveryBoard>()
const form = ref(defaultPlan('sqlite'))
const backupFields: PlanField[] = ['intervalMinutes', 'lossMinutes', 'recoveryMinutes', 'keepDays']
const loadFields: PlanField[] = [
  'concurrency',
  'requests',
  'throughput',
  'successPercent',
  'queueMs',
  'responseMs',
]
const waiting = ref(''),
  error = ref(''),
  receiver = ref('')
const busy = computed(() => (waiting.value ? '正在' + waiting.value + '，请等待本次操作结束' : ''))
const changed = computed(
  () => !!board.value && JSON.stringify(form.value) !== JSON.stringify(board.value.plan),
)
const saveWhy = computed(
  () => busy.value || invalidPlan(form.value) || (!changed.value ? '请先修改备份计划或容量目标' : ''),
)
const why = computed(() => busy.value || (changed.value ? '有未保存的设置，请先保存计划或放弃修改' : ''))
const drillWhy = computed(
  () => why.value || (!board.value?.copies ? '还没有有效期内的快照，请先在备份计划中创建备份' : ''),
)
const people = computed(() => team.value.members.filter((m) => !m.digital && m.id !== state.value.me.id))
const offerWhy = computed(
  () =>
    why.value ||
    (!board.value?.bound
      ? '请先在个人资料中绑定可登录的账号'
      : !people.value.length
        ? '请先在当前团队邀请其他成员或切换团队'
        : !receiver.value
          ? '请选择已绑定登录方式的接任者'
          : ''),
)
const teamId = team.value.id,
  actor = state.value.me.id
const date = (at?: number) => (at ? new Date(at).toLocaleString('zh-CN', { hour12: false }) : '暂无')
let unmounted = false
let timer: number | undefined
const reset = () => {
  if (board.value) form.value = { ...board.value.plan }
}
async function perform(op: string, payload: Record<string, unknown> = {}) {
  if (waiting.value) return
  waiting.value =
    op === 'board'
      ? '刷新恢复状态'
      : op === 'save'
        ? '保存计划'
        : recoveryLabels[op as EventKind] || '处理交接'
  error.value = ''
  try {
    const data = await api<RecoveryBoard>('recovery', { team: teamId, op, ...payload }, actor)
    if (unmounted) return
    board.value = data
    reset()
    receiver.value = ''
    if (op !== 'board' && data.events[0]) toast(data.events[0].message, !data.events[0].ok)
  } catch (e) {
    if (unmounted) return
    const failure = e as Error & { status?: number }
    if (failure.status === 401 || failure.status === 403) board.value = undefined
    error.value = failure.message || '请求失败，检查平台状态后再试'
  } finally {
    waiting.value = ''
  }
}
function confirm(op: string, title: string, body: string, payload: Record<string, unknown> = {}) {
  confirmAction(
    title,
    body,
    async () => {
      close()
      await perform(op, { ...payload, confirm: true })
    },
    title,
    op === 'cleanup' || op === 'offer',
  )
}
function save() {
  if (saveWhy.value || !board.value) return
  const data = { plan: { ...form.value }, revision: board.value.revision }
  if (form.value.enabled !== board.value.plan.enabled)
    confirm(
      'save',
      form.value.enabled ? '启用自动备份' : '关闭自动备份',
      form.value.enabled
        ? '服务运行时按计划保存全部团队数据。首次可能立即执行，请先确认备份介质与密钥保管安排。'
        : '关闭后不再创建定时备份，已登记快照仍按原期限清理。',
      data,
    )
  else void perform('save', data)
}
function offer() {
  if (offerWhy.value) return
  const person = people.value.find((m) => m.id === receiver.value)
  if (person)
    confirm(
      'offer',
      '确认发起交接',
      '接任者为「' +
        person.name +
        '」（' +
        person.id +
        '）。对方重新登录并接手后，你的部署权限和登录会话将立即失效。团队角色保持不变。',
      { id: person.id },
    )
}
onMounted(() => {
  void perform('board')
  timer = window.setInterval(() => {
    if (!document.hidden && !changed.value && !waiting.value && !error.value && board.value?.plan.enabled)
      void perform('board')
  }, 30000)
})
onBeforeUnmount(() => {
  unmounted = true
  window.clearInterval(timer)
})
</script>
<template>
  <section class="web-card stack recovery" aria-label="备份与恢复演练">
    <div class="row wrap">
      <span class="icon-sq"><ShieldCheck /></span>
      <div class="grow overview">
        <div class="row wrap">
          <h3>备份与恢复演练</h3>
          <span v-if="board" class="pill" :class="board.plan.enabled ? 'good' : ''">{{
            board.plan.enabled ? '自动备份已开启' : '自动备份未开启'
          }}</span>
        </div>
        <p v-if="board" class="hint">
          {{ board.mode === 'central' ? '中心存储' : '本机 SQLite' }} · 未到期 {{ board.copies }} 份 ·
          最近备份 {{ date(board.lastAt) }}
        </p>
      </div>
      <div class="row wrap">
        <RecoveryButton class="ico" aria-label="刷新备份状态" :why="why" @click="perform('board')"
          ><RefreshCw
        /></RecoveryButton>
        <button class="secondary sm" :aria-expanded="expanded" @click="expanded = !expanded">
          {{ expanded ? '收起管理' : '管理备份与演练' }}
        </button>
      </div>
    </div>
    <p v-if="waiting" role="status" class="hint">正在{{ waiting }}，请稍候…</p>
    <p v-if="error" class="info warn" role="alert">{{ error }}</p>
    <div v-if="board?.alerts.length" class="info warn" role="alert">
      <p v-for="msg in board.alerts" :key="msg">{{ msg }}</p>
    </div>
    <template v-if="expanded && board">
      <nav class="tabs slim" aria-label="恢复管理分类">
        <button
          v-for="t in tabs"
          :key="t"
          :class="{ active: t === selected }"
          :aria-pressed="t === selected"
          @click="selected = t"
        >
          {{ t }}
        </button>
      </nav>
      <template v-if="selected === '备份计划'">
        <p class="hint">
          由部署管理员管理全平台快照。下一次备份 {{ date(board.nextAt) }} · 最近到期
          {{ date(board.oldestExpiry) }}
        </p>
        <p class="info">
          {{
            board.mode === 'central'
              ? '快照使用原主密钥加密，包含中心投影中已加载的对象。请预留内存和独立备份介质。'
              : '本机快照包含所有团队的业务明文。请使用受保护的磁盘，另行保管连接密钥。'
          }}
          保留天数只适用于新快照，关闭调度不停止到期清理。
        </p>
        <label class="row"><input type="checkbox" v-model="form.enabled" />按计划自动备份</label>
      </template>
      <p class="info" v-if="selected === '容量与故障'">
        在本机内存库使用虚构交接单，实际经过任务队列、权限校验和计费逻辑。模型为固定延迟 5
        毫秒的本地替身。排队从提交计至模型开始，响应计至任务结束。结果不代表真实模型、网络或中心存储性能。
      </p>
      <template v-if="selected === '备份计划' || selected === '容量与故障'">
        <div class="parameters">
          <label
            class="field"
            v-for="field in selected === '备份计划' ? backupFields : loadFields"
            :key="field"
          >
            <span>{{ planFields[field][0] }}</span>
            <input
              type="number"
              step="1"
              v-model.number="form[field]"
              :min="planFields[field][1]"
              :max="planFields[field][2]"
            />
          </label>
        </div>
      </template>
      <div class="row wrap" v-if="changed">
        <RecoveryButton class="primary sm" :why="saveWhy" @click="save">保存计划与目标</RecoveryButton>
        <button class="text-btn" @click="reset">放弃修改</button>
        <small v-if="invalidPlan(form)" role="alert">{{ invalidPlan(form) }}</small>
      </div>
      <template v-if="selected === '备份计划'">
        <div class="row wrap">
          <RecoveryButton
            class="secondary sm"
            :why="why"
            @click="
              confirm(
                'backup',
                '立即备份',
                '将全部团队数据保存到部署方指定的目录。确认介质已受保护，密钥由专人另行保管。',
              )
            "
            >立即备份</RecoveryButton
          >
          <RecoveryButton
            class="secondary sm"
            :why="why"
            @click="
              confirm(
                'cleanup',
                '清理到期快照',
                '只移除已到期、由本实例登记且摘要匹配的快照。删除后不可恢复。',
              )
            "
            >清理到期快照</RecoveryButton
          >
        </div>
        <RecoveryResult v-if="board.latest.backup" :event="board.latest.backup" />
        <RecoveryResult v-if="board.latest.cleanup" :event="board.latest.cleanup" />
      </template>
      <template v-if="selected === '升级与恢复'">
        <p>
          升级前暂停派单，保留原程序、配置和密钥。先执行预检，再核对故障时最多丢失
          {{ board.plan.lossMinutes }} 分钟、隔离恢复需在 {{ board.plan.recoveryMinutes }} 分钟内完成。
        </p>
        <div class="row wrap">
          <RecoveryButton
            class="secondary sm"
            :why="why"
            @click="
              confirm(
                'preflight',
                '执行升级预检',
                '检查管理员登录条件、原密钥、数据库与部署配置，并从最近有效备份在隔离副本上模拟升级中断和回退。',
              )
            "
            >升级预检</RecoveryButton
          >
          <RecoveryButton
            class="primary sm"
            :why="drillWhy"
            @click="
              confirm(
                'drill',
                '隔离恢复演练',
                '按时间从新到旧校验快照。仅恢复到新建临时副本，冻结待办、不启动派单，核对后删除副本。不会切换线上数据。',
              )
            "
            >隔离恢复演练</RecoveryButton
          >
        </div>
        <p class="info">
          回退时保持原入口暂停。核对删除与撤权记录、在途操作和新旧账单，确认无新增差异后再切回原程序与原库。若记录缺失，请保持隔离，先核对并清除已删除内容及其衍生副本。恢复后团队和个人须重新授权消息接收，历史投递不重发。
        </p>
        <RecoveryResult v-if="board.latest.preflight" :event="board.latest.preflight" />
        <RecoveryResult v-if="board.latest.drill" :event="board.latest.drill" />
      </template>
      <template v-if="selected === '容量与故障'">
        <div class="row wrap">
          <RecoveryButton class="secondary sm" :why="why" @click="perform('capacity')"
            >运行容量验证</RecoveryButton
          >
          <RecoveryButton class="secondary sm" :why="why" @click="perform('faults')"
            >运行四项故障演练</RecoveryButton
          >
        </div>
        <RecoveryResult v-if="board.latest.capacity" :event="board.latest.capacity" />
        <RecoveryResult v-if="board.latest.faults" :event="board.latest.faults" />
        <p class="hint">
          模型或检索中断时先暂停相关任务并复核授权。外部送达不明时查单或人工登记回执，避免重发。队列恢复后查看原任务，勿重复创建。
        </p>
      </template>
      <div class="row wrap" v-if="selected === '升级与恢复' || selected === '容量与故障'">
        <button class="text-btn" @click="go('tasks')">核对任务</button>
        <button class="text-btn" @click="go('business')">核对业务回执</button>
        <button class="text-btn" @click="go('connections/' + team.id)">检查连接</button>
      </div>
      <template v-if="selected === '管理员交接'">
        <p class="info" v-if="board.managed">
          管理员由部署名单指定。请先核实接手人登录，更新名单并重启服务，再复核原账号已失去平台权限。
        </p>
        <template v-else-if="board.handover">
          <p>
            已邀请「{{ board.handover.name }}」接手。请对方在
            {{ date(board.handover.until) }} 前重新登录，打开「个人资料与登录设置」确认。
          </p>
          <div>
            <RecoveryButton class="secondary sm" :why="why" @click="perform('cancel')"
              >撤回交接</RecoveryButton
            >
          </div>
        </template>
        <template v-else>
          <p>
            请先当面核对接任者身份与成员 ID。双方须绑定登录方式，接任者需在申请后 15
            分钟内重新登录并在个人资料中确认。交接完成后，请重新备份。
          </p>
          <div v-if="!board.bound">
            <button class="text-btn" @click="show('profile')">先绑定登录方式</button>
          </div>
          <label class="field" v-if="people.length"
            ><span>当前团队的接任者</span>
            <select v-model="receiver">
              <option value="">选择成员</option>
              <option v-for="m in people" :key="m.id" :value="m.id">{{ m.name }} · {{ m.id }}</option>
            </select>
          </label>
          <p v-else class="info warn">当前没有可选择的其他成员，请先邀请成员或切换团队。</p>
          <div>
            <RecoveryButton class="secondary sm" :why="offerWhy" @click="offer"
              >发起管理员交接</RecoveryButton
            >
          </div>
        </template>
        <RecoveryResult v-if="board.latest.handover" :event="board.latest.handover" />
      </template>
      <template v-if="selected === '执行记录'">
        <p class="hint">
          {{ board.events.length ? '最近 12 次操作，展开查看当时的目标与结果。' : '暂无执行记录。' }}
        </p>
        <details v-for="event in board.events" :key="event.id">
          <summary>
            {{ date(event.at) }} · {{ recoveryLabels[event.kind] }} · {{ event.ok ? '通过' : '需处理' }}
          </summary>
          <RecoveryResult :event="event" />
        </details>
      </template>
    </template>
  </section>
</template>
<style scoped>
.recovery {
  font-size: 13px;
}
.overview {
  flex-basis: 235px;
}
.parameters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: 14px;
}
.parameters .field {
  min-width: 0;
}
.recovery summary {
  cursor: pointer;
  line-height: 1.6;
}
.recovery details[open] summary {
  margin-bottom: 12px;
}
.recovery select {
  min-width: 0;
  max-width: 100%;
}
.recovery .tabs {
  margin: 0;
}
.recovery .tabs button {
  flex-shrink: 0;
}
@media (max-width: 550px) {
  .overview {
    flex-basis: calc(100% - 56px);
  }
  .recovery .tabs {
    flex-wrap: wrap;
    gap: 0 15px;
    overflow: visible;
  }
  .parameters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .parameters .field {
    justify-content: space-between;
  }
}
</style>
