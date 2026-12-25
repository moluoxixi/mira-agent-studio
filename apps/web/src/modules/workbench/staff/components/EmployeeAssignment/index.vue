<script setup lang="ts">
import { save } from '../../actions'
import { staffApi } from '../../client'
import { computed, ref, watch } from 'vue'
import { CalendarClock, Check } from '@lucide/vue'
import { repeatLabels, type StaffPlan, type EmployeeView } from '@mira/domain/staff'
import type { StaffRecipient, Lane, EventPlanReceipt } from '@mira/contracts/staff'
import { team, state } from '../../../../../composables/useSession'
import { attempt, intoClipboard } from '../../../../../composables/useUi'
import { admin } from '../../../../../permissions/access'
import { dateTime, dateInput } from '../../../../../utils/time'
import { pending, canAssign } from '../../presentation'
import Modal from '../../../../../components/Modal/index.vue'
import AssignmentOptions from '../AssignmentOptions/index.vue'
import { useAssignment } from '../../composables/useAssignment'
import EmployeeRecipients from '../EmployeeRecipients/index.vue'

const props = defineProps<{
  employee: EmployeeView
  contacts: { id: string; name: string }[]
  recurring?: boolean
  plan?: StaffPlan
}>()
const emit = defineEmits<{ done: [id: string]; close: [] }>()
const e = props.employee,
  p = props.plan
const trial = e.status === 'trial'
const lane = ref<Lane>(e.manage ? 'post' : 'personal')
const draft = useAssignment(e, lane, p?.agent)
const { available, agent, tools } = draft
const title = ref(p?.title || ''),
  text = ref(p?.instruction || '')
const deadline = ref(dateInput(Math.min(Date.now() + 86400000, e.until || Infinity)))
const due = ref(''),
  later = ref(false)
const receivers = ref<StaffRecipient[]>(p?.recipients?.slice() || [])
const eventSource = ref(p?.source || '')
const credential = ref<EventPlanReceipt>()
const origin = location.origin
const triggers = computed(() =>
  Object.entries(repeatLabels).filter(([key]) => key !== 'event' || admin.value),
)
const planGrants = (e.planGrants || []).filter((g) => !p?.gatewayGrant || g.source === p.gatewayGrant.source)
const gatewayGrant = ref(planGrants.find((g) => g.approval === p?.gatewayGrant?.approval)?.approval || '')
const selectedGrant = computed(() => planGrants.find((g) => g.approval === gatewayGrant.value))
const repeat = ref(p?.repeat || 'weekdays'),
  time = ref(p?.time || '09:00'),
  day = ref(p?.day ?? 1),
  hours = ref(p?.hours || 24)
