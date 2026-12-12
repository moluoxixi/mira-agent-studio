<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CalendarClock, Check, Cable, Paperclip, X } from '@lucide/vue'
import { type ChatRequest } from '../../../shared/types'
import {
  repeatLabels,
  type StaffPlan,
  type EmployeeView,
  type CaseDetail,
  type Lane,
} from '../../../shared/staff'
import type { ResourceFile } from '../../../shared/web'
import { team, attempt, toast } from '../../studio'
import { dateInput, extractFile, acceptFiles } from '../../web'
import { pending, save, canAssign } from './api'
import Modal from '../Modal.vue'
import Operation from '../Operation.vue'

const props = defineProps<{
  employee: EmployeeView
  item?: CaseDetail
  recurring?: boolean
  plan?: StaffPlan
}>()
const emit = defineEmits<{ done: [id: string]; close: [] }>()
const e = props.employee,
  c = props.item,
  p = props.plan
const nonce = crypto.randomUUID()
const lane = ref<Lane>(c?.lane || (e.manage ? 'post' : 'personal'))
const available = computed(() => e.abilities.filter((a) => a.ready && (lane.value === 'post' || a.personal)))
const agent = ref(
  [c?.agent, p?.agent].find((n) => available.value.some((a) => a.id === n)) || available.value[0]?.id || '',
)
const title = ref(c?.title || p?.title || ''),
  text = ref(p?.instruction || ''),
  deadline = ref(dateInput(Date.now() + 86400000)),
  due = ref('')
const later = ref(false),
  approval = ref(false),
  reason = ref('')
const repeat = ref(p?.repeat || 'weekdays'),
  time = ref(p?.time || '09:00'),
  day = ref(p?.day ?? 1),
  hours = ref(p?.hours || 24)
const tools = computed(() =>
  e.status === 'active' ? available.value.find((a) => a.id === agent.value)?.tools || [] : [],
)
const useMemory = ref(p?.useMemory !== false)
const usePrevious = ref(false)
const last = c?.outputs.at(-1)
const op = ref<ChatRequest['operation']>()
const toolOpen = ref(false),
  confirmed = ref(false)
