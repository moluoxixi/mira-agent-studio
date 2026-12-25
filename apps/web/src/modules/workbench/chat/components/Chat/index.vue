<script setup lang="ts">
import { libraryBindings } from '@mira/domain/knowledge'
import {
  operationChoices,
  lookupPrompt,
  operationConfirmation,
  operationLabel,
  mcpSummary,
} from '../../../../management/business/public'
import { ref, computed, onBeforeUnmount, nextTick, watch } from 'vue'
import {
  ArrowUp,
  ListChecks,
  Square,
  RotateCcw,
  ArrowUpRight,
  ThumbsDown,
  ThumbsUp,
  Copy,
  Cable,
  ShieldCheck,
  RefreshCw,
} from '@lucide/vue'
import type { AgentConfig } from '@mira/contracts/agents'
import RunProgress from '../RunProgress/index.vue'
import type { Activity, ChatRequest } from '@mira/contracts/sessions'
import { Operation } from '../../../../management/business/ui'
import { openChat } from '../../../../../router/navigation'
import { type Agent, liveOf, formatVersion } from '@mira/domain/types'
import { stream } from '../../../../../utils/request/stream'
import { state, team, modelName } from '../../../../../composables/useSession'
import { act, refresh } from '../../../../../composables/useWorkspace'
import { toast, intoClipboard, show, ui, attempt } from '../../../../../composables/useUi'
import { requestExportPolicy } from '../../api'
import { now } from '../../../../../utils/time'
import Avatar from '../../../../../components/Avatar/index.vue'
import Answer from '../Answer/index.vue'
import Evidence from '../Evidence/index.vue'
import type { ResourceFile } from '@mira/contracts/files'
const props = defineProps<{
  mode: 'draft' | 'live'
  agent?: Agent
  config?: AgentConfig
  beforeRun?: () => Promise<Agent | undefined>
  dirty?: boolean
}>()
const conf = computed(
  () =>
    (props.config ||
      (props.mode === 'live' && props.agent ? liveOf(props.agent)?.config : props.agent?.draft))!,
)
const environment = computed(() => {
  const model = state.value.providers.find((item) => item.id === conf.value.model)
  return !model?.ready ? '模型未连接' : model.provider === 'local' ? '本地模型' : '远程模型'
})
const box = ref(''),
  scrollBox = ref<HTMLElement>(),
  field = ref<HTMLTextAreaElement>()
const busy = ref(false),
  thread = ref(''),
  expanded = ref(false),
  selected = ref<ChatRequest['operation']>()
type Exchange = {
  id: string
  activity?: Activity
  started: number
  question: string
  answer: string
  error: string
  sources: string[]
  evidence?: ResourceFile[]
  collaborators?: ResourceFile[]
  skills: string[]
  tokens: number
  ms: number
  rating: string
  stopped: boolean
  copyThread?: string
  copyDenied?: string
  ahead?: number
}
const preview = ref<'stream' | 'complete' | ''>('')
const messages = ref<Exchange[]>([]),
  previous = ref('')
const changed = computed(() => {
  if (!messages.value.length || !props.agent) return false
  const version = props.mode === 'draft' ? props.agent.rev : props.agent.live
  return props.dirty || previous.value !== props.agent.id + ':' + version
})
let controller: AbortController | undefined,
  away = false