const useMemory = ref(p?.useMemory !== false)
watch(
  lane,
  () => {
    receivers.value = []
    title.value = text.value = due.value = ''
    later.value = false
  },
  { flush: 'sync' },
)
function finish() {
  if (credential.value) emit('done', credential.value.id)
  else emit('close')
}
const why = computed(() => {
  if (pending() || canAssign(e)) return pending() || canAssign(e)
  if (!agent.value) return '当前范围没有可用的 Agent，请更换委托方式或联系管理员'
  if (!title.value.trim()) return '请先填写标题'
  if (!text.value.trim()) return '请填写本次要办理的工作'
  if (props.recurring) {
    if (lane.value !== 'post') return '工作计划仅供岗位使用，请找岗位主管设置'
    if (p?.gatewayGrant && !gatewayGrant.value)
      return planGrants.length
        ? '请选择并确认该应用的新授权'
        : '请管理员在 MCP 网关联测中核对并批准原应用的岗位授权，再重新启用计划'
    if (repeat.value === 'event' && !eventSource.value.trim()) return '请填写业务系统名称'
    if (repeat.value === 'event' && text.value.trim().length > 4600) return '请把工作内容缩短至 4600 字以内'
    return (repeat.value !== 'event' && !time.value) ||
      !Number.isInteger(hours.value) ||
      hours.value < 1 ||
      hours.value > 744
      ? '请填写计划时间和 1 到 744 小时的期限'
      : ''
  }
  if (!deadline.value || Date.parse(deadline.value) <= Date.now() + 1000) return '请将截止时间设在将来'
  if (
    later.value &&
    (!due.value ||
      Date.parse(due.value) <= Date.now() ||
      Date.parse(due.value) >= Math.min(Date.parse(deadline.value), e.until || Infinity))
  )
    return '请将开始时间设在现在和授权、事项截止时间之间'
  return draft.blocked.value
})
async function submit() {
  if (why.value) return
  const base = {
    staff: e.id,
    staffRev: e.rev,
    title: title.value,
    text: text.value,
    agent: agent.value,
    lane: lane.value,
    recipients: lane.value === 'post' ? receivers.value : [],
    useMemory: useMemory.value,
    ...(props.recurring && gatewayGrant.value ? { gatewayGrant: gatewayGrant.value } : {}),
  }
  if (props.recurring && repeat.value === 'event') {
    if (
      p?.repeat === 'event' &&
      !confirm('旧凭据将失效，未完成的自动执行会停止。确认轮换凭据并启用新规则吗？')
    )
      return
    const teamId = team.value.id,
      user = state.value.me.id
    const response = await attempt(() =>
      staffApi(teamId, user).eventPlan({
        ...base,
        lane: 'post',
        id: p?.id,
        rev: p?.rev,
        source: eventSource.value,
        hours: hours.value,
      }),
    )
    if (team.value.id === teamId && state.value.me.id === user) credential.value = response
    return
  }
  const id = await save(
    props.recurring
      ? {
          op: 'plan',
          ...base,
          id: p?.id,
          rev: p?.rev,
          repeat: repeat.value,
          time: time.value,
          day: day.value,
          hours: hours.value,
        }
      : {
          op: 'create',
          ...base,
          ...draft.submission(),
          deadline: Date.parse(deadline.value),
          due: later.value ? Date.parse(due.value) : undefined,
        },
    props.recurring ? '已启用工作计划' : '已交办，等待执行',
  )
  if (id) emit('done', id)
}
</script>
<template>
  <Modal v-if="credential" title="业务事件已启用" :width="530" :exit="finish">
    <div class="stack">
      <p class="info warn">接入凭据仅显示一次。请交给获准的业务系统保管，关闭后可编辑规则重新生成。</p>
      <label class="field"
        ><span>接收地址 · POST</span><input readonly :value="origin + credential.path"
      /></label>
      <div class="row wrap">
        <button class="secondary sm" @click="intoClipboard(origin + credential.path)">复制地址</button>
        <button class="secondary sm" @click="intoClipboard('Bearer ' + credential.token)">
          复制 Authorization 请求头值
        </button>
      </div>
      <p class="hint">请求仅含事件编号和业务单号，各最多 96 个字符。线上请使用 HTTPS。</p>
      <pre class="preview-text">{"eventId":"evt-001","reference":"PO-001"}</pre>
    </div>
    <template #footer><button class="primary" @click="finish">完成</button></template>
  </Modal>
  <Modal
    v-else
    :title="recurring ? (plan ? '编辑工作计划' : '新建工作计划') : trial ? '交办试岗任务' : '交办任务'"
    :width="600"
    :exit="finish"
  >
    <div class="stack">
      <p v-if="plan?.error" class="info warn">计划暂停原因 · {{ plan.error }}</p>
      <label class="field" v-if="e.manage && !trial && !recurring">
        <span>工作范围 · 切换后将清空已填材料</span>
        <select v-model="lane">
          <option value="post">岗位工作</option>
          <option value="personal">个人委托</option>
        </select>
      </label>
      <div class="info identity">
        <strong>{{ lane === 'post' ? '岗位工作' : '个人委托' }} · {{ e.name }} {{ e.code }}</strong>
        <p v-if="trial">仅主管和管理员核验。请使用虚构材料，试岗不执行业务操作。</p>
        <p v-else-if="lane === 'post'">
          使用独立工号和岗位获准的数据范围。主管 {{ e.managerName }} 和管理员可处理岗位事项。
        </p>
        <p v-else>
          以委托人
          {{ state.me.name }}
          的身份办理，仅使用你和该岗位共同获准的资料与操作。结果仅你本人可见，授权或事项到期即停止。
        </p>
        <p v-if="e.until">岗位授权至 {{ dateTime(e.until) }}</p>
      </div>
      <label class="field"
        ><span>执行 Agent</span>
        <select v-model="agent">
          <option v-if="!available.length" value="">这个范围暂无可用的 Agent</option>
          <option v-for="a in available" :key="a.id" :value="a.id">{{ a.name }} · v{{ a.v }}</option>
        </select>
      </label>
      <details v-if="tools.length" class="hint">
        <summary>核对本次可用操作与数据范围（{{ tools.length }} 项）</summary>
        <p v-for="item in tools" :key="item.service.id + item.cap.id">
          {{ item.service.name }} · {{ item.cap.name }} ·
          {{ item.limit || (lane === 'personal' ? '执行时核对个人和岗位的共同范围' : '按企业授权范围执行') }}
        </p>
      </details>
      <label class="field"
        ><span>{{ recurring ? '计划名称' : '事项标题' }}</span
        ><input v-model="title" maxlength="80" placeholder="例如，周二早班交接"
      /></label>
      <label class="field"
        ><span>工作内容</span
        ><textarea
          v-model="text"
          maxlength="5000"
          rows="4"
          placeholder="例如，小李明早补牛奶，纸巾盘点另行安排。请整理任务清单，标明待确认信息。"
        />
      </label>
      <label class="row"
        ><input type="checkbox" v-model="useMemory" />本次参考{{
          lane === 'post' ? '岗位记忆' : '我的个人记忆'
        }}（最多 5 条）</label
      >
      <template v-if="recurring">
        <label v-if="planGrants.length" class="field">
          <span>关联应用授权{{ plan?.gatewayGrant ? '' : '（可选）' }}</span>
          <select v-model="gatewayGrant">
            <option value="">{{ plan?.gatewayGrant ? '请选择原应用的新授权' : '不关联应用' }}</option>
            <option v-for="g in planGrants" :key="g.approval" :value="g.approval">
              {{ g.label }} · {{ g.reference }}
            </option>
          </select>
          <small v-if="selectedGrant"
            >{{ selectedGrant.reference }} · 至 {{ dateTime(selectedGrant.expires) }}</small
          >
          <small>关联后，授权到期或变更会暂停计划。续期后请重新确认。执行仍使用岗位权限。</small>
        </label>
        <p v-else-if="plan?.gatewayGrant" class="info warn">请管理员核对关联应用授权并重新启用计划。</p>
        <div class="row wrap">
          <label class="field grow"
            ><span>触发方式</span
            ><select v-model="repeat">
              <option v-for="[k, label] in triggers" :key="k" :value="k">{{ label }}</option>
            </select></label
          >
          <label v-if="repeat === 'weekly'" class="field grow"
            ><span>星期</span
            ><select v-model="day">
              <option v-for="(d, i) in '日一二三四五六'.split('')" :key="i" :value="i">周{{ d }}</option>
            </select></label
          >
          <label v-if="repeat === 'event'" class="field grow"
            ><span>业务系统名称</span
            ><input v-model="eventSource" maxlength="60" placeholder="例如，采购收货系统"
          /></label>
          <label v-else class="field grow"><span>北京时间</span><input type="time" v-model="time" /></label>
        </div>
        <label class="field"
          ><span>每件事项的办理时限（小时）</span
          ><input type="number" v-model.number="hours" min="1" max="744"
        /></label>
        <p class="hint">
          {{
            repeat === 'event'
              ? '同一规则下每个事件编号只触发一次。启用后生成专用接入凭据。'
              : '错过多次触发时只补一次。'
          }}修改规则后，原规则下正在办理的任务会转人工。
        </p>
      </template>
      <AssignmentOptions v-else :draft="draft">
        <label class="field"
          ><span>{{ lane === 'personal' ? '委托授权及办理截止时间' : '截止时间' }}</span
          ><input type="datetime-local" v-model="deadline"
        /></label>
        <label class="row"><input type="checkbox" v-model="later" />指定开始时间，默认立即办理</label>
        <input v-if="later" aria-label="开始时间" type="datetime-local" v-model="due" />
      </AssignmentOptions>
      <EmployeeRecipients v-if="!trial && lane === 'post'" :contacts="contacts" v-model="receivers" />
    </div>
    <template #footer>
      <button class="secondary" @click="finish">取消</button>
      <Btn class="primary" :why="why" @click="submit"
        ><CalendarClock v-if="recurring" /><Check v-else />{{
          recurring ? '保存并启用' : trial ? '开始试岗' : '确认交办'
        }}</Btn
      >
    </template>
  </Modal>
</template>
<style scoped>
.identity p {
  margin-top: 4px;
}
</style>