const tool = computed(() =>
  tools.value.find((t) => t.service.id === op.value?.service && t.cap.id === op.value?.cap),
)
const approvalNeeded = computed(() => team.value.approveTasks || tool.value?.service.approval)
function change(newOp?: ChatRequest['operation']) {
  op.value = newOp
  toolOpen.value = false
  confirmed.value = false
}
watch(lane, () => {
  agent.value = available.value[0]?.id || ''
  change()
})
watch(agent, () => {
  change()
  usePrevious.value = false
})
const files = ref<ResourceFile[]>([])
async function addFiles(event: Event) {
  const el = event.target as HTMLInputElement
  const incoming = Array.from(el.files || [])
  el.value = ''
  if (files.value.length + incoming.length > 4) return toast('每次最多添加 4 份附件', true)
  await attempt(async () => {
    const next = [...files.value, ...(await Promise.all(incoming.map(extractFile)))]
    if (next.reduce((n, f) => n + f.text.length, 0) > 120000) throw Error('附件提取的文字合计最多 12 万字')
    files.value = next
  })
}
const why = computed(() => {
  if (pending() || canAssign(e)) return pending() || canAssign(e)
  if (!agent.value) return '当前范围没有可用的 Agent，请更换委托方式或联系管理员'
  if (!title.value.trim()) return '请填写事项标题'
  if (!text.value.trim()) return '请填写本次要办理的工作'
  if (props.recurring)
    return !time.value || !Number.isInteger(hours.value) || hours.value < 1 || hours.value > 744
      ? '请填写计划时间和 1 到 744 小时的期限'
      : ''
  if (!c && (!deadline.value || Date.parse(deadline.value) <= Date.now())) return '请将截止时间设在将来'
  if (
    later.value &&
    (!due.value || Date.parse(due.value) <= Date.now() || Date.parse(due.value) >= Date.parse(deadline.value))
  )
    return '请将执行时间设在现在和截止时间之间'
  if (op.value && !confirmed.value) return '请先核对并确认本次 MCP 操作'
  if ((approvalNeeded.value || approval.value) && !reason.value.trim()) return '请填写提供给审批人的申请说明'
  return ''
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
    useMemory: useMemory.value,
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
          op: c ? 'run' : 'create',
          ...base,
          nonce,
          id: c?.id,
          rev: c?.rev,
          files: files.value,
          previous: usePrevious.value ? last?.id : undefined,
          deadline: Date.parse(deadline.value),
          due: later.value ? Date.parse(due.value) : undefined,
          operation: op.value,
          confirmed: confirmed.value,
          approval: approval.value,
          reason: reason.value,
        },
    props.recurring ? '已启用工作计划' : '已交办，等待执行',
  )
  if (id) emit('done', id)
}
</script>
<template>
  <Modal
    :title="recurring ? (p ? '编辑工作计划' : '新建工作计划') : c ? '继续办理' : '交办任务'"
    :exit="() => emit('close')"
    :width="600"
  >
    <div class="stack">
      <div class="row wrap">
        <strong>{{ e.name }}</strong><span class="hint">{{ e.department }} · {{ e.title }}</span>
      </div>
      <label v-if="e.manage && !recurring && !c" class="field"
        ><span>以谁的权限办理</span>
        <select v-model="lane">
          <option value="post">岗位工作 · 使用数字员工的岗位授权</option>
          <option value="personal">个人委托 · 限本人和岗位都可使用的能力</option>
        </select>
      </label>
      <p class="info">
        {{
          lane === 'post'
            ? '事项由管理员和主管共同管理，按数字员工的岗位授权执行。'
            : '同时核对你和岗位的授权。其他成员看不到你的委托正文。'
        }}
      </p>
      <label class="field"
        ><span>执行 Agent</span
        ><select v-model="agent">
          <option v-if="!available.length" value="">这个范围暂无可用的 Agent</option>
          <option v-for="a in available" :key="a.id" :value="a.id">{{ a.name }} · v{{ a.v }}</option>
        </select></label
      >
      <label class="field" v-if="!c"
        ><span>{{ recurring ? '计划名称' : '事项标题' }}</span
        ><input v-model="title" placeholder="例如 周二早班交接" maxlength="80"
      /></label>
      <strong v-else>{{ c.title }}</strong>
      <label class="field"
        ><span>{{ c ? '本轮任务与新增材料' : '工作内容' }}</span>
        <textarea
          v-model="text"
          maxlength="5000"
          rows="4"
          :placeholder="
            c
              ? '说明新增事实和这次需要核对的内容。'
              : '例如 小李明早补牛奶，纸巾盘点另行安排。请整理任务清单。'
          "
        />
        <small v-if="c" class="hint"
          >默认只使用本轮输入、所选附件和获准记忆。上轮附件、工具操作和内部记录不会自动带入。</small
        >
      </label>
      <label class="row">
        <input type="checkbox" v-model="useMemory" />
        {{ recurring ? '每次执行时' : '本轮' }}参考{{ lane === 'post' ? '岗位记忆' : '我的个人记忆' }}（最多 5
        条）
      </label>
      <div v-if="last?.answer && last.agent === agent" class="info">
        <label class="row"
          ><input type="checkbox" v-model="usePrevious" />让同一个 Agent 参考上一轮结果{{
            last.answer.length > 1500 ? '的前 1500 字' : ''
          }}</label
        >
        <p class="hint" v-if="usePrevious">上轮结果可能包含当时引用的记忆。工具操作需要重新选择和确认。</p>
      </div>
      <template v-if="recurring">
        <div class="row wrap">
          <label class="field grow"
            ><span>执行频率</span
            ><select v-model="repeat">
              <option v-for="(label, k) in repeatLabels" :key="k" :value="k">{{ label }}</option>
            </select></label
          >
          <label v-if="repeat === 'weekly'" class="field grow"
            ><span>星期</span
            ><select v-model="day">
              <option v-for="(d, i) in '日一二三四五六'.split('')" :key="i" :value="i">周{{ d }}</option>
            </select></label
          >
          <label class="field grow"><span>北京时间</span><input type="time" v-model="time" /></label>
        </div>
        <label class="field"
          ><span>每次生成事项后多少小时内办完</span
          ><input type="number" min="1" max="744" v-model.number="hours"
        /></label>
        <p class="hint">
          周期任务只读取已授权的参考资料，不会自动执行 MCP
          工具。错过多次触发时仅补一次。团队审批规则仍然有效。
        </p>
      </template>
      <template v-else>
        <div class="row wrap">
          <label class="file-pick secondary"
            ><Paperclip :size="15" />添加附件<input
              type="file"
              :accept="acceptFiles"
              multiple
              @change="addFiles"
          /></label>
          <button class="secondary" v-if="tools.length" @click="toolOpen = true">
            <Cable />{{ op ? '修改' : '选择' }} MCP 操作
          </button>
          <span v-if="!tools.length" class="hint">仅使用已获准的参考资料</span>
        </div>
        <div v-for="(f, i) in files" :key="i" class="row">
          <span class="ellipsis">{{ f.name }}</span><small>{{ f.text.length }} 字</small
          ><Btn class="ico" tip="移除附件" @click="files.splice(i, 1)"><X /></Btn>
        </div>
        <section v-if="op" class="info">
          <strong>{{ tool?.service.name }} · {{ tool?.cap.name }}</strong>
          <pre class="preview-text">{{ JSON.stringify(op.args, null, 2) }}</pre>
          <label class="row"
            ><input type="checkbox" v-model="confirmed" />已核对参数，确认执行这一次操作</label
          >
        </section>
        <label v-if="!c" class="field"
          ><span>截止时间</span><input type="datetime-local" v-model="deadline"
        /></label>
        <label v-if="!c" class="row"
          ><input type="checkbox" v-model="later" />指定开始时间，默认立即办理</label
        >
        <input v-if="later" type="datetime-local" aria-label="开始时间" v-model="due" />
        <label v-if="!approvalNeeded" class="row"
          ><input type="checkbox" v-model="approval" />提交审批后再执行</label
        >
        <label v-if="approval || approvalNeeded" class="field"
          ><span>申请说明</span
          ><textarea
            v-model="reason"
            rows="2"
            maxlength="240"
            placeholder="由另一位发布人或管理员审批，请勿填写敏感数据。"
          />
        </label>
      </template>
    </div>
    <template #footer
      ><button class="secondary" @click="emit('close')">取消</button
      ><Btn class="primary" :why="why" @click="submit"
        ><CalendarClock v-if="recurring" /><Check v-else />{{
          recurring ? '保存并启用' : c ? '提交本轮任务' : '确认交办'
        }}</Btn
      ></template
    >
  </Modal>
  <Operation
    v-if="toolOpen && tools.length"
    :tools="tools"
    :value="op"
    @change="change"
    @close="toolOpen = false"
  />
</template>
<style scoped>
.file-pick {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  position: relative;
  cursor: pointer;
}
.file-pick input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}
.file-pick:focus-within {
  outline: 3px solid var(--lav);
  outline-offset: 2px;
}
</style>