const copying = ref(false)
const copyWhy = (row: Exchange) => (copying.value ? '正在核实复制权限，请等待完成' : row.copyDenied || '')
let inspection = 0
async function checkCopies() {
  if (away || !thread.value || document.hidden) return
  const id = team.value.id,
    user = state.value.me.id,
    key = thread.value,
    seq = ++inspection
  let status: { denied: string; runs: string[] }
  try {
    status = await requestExportPolicy({ team: id, op: 'trialStatus', thread: key }, user)
  } catch (e) {
    status = {
      denied:
        e instanceof Error && 'status' in e && e.status === 403
          ? '原会话已失效或权限发生变化，请重新试跑'
          : '复制权限暂时无法核实，请等待自动重试或重新试跑',
      runs: [],
    }
  }
  if (
    away ||
    seq !== inspection ||
    team.value.id !== id ||
    state.value.me.id !== user ||
    thread.value !== key
  )
    return
  for (const row of messages.value) {
    if (!row.copyThread) continue
    row.copyDenied =
      status.denied ||
      (row.copyThread === key && status.runs.includes(row.id) ? '' : '此回答已不在临时会话中，请重新试跑')
  }
}
watch(now, () => void checkCopies())
document.addEventListener('visibilitychange', checkCopies)
async function copy(row: Exchange) {
  if (copyWhy(row) || !row.copyThread) return
  const id = team.value.id,
    user = state.value.me.id
  copying.value = true
  try {
    const result = await attempt(() =>
      requestExportPolicy<{ answer: string }>(
        {
          op: 'copyTrial',
          team: id,
          thread: row.copyThread,
          run: row.id,
        },
        user,
      ),
    )
    if (away || id !== team.value.id || user !== state.value.me.id || !messages.value.includes(row)) return
    if (result) await intoClipboard(result.answer)
    else void checkCopies()
  } finally {
    copying.value = false
  }
}
const tools = computed(() => operationChoices(conf.value, team.value.services, team.value.mcpServers))
const choice = computed(() =>
  tools.value.find((t) => t.service.id === selected.value?.service && t.cap.id === selected.value?.cap),
)
const queryHint = computed(() =>
  lookupPrompt(
    conf.value,
    team.value.services,
    !!choice.value,
    props.mode === 'draft',
    team.value.mcpServers,
  ),
)
const needsReview = computed(
  () =>
    !!(
      (props.mode === 'live' && (team.value.approveTasks || conf.value.approve)) ||
      choice.value?.service.approval ||
      choice.value?.service.type === 'http'
    ),
)
function choose(op?: ChatRequest['operation']) {
  selected.value = op
  expanded.value = false
}
const subtitle = computed(() => (props.mode === 'draft' ? '草稿试跑' : formatVersion(props.agent!.live!)))
const missing = computed(() =>
  needsReview.value
    ? props.mode === 'live'
      ? '团队要求运行审批，请从对话工作台提交'
      : '此操作需要审批，请先移除操作再试跑，发布后可从工作台提交'
    : selected.value && !choice.value
      ? '操作已不可用，请移除或重新选择'
      : !conf.value.name.trim()
        ? '填写 Agent 名称后即可试跑'
        : !conf.value.prompt.trim() && props.mode === 'draft'
          ? '填写角色提示词后即可试跑'
          : queryHint.value || (!box.value.trim() ? '输入消息后即可发送' : ''),
)
function reset() {
  controller?.abort()
  messages.value = []
  previous.value = ''
  thread.value = ''
  box.value = ''
  selected.value = undefined
  expanded.value = false
}
function fill(s: string) {
  box.value = s
  field.value?.focus()
  resize()
}
function resize() {
  nextTick(() => {
    if (field.value) {
      field.value.style.height = 'auto'
      field.value.style.height = Math.min(field.value.scrollHeight, 130) + 'px'
    }
  })
}
function follow(force = false) {
  const el = scrollBox.value
  if (el && (force || el.scrollHeight - el.clientHeight - el.scrollTop < 140))
    nextTick(() => el.scrollTo({ top: el.scrollHeight }))
}
function keydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void send()
  }
}
async function rate(row: Exchange, rating: string) {
  const value = row.rating === rating ? '' : rating
  if (await act({ op: 'rating', id: row.id, rating: value }, '已保存评价')) row.rating = value
}
async function send() {
  if (missing.value || busy.value) return
  const op = selected.value
  if (op && (!choice.value || !confirm(operationConfirmation(choice.value, op.args)))) return
  busy.value = true
  const text = box.value.trim()
  controller = new AbortController()
  const signal = controller.signal
  let row: Exchange | undefined
  try {
    const a = props.beforeRun ? await props.beforeRun() : props.agent
    if (!a || signal.aborted) return
    const rev = props.mode === 'draft' ? a.rev : a.live
    const version = a.id + ':' + rev
    if (previous.value && previous.value !== version) {
      thread.value = ''
      messages.value = []
      toast('配置已变化，已开始新会话')
    }
    previous.value = version
    messages.value.push({
      started: Date.now(),
      question: text,
      id: '',
      answer: '',
      error: '',
      tokens: 0,
      ms: 0,
      skills: [],
      sources: [],
      rating: '',
      stopped: false,
    })
    row = messages.value.at(-1)!
    box.value = ''
    selected.value = undefined
    expanded.value = false
    resize()
    follow(true)
    const current = row
    await stream(
      state.value.me.id,
      {
        team: team.value.id,
        id: a.id,
        rev: rev!,
        text,
        mode: props.mode,
        ...(props.mode === 'draft' && preview.value ? { previewDelivery: preview.value } : {}),
        thread: thread.value,
        operation: op,
        confirmed: !!op,
      },
      signal,
      (event) => {
        if (event.type === 'start') current.id = event.id
        if (event.type === 'phase') {
          current.activity = event
          current.ahead = 0
        }
        if (event.type === 'delegate') current.activity = { phase: 'delegate', at: Date.now() }
        if (event.type === 'queued') current.ahead = event.ahead
        if (event.type === 'context') {
          current.ahead = 0
          current.skills = event.skills
          current.sources = event.sources
          current.evidence = event.evidence
          current.collaborators = event.collaborators
        }
        if (event.type === 'text') current.answer += event.text
        if (event.type === 'done') {
          current.answer = event.text
          current.tokens = event.tokens
          current.ms = event.ms
          thread.value = event.thread || ''
          current.copyThread = event.thread
          current.copyDenied = '正在核实复制权限，请等待完成'
          void checkCopies()
        }
        follow()
      },
    )
  } catch (e) {
    if (row) {
      row.stopped = signal.aborted
      row.error = signal.aborted ? '已停止生成' : e instanceof Error ? e.message : '运行失败'
      if (!signal.aborted) thread.value = ''
    } else if (!signal.aborted) toast('无法保存草稿，请稍后再试', true)
  } finally {
    busy.value = false
    preview.value = ''
    if (!away) {
      follow()
      await refresh().catch(() => {})
    }
  }
}
async function openChecks() {
  const agent = await props.beforeRun?.()
  if (agent && !away) show('checks', { id: agent.id })
}
onBeforeUnmount(() => {
  away = true
  document.removeEventListener('visibilitychange', checkCopies)
  controller?.abort()
})
</script>
<template>
  <section class="chat">
    <header class="chat-head">
      <strong>{{ subtitle }}</strong><span class="small-sep" /><span class="ellipsis">{{
        modelName(conf.model)
      }}</span>
      <div class="push row">
        <Btn
          class="text-btn"
          v-if="beforeRun"
          :why="
            busy || ui.pending
              ? '请等待当前操作结束'
              : !conf.name.trim() || !conf.prompt.trim()
                ? '填好名称和角色提示词后即可测试'
                : ''
          "
          :tip="dirty ? '保存草稿并打开测试集' : '管理和运行测试集'"
          aria-label="测试集"
          @click="openChecks"
          ><ListChecks />测试集</Btn
        >
        <Btn class="ico" tip="新建会话" @click="reset" :why="busy && '请停止生成或等待回答完成后新建会话'"
          ><RotateCcw
        /></Btn>
      </div>
    </header>
    <div v-if="mode === 'draft'" class="preview row wrap">
      <label
        >仅本次试跑
        <select v-if="!busy" v-model="preview" aria-label="试跑回复方式">
          <option value="">跟随草稿 · {{ conf.delivery === 'complete' ? '整段' : '流式' }}</option>
          <option value="stream">流式返回 · SSE</option>
          <option value="complete">整段返回</option>
        </select>
        <span v-else>{{ (preview || conf.delivery) === 'complete' ? '整段返回' : '流式返回 · SSE' }}</span>
      </label>
      <small v-if="preview">不修改草稿</small>
    </div>
    <div ref="scrollBox" class="conversation" aria-live="polite">
      <div v-if="!messages.length" class="welcome">
        <Avatar :icon="conf.icon" :size="70" />
        <h2>{{ conf.name || '未命名 Agent' }}</h2>
        <p>{{ conf.description || '发送一条消息，看看这个助手会怎样回答。' }}</p>
        <button class="starter" @click="fill(conf.starter)" v-if="conf.starter">
          <span>{{ conf.starter }}</span><ArrowUpRight :size="17" />
        </button>
      </div>
      <div class="exchange" v-for="(m, i) of messages" :key="i">
        <div class="question">{{ m.question }}</div>
        <div class="response">
          <Avatar :icon="conf.icon" :size="32" />
          <div class="grow">
            <RunProgress
              v-if="busy && i === messages.length - 1 && !m.error && !m.ms"
              :started="m.started"
              :activity="m.activity"
              :ahead="m.ahead"
            />
            <p v-if="m.answer && m.error" class="hint">回答未完成</p>
            <Answer :text="m.answer" />
            <Evidence :items="m.evidence" />
            <Evidence :items="m.collaborators" peers />
            <div class="context-info" v-if="m.sources.length || m.skills.length">
              {{ [...m.skills, ...m.sources].join(' · ') }}
            </div>
            <div v-if="m.error" class="row wrap muted" :class="{ 'danger-text': !m.stopped }">
              {{ m.error }} <button @click="fill(m.question)" class="text-btn"><RefreshCw />重新填入</button>
            </div>
            <div v-if="m.ms || m.copyThread" class="answer-actions">
              <Btn v-if="m.copyThread" @click="copy(m)" class="ico" tip="复制回答" :why="copyWhy(m)"
                ><Copy
              /></Btn>
              <Btn
                @click="rate(m, 'good')"
                class="ico"
                :class="{ purple: m.rating === 'good' }"
                tip="符合预期"
                ><ThumbsUp
              /></Btn>
              <Btn
                @click="rate(m, 'bad')"
                class="ico"
                :class="{ purple: m.rating === 'bad' }"
                tip="不符合预期"
                ><ThumbsDown
              /></Btn>
              <span class="push hint">{{ (m.ms / 1000).toFixed(1) }} s · {{ m.tokens }} tokens</span>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="chat-input">
      <div class="info" v-if="changed" role="status">
        草稿或版本有变化，上面是之前的回答。再次发送会开启新会话。
      </div>
      <p v-if="queryHint && !busy && !needsReview" class="hint" role="status">{{ queryHint }}</p>
      <div class="op-selector row wrap" v-if="tools.length || selected">
        <Btn
          v-if="tools.length"
          class="text-btn"
          :why="busy && '当前运行结束后可选择操作'"
          @click="expanded = true"
        >
          <Cable />{{
            choice ? operationLabel(choice) : queryHint ? '选择只读 MCP 工具' : '选择 MCP 操作（可选）'
          }}
        </Btn>
        <button v-if="selected" class="text-btn" @click="choose()">移除操作</button>
      </div>
      <Operation
        v-if="expanded"
        :config="conf"
        :value="selected"
        @change="choose"
        @close="expanded = false"
      />
      <div class="info" v-if="needsReview">
        {{
          mode === 'draft'
            ? '此操作需要审批，移除后可以试跑。发布后可在对话工作台提交审批。'
            : '团队要求审批，请在对话工作台开始新任务并提交。'
        }}
        <button v-if="mode === 'live' && agent" class="text-btn" @click="openChat(agent.id)">
          打开对话工作台<ArrowUpRight />
        </button>
      </div>
      <div class="composer" v-if="!needsReview || mode === 'draft'">
        <textarea
          ref="field"
          rows="2"
          maxlength="5000"
          v-model="box"
          placeholder="输入消息，Enter 发送，Shift + Enter 换行"
          aria-label="输入消息"
          @input="resize"
          @keydown="keydown"
        />
        <div class="row">
          <span class="hint" v-if="dirty">试跑前会保存草稿</span>
          <span v-else class="hint">{{
            [
              libraryBindings(conf, team.services).length ? '知识库' : '',
              mcpSummary(conf, team.services, team.mcpServers),
            ]
              .filter(Boolean)
              .join(' · ') || '未绑定外部能力'
          }}</span>
          <div class="push">
            <Btn v-if="busy" class="send" tip="停止生成" @click="controller?.abort()"
              ><Square :size="14" fill="currentColor"
            /></Btn>
            <Btn v-else class="send" aria-label="发送" :why="missing" @click="send"
              ><ArrowUp :size="20"
            /></Btn>
          </div>
        </div>
      </div>
      <div class="chat-tip">
        <ShieldCheck :size="13" /> {{ environment }} · 回答由 AI 生成，重要内容请核实
      </div>
    </div>
  </section>
