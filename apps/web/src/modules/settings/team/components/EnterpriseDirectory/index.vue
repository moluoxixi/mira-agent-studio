<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { Network, RefreshCw, Clock3 } from '@lucide/vue'
import { directoryPaths } from '../../api'
import { useEnterprise } from '../../../../../utils/request/session'
import { state, team } from '../../../../../composables/useSession'
import { toast } from '../../../../../composables/useUi'
import Modal from '../../../../../components/Modal/index.vue'

const labels = {
  disabled: '未启用',
  unconfigured: '等待首次导入',
  waiting: '等待同步',
  active: '定时同步中',
  blocked: '需要核对',
  stale: '快照已过期',
}
type Snapshot = {
  state: keyof typeof labels
  reviewing: boolean
  sequence: number
  departments: number
  people: number
  inactive: number
  lastSuccessMs: number | null
  dueMs: number | null
}
type Preview = {
  batchId: string
  sequence: number
  departments: number
  people: number
  added: number
  changed: number
  disabled: number
  pending: number
  requiresReview: boolean
}
type Departure = {
  actor: string
  externalId: string
  sequence: number
  confirmation: string
  applied: boolean
}
const call = useEnterprise()
const status = ref<Snapshot>(),
  plan = ref<Preview>(),
  stop = ref<Departure>()
const error = ref(''),
  pending = ref(false),
  allowed = ref(true),
  confirmed = ref(false)
const wait = computed(() => (pending.value ? '正在读取或提交组织变更，请等待完成' : ''))
const company = computed(() => (state.value.enterprise?.enabled ? state.value.enterprise.label : ''))
const employee = computed(() => team.value.members.find((m) => m.id === stop.value?.actor)?.name)
const format = (time: number) =>
  new Date(time).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })
function close() {
  if (pending.value) return
  plan.value = undefined
  stop.value = undefined
  confirmed.value = false
  error.value = ''
}
async function submit(op: keyof typeof directoryPaths) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  try {
    const session = await call<{ admin: boolean }>('session')
    if (!session.admin) {
      plan.value = undefined
      stop.value = undefined
      allowed.value = false
      return
    }
    if (op === 'preview') plan.value = await call<Preview>(directoryPaths.preview)
    else if (op === 'departure') stop.value = await call<Departure>(directoryPaths.departure)
    else {
      const body =
        op === 'apply'
          ? { batchId: plan.value?.batchId }
          : op === 'stop'
            ? { confirmation: stop.value?.confirmation }
            : {}
      status.value = await call<Snapshot>(directoryPaths[op], body)
      if (op !== 'status') {
        plan.value = undefined
        stop.value = undefined
        toast(op === 'apply' ? '已应用组织与人员变更' : '企业访问权限已停用')
      }
    }
  } catch (e) {
    plan.value = undefined
    stop.value = undefined
    if (op === 'status') status.value = undefined
    error.value =
      op === 'departure'
        ? '无法读取有效的离职通知，请核对人事来源和版本。'
        : e instanceof Error
          ? e.message
          : '读取组织信息失败，请刷新重试。'
  } finally {
    pending.value = false
    confirmed.value = false
  }
}
onMounted(() => void submit('status'))
</script>
<template>
  <section v-if="allowed" class="box" aria-label="组织同步">
    <div class="row wrap">
      <Network :size="18" class="purple" />
      <h3>{{ company }} · 组织同步</h3>
      <span v-if="status" class="chip">{{ status.reviewing ? '待确认' : labels[status.state] }}</span>
      <Btn class="ico push" :why="wait" tip="刷新同步状态" @click="submit('status')"><RefreshCw /></Btn>
    </div>
    <p v-if="error" class="info warn" role="alert">{{ error }}</p>
    <p v-if="!status && pending" role="status">正在核对最近一次同步…</p>
    <template v-if="status">
      <p v-if="status.state === 'disabled'" class="muted">
        如需定时同步组织和人员，请联系部署管理员配置企业目录来源。
      </p>
      <template v-else>
        <div v-if="status.sequence" class="row wrap totals">
          <span
            ><b>{{ status.departments }}</b> 个部门</span
          >
          <span
            ><b>{{ status.people }}</b> 位在职人员</span
          >
          <span
            ><b>{{ status.inactive }}</b> 位已停用</span
          >
        </div>
        <div v-if="status.lastSuccessMs" class="times">
          <div class="row">
            <Clock3 :size="15" />第 {{ status.sequence }} 版 · 采集于 {{ format(status.lastSuccessMs) }}
          </div>
          <span v-if="status.dueMs && status.state === 'active'">下次检查 {{ format(status.dueMs) }}</span>
        </div>
        <p v-if="status.state === 'stale'" class="info warn">
          当前人员快照已过期。请先更新上游快照，再核对变更。
        </p>
        <p v-else-if="status.state === 'unconfigured'" class="hint">请先由管理员发布完整的部门与人员快照。</p>
        <p v-else class="hint">统计范围覆盖整个企业。同步不会自动授予团队角色或知识库权限。</p>
        <div class="row wrap">
          <Btn
            v-if="status.state !== 'active' || status.reviewing"
            class="secondary"
            :why="wait"
            @click="submit('preview')"
            >核对组织变更</Btn
          >
          <Btn v-if="status.sequence" class="text-btn" :why="wait" @click="submit('departure')"
            >核对离职通知</Btn
          >
        </div>
      </template>
    </template>
    <Modal v-if="plan || stop" :title="plan ? '确认组织同步' : '核对离职通知'" :width="500" :exit="close">
      <div class="stack">
        <template v-if="plan">
          <strong>{{ company }} · 第 {{ plan.sequence }} 版</strong>
          <p>
            本次快照包含 {{ plan.departments }} 个部门和 {{ plan.people }} 条人员记录，新增
            {{ plan.added }} 人，变更 {{ plan.changed }} 人，停用 {{ plan.disabled }} 人。
          </p>
          <p v-if="plan.pending" class="hint">
            有 {{ plan.pending }} 人尚未关联账号，同步后仍需单独分配权限。
          </p>
          <p v-if="plan.disabled" class="info warn">
            确认后，相关人员将失去企业访问权限。恢复在职状态不会自动恢复授权。
          </p>
        </template>
        <template v-if="stop">
          <strong>{{ company }} · 第 {{ stop.sequence }} 版离职通知</strong>
          <div>企业人员编号 {{ stop.externalId }}</div>
          <div>账号 {{ employee }}（{{ stop.actor }}）</div>
          <p v-if="stop.applied">该通知已处理，原企业权限已停用。</p>
          <p v-else class="info warn">确认后将立即停用此人的企业访问权限，其他待核对的组织变更会继续保留。</p>
        </template>
        <template v-if="!stop?.applied">
          <label class="row"
            ><input type="checkbox" v-model="confirmed" />我已核对企业、来源版本与变更范围</label
          >
          <div class="row end">
            <Btn class="secondary" :why="wait" @click="close">取消</Btn>
            <Btn
              class="primary"
              :why="wait || (!confirmed ? '请先核对并勾选确认变更范围' : '')"
              @click="submit(plan ? 'apply' : 'stop')"
              >{{ plan ? '确认同步' : '确认停用' }}</Btn
            >
          </div>
        </template>
      </div>
    </Modal>
  </section>
</template>
<style scoped>
.totals {
  gap: 10px 24px;
  font-size: 13px;
}
.totals b {
  font-size: 20px;
  margin-right: 4px;
  font-weight: 620;
}
.times {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 20px;
  font-size: 12px;
  color: var(--soft);
}
</style>
