<script setup lang="ts">
import { save } from '../../actions'
import { staffApi } from '../../client'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { staffConclusions, type CaseDetail, type EmployeeView } from '@mira/domain/staff'
import type { StaffRecipient } from '@mira/contracts/staff'
import { jobLabel } from '@mira/domain/web'
import { dateTime } from '../../../../../utils/time'
import { state, team } from '../../../../../composables/useSession'
import { caseStatus, pending } from '../../presentation'
import Modal from '../../../../../components/Modal/index.vue'
import { Answer } from '../../../chat/ui'
import EmployeeRecipients from '../EmployeeRecipients/index.vue'
const props = defineProps<{
  id: string
  employee: EmployeeView
  contacts: { id: string; name: string }[]
  trial: boolean
}>()
const emit = defineEmits<{ close: []; done: []; open: [id: string] }>()
const item = shallowRef<CaseDetail>(),
  error = ref(''),
  note = ref(''),
  checked = ref(false)
const output = computed(() => item.value?.outputs.at(-1))
const recipients = ref<StaffRecipient[]>([])
function updateRecipients(value: StaffRecipient[]) {
  recipients.value = value
  checked.value = false
}
const conclusion = ref('')
const teamId = team.value.id,
  user = state.value.me.id
let disposed = false,
  reading = false,
  timer = 0
async function load() {
  if (disposed || reading) return
  reading = true
  try {
    const c = await staffApi(teamId, user).detail(props.employee.id, props.id)
    if (disposed) return
    if (
      !item.value ||
      c.rev !== item.value.rev ||
      !!c.outputs.at(-1)?.hidden !== !!output.value?.hidden ||
      JSON.stringify(c.recipients) !== JSON.stringify(item.value.recipients)
    ) {
      checked.value = false
      note.value = ''
      recipients.value = c.recipients?.slice() || []
      conclusion.value = c.conclusion || ''
    }
    item.value = c
    error.value = ''
  } catch (e) {
    item.value = undefined
    error.value = (e as Error).message
  } finally {
    reading = false
  }
}
onMounted(() => {
  void load()
  timer = window.setInterval(() => {
    if (!document.hidden && !pending()) void load()
  }, 2500)
})
onBeforeUnmount(() => {
  disposed = true
  clearInterval(timer)
})
const release = computed(
  () => item.value?.status === 'closed' && recipients.value.some((r) => r.level === 'conclusion'),
)
const mayConfirm = computed(
  () => props.trial && props.employee.status === 'trial' && !item.value?.confirmation,
)
const why = computed(() => {
  const c = item.value
  if (pending()) return pending()
  if (!c) return '请等待事项读取完成，或重新打开核验'
  if (props.trial) {
    if (c.takeover || c.status === 'cancelled') return '已接管或取消的任务不能确认，请重新试岗'
    if (output.value?.hidden) return '旧交付物已封存，请重新交办试岗任务'
    if (!output.value?.answer || !['review', 'closed'].includes(c.status))
      return '请等待本轮成功交付，或打开办理详情处理异常'
    if (!note.value.trim()) return '请填写本次试岗的核验依据'
  } else {
    if (['working', 'cancelled', 'offered'].includes(c.status))
      return '请返回事项列表，选择已结束执行且未取消的岗位工作'
    if (recipients.value.length && (!output.value || output.value.hidden))
      return '依据已封存，请先重新办理。移除全部接收人后仍可撤回交付'
  }
  return checked.value ? '' : '请核对本次交付内容并勾选确认'
})
async function submit() {
  const c = item.value
  if (why.value || !c) return
  const common = { staff: props.employee.id, staffRev: props.employee.rev, id: c.id, rev: c.rev }
  const id = await save(
    props.trial
      ? { ...common, op: 'confirmTrial', job: c.job, note: note.value }
      : {
          ...common,
          op: 'deliver',
          recipients: recipients.value,
          conclusion: release.value ? conclusion.value : undefined,
        },
    props.trial ? '已确认试岗交付物，请管理员核对上岗' : '已更新接收范围',
  )
  if (id) emit('done')
  else await load()
}
</script>

<template>
  <Modal :title="trial ? '试岗交付核验' : '核对交付范围'" :width="620" :exit="() => emit('close')">
    <div v-if="item" class="stack review">
      <div>
        <div class="row wrap">
          <code>{{ employee.code }}</code><strong>{{ employee.name }}</strong>
          <span class="chip push">{{ caseStatus(item) }}</span>
        </div>
        <h3>{{ item.title }}</h3>
        <p class="hint">{{ item.instruction }}</p>
      </div>
      <section v-if="output" class="sheet">
        <div class="row wrap">
          <strong>第 {{ item.outputs.length }} 轮 · {{ output.title }} v{{ output.v }}</strong>
        </div>
        <p v-if="output.hidden" class="hint">交付依据已失效，原结果已封存。</p>
        <p v-else-if="output.error" class="danger-text">{{ output.error }}</p>
        <Answer v-else-if="output.answer" :text="output.answer" />
        <p v-else class="hint">{{ jobLabel[output.status] }}，交付后在这里核验。</p>
        <details v-for="file in output.evidence" :key="file.name">
          <summary>{{ file.name }}</summary>
          <p>{{ file.text }}</p>
        </details>
      </section>
      <button class="text-btn" @click="emit('open', item.id)">查看办理详情与操作记录<ChevronRight /></button>
      <template v-if="trial">
        <p class="info" v-if="item.confirmation">
          {{ item.confirmation.name }} 于 {{ dateTime(item.confirmation.at) }} 确认了本工号的试岗交付。
        </p>
        <label class="field" v-else-if="mayConfirm"
          ><span>核验依据</span
          ><textarea
            v-model="note"
            rows="3"
            maxlength="500"
            placeholder="哪些交付要求已满足？哪些内容仍需人工复核？"
          />
        </label>
      </template>
      <template v-else>
        <EmployeeRecipients
          :model-value="recipients"
          :contacts="contacts"
          @update:model-value="updateRecipients"
        />
        <label v-if="release" class="field"
          ><span>可交付的人工核对结论</span>
          <select v-model="conclusion" @change="checked = false">
            <option value="">暂不发布结论</option>
            <option v-for="v in staffConclusions" :key="v">{{ v }}</option>
          </select>
        </label>
        <p v-else class="hint">结案后，可以在这里单独发布结论。移除接收人并保存可撤回该成员的访问权限。</p>
      </template>
      <label v-if="!trial || mayConfirm" class="row">
        <input type="checkbox" v-model="checked" />{{
          trial ? '我已核对本工号的交付物和岗位能力，确认试岗通过' : '我已核对接收人及本次允许交付的内容'
        }}
      </label>
    </div>
    <div v-else-if="error" class="row wrap">
      <span class="danger-text">{{ error }}</span><button class="text-btn" @click="load">重新读取</button>
    </div>
    <p v-else class="hint">正在核实本次交付…</p>
    <template #footer>
      <button class="secondary" @click="emit('close')">关闭</button>
      <Btn v-if="item && (!trial || mayConfirm)" class="primary" :why="why" @click="submit">{{
        trial ? '确认试岗交付' : '保存交付范围'
      }}</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.review {
  overflow-wrap: anywhere;
}
.review h3 {
  margin: 14px 0 4px;
}
.sheet {
  padding: 16px;
  border-radius: 12px;
  background: var(--muted);
}
.sheet > * + * {
  margin-top: 12px;
}
.review p {
  white-space: pre-wrap;
}
.review .text-btn {
  align-self: flex-start;
}
</style>