</template>
<style scoped>
.chat {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: white;
  overflow: hidden;
}
.preview {
  font-size: 12px;
  color: var(--soft);
  padding: 10px 20px;
  border-bottom: 1px solid var(--line);
}
.preview label {
  display: flex;
  gap: 10px;
  align-items: center;
}
.preview select {
  width: auto;
  height: 30px;
  font-size: 12px;
  padding-block: 3px;
}
.chat-head {
  display: flex;
  align-items: center;
  font-size: 13px;
  gap: 11px;
  min-height: 60px;
  padding: 13px 21px;
  color: var(--soft);
  border-bottom: 1px solid var(--line);
}
.chat-head .push,
.chat-head strong {
  flex: none;
}
.chat-head strong {
  font-size: 14px;
  color: var(--ink);
}
.small-sep {
  height: 13px;
  border-left: 1px solid var(--line);
}
.conversation {
  flex: auto;
  display: flex;
  flex-direction: column;
  overflow: auto;
  padding: 24px;
  gap: 24px;
  overscroll-behavior: contain;
}
.welcome {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  margin: auto;
  max-width: 385px;
}
.welcome h2 {
  margin-top: 16px;
  font-size: 20px;
  overflow-wrap: anywhere;
}
.welcome p {
  font-size: 14px;
  color: var(--soft);
  margin: 9px 0 25px;
  overflow-wrap: anywhere;
}
.starter {
  border: 1px solid var(--line);
  border-radius: 11px;
  padding: 12px 15px;
  display: flex;
  text-align: left;
  font-size: 13px;
  line-height: 1.65;
  white-space: normal;
  color: var(--text);
  overflow-wrap: anywhere;
}
.starter:hover {
  border-color: #c3bcff;
  color: var(--purple);
}
.starter svg {
  color: var(--purple);
}
.chat-input {
  padding: 12px 20px;
  display: flex;
  flex-direction: column;
  max-height: 56%;
  overflow: auto;
  flex-shrink: 0;
}
.chat-tip {
  font-size: 11px;
  color: var(--soft);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  margin-top: 10px;
}
.op-selector {
  padding: 2px 0 9px;
}
.chat-input .info {
  margin-bottom: 10px;
}
.composer {
  background: white;
  padding: 12px;
  border-radius: 16px;
  border: 1px solid #dcdde9;
  box-shadow: 0 3px 12px #20225c07;
}
.composer:focus-within {
  border-color: #a69afb;
  box-shadow: 0 0 0 3px #6558f006;
}
.composer textarea {
  padding: 0 2px;
  min-height: 48px;
  resize: none;
  border: none;
  box-shadow: none;
  border-radius: 0;
  font-size: 14px;
}
.composer :deep(.send) {
  display: grid;
  place-items: center;
  height: 32px;
  width: 32px;
  border-radius: 10px;
  background: var(--purple);
  color: white;
}
.composer :deep(.send:hover) {
  background: var(--dark);
}
.exchange {
  display: flex;
  flex-direction: column;
  gap: 19px;
}
.question {
  background: var(--lav);
  color: #312655;
  align-self: flex-end;
  padding: 10px 15px;
  border-radius: 14px 14px 3px 14px;
  max-width: 85%;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.response {
  display: flex;
  gap: 12px;
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.context-info {
  font-size: 12px;
  color: var(--soft);
  margin: 8px 0;
}
.answer-actions {
  display: flex;
  align-items: center;
  margin-top: 8px;
  color: var(--soft);
}
.answer-actions .ico {
  width: 27px;
  height: 27px;
}
.answer-actions svg {
  width: 14px;
  height: 14px;
}
.answer-actions .purple {
  color: var(--purple);
}
@media (max-width: 600px) {
  .conversation {
    padding: 17px;
  }
  .chat-input {
    padding: 10px 13px;
  }
  .chat-head {
    padding: 9px 15px;
    min-height: 48px;
  }
}
</style>
