<script setup lang="ts">
import { ref, watch } from 'vue'
import { feedbackReasons } from '@mira/domain/quality'
import { requestQuality } from '../../api'
import { attempt, toast, ui } from '../../../../../composables/useUi'
import { team } from '../../../../../composables/useSession'
import { go } from '../../../../../router/navigation'
import Modal from '../../../../../components/Modal/index.vue'

const props = defineProps<{ runId?: string }>()
const open = ref(false),
  mode = ref('feedback')
const reason = ref('数据错误'),
  suggestion = ref(''),
  share = ref(false),
  question = ref(''),
  answer = ref(''),
  ai = ref(false),
  confirm = ref(false)
const settings = ref<{
  personal: boolean
  reviewer?: string
  model?: string
  rev?: number
  shared: boolean
  ai: boolean
}>()
function clear() {
  settings.value = undefined
  mode.value = 'feedback'
  reason.value = '数据错误'
  suggestion.value = question.value = answer.value = ''
  share.value = ai.value = confirm.value = open.value = false
}
watch([() => props.runId, () => team.value.id], clear)
function viewProgress() {
  clear()
  go('quality/feedback')
}
async function start() {
  clear()
  const runId = props.runId,
    id = team.value.id
  const result = await attempt(() =>
    requestQuality<NonNullable<typeof settings.value>>({ team: id, op: 'recipients', runId }),
  )
  if (result && runId === props.runId && id === team.value.id) {
    settings.value = result
    open.value = true
  }
}
async function send(revoke = false) {
  const data =
    mode.value === 'feedback'
      ? { op: 'feedback', reason: reason.value, suggestion: suggestion.value, share: share.value }
      : {
          op: 'consent',
          revoke,
          rev: settings.value?.rev,
          question: question.value,
          answer: answer.value,
          ai: ai.value,
          confirm: confirm.value,
        }
  if (await attempt(() => requestQuality({ team: team.value.id, runId: props.runId, ...data }))) {
    toast(
      revoke
        ? '已撤销评审授权'
        : mode.value === 'feedback'
          ? '纠错已记录，可在回答质量中查看进度'
          : '已授权所选接收方评审脱敏副本',
    )
    clear()
  }
}
</script>
<template>
  <button v-if="runId" class="text-btn feedback-link" type="button" @click="start">纠错与评审</button>
  <Modal v-if="open && settings" title="纠错与评审" :width="540" :exit="clear">
    <div class="stack">
      <div class="tabs slim" v-if="settings.reviewer || settings.shared">
        <button :class="{ active: mode === 'feedback' }" @click="mode = 'feedback'">反馈问题</button>
        <button :class="{ active: mode === 'consent' }" @click="mode = 'consent'">授权评审</button>
      </div>
      <template v-if="mode === 'feedback'">
        <label class="field"
          ><span>纠错原因</span
          ><select v-model="reason">
            <option v-for="r in feedbackReasons" :key="r">{{ r }}</option>
          </select></label
        >
        <p v-if="settings.personal" class="info">
          委托内容仅本人可见。这里只记录问题分类，不附带原文或转交他人。
        </p>
        <template v-else>
          <label class="field"
            ><span>建议答案（选填）</span
            ><textarea
              v-model="suggestion"
              rows="4"
              maxlength="500"
              placeholder="请用虚构名称和编号，不要粘贴原始记录或凭据。"
            />
          </label>
          <label class="row"
            ><input
              type="checkbox"
              v-model="share"
            />允许负责人、管理员及指定核实人查看脱敏建议，并在确认后编写回归题</label
          >
          <p class="hint">未勾选时只提交问题分类，建议仅自己可见。不会发送对话原文、文件或修改知识库。</p>
        </template>
      </template>
      <template v-else>
        <p class="info">
          复核人
          {{ settings.reviewer }} 只会看到下方填写的两段内容。请重新描述问题并移除真实姓名、金额、凭据等信息。
        </p>
        <label class="field"
          ><span>脱敏问题</span><textarea v-model="question" rows="2" maxlength="1200" />
        </label>
        <label class="field"
          ><span>脱敏回答</span><textarea v-model="answer" rows="4" maxlength="2400" />
        </label>
        <label v-if="settings.model" class="row"
          ><input v-model="ai" type="checkbox" />同时允许本机模型 {{ settings.model }} 进行 AI 辅助评审</label
        >
        <label class="row"
          ><input v-model="confirm" type="checkbox" />已核对接收人和内容，仅用于本次质量评审</label
        >
        <p class="hint" v-if="settings.shared">
          已有授权{{ settings.ai ? '（含 AI 评审）' : '（仅人工）' }}。重新授权会替换先前的副本。
        </p>
      </template>
    </div>
    <template #footer>
      <button class="text-btn" @click="viewProgress">查看进度</button>
      <Btn
        v-if="mode === 'consent' && settings.shared"
        class="secondary"
        :why="ui.pending ? '正在处理，请完成后再撤销' : ''"
        @click="send(true)"
        >撤销授权</Btn
      >
      <Btn
        class="primary"
        :why="
          ui.pending
            ? '正在处理，请稍候'
            : mode === 'consent' && (!question.trim() || !answer.trim() || !confirm)
              ? '请填写脱敏问题和回答，并勾选确认'
              : ''
        "
        @click="send()"
        >{{ mode === 'feedback' ? '提交纠错' : '确认授权' }}</Btn
      >
    </template>
  </Modal>
</template>
<style scoped>
.feedback-link {
  font-size: 12px;
  white-space: nowrap;
}
</style>
