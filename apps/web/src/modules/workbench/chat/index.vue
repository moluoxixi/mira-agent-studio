<script setup lang="ts">
import { operationConfirmation } from '../../management/business/public'
import type { JobSubmission } from '@mira/contracts/jobs'
type Submission = Omit<JobSubmission, 'team' | 'op'> & { op: 'send' | 'a2a' }

import { useWork, scheduleReason } from '../tasks/public'
import { computed, nextTick, ref, watch, onBeforeUnmount } from 'vue'
import {
  Plus,
  Pin,
  PanelLeft,
  Clock3,
  Download,
  Trash2,
  PencilLine,
  ChevronRight,
  Archive,
  Ellipsis,
} from '@lucide/vue'
import { liveOf } from '@mira/domain/types'
import type { ChatRequest } from '@mira/contracts/sessions'
import { pendingJob, type WorkItem } from '@mira/domain/web'
import type { ResourceFile } from '@mira/contracts/files'
import { state, team, modelName } from '../../../composables/useSession'
import { current, go, openChat } from '../../../router/navigation'
import { dateTime } from '../../../utils/time'
import { intoClipboard, ui, attempt, toast } from '../../../composables/useUi'
import { requestJobs } from './api'
import { online } from '../agent/public'
import { download, downloadFile } from '../../../utils/files/download'
import Composer from './components/Composer/index.vue'
import { JobTimeline, JobStatus } from '../tasks/ui'
import Modal from '../../../components/Modal/index.vue'
import Empty from '../../../components/Empty/index.vue'
import Avatar from '../../../components/Avatar/index.vue'
import Popover from '../../../components/Popover/index.vue'
import { Operation } from '../../management/business/ui'
import HistoryShelf from './components/HistoryShelf/index.vue'
import Exchange from './components/Exchange/index.vue'
import ScheduleDialog from './components/ScheduleDialog/index.vue'
import Deliverables from './components/Deliverables/index.vue'
import { attachmentLimit } from '../../../composables/useAttachments'
import { useDraft } from './composables/useDraft'

const parts = current.value.split('/'),
  session = parts[3] || ''
const replaces = ref(parts[4] || '')
const filter = ref('')
const { view, ready, busy, error, action, load, connection, eventHead } = useWork(session, filter)
// Keep the selected recipient stable when a teammate publishes another Agent.
const agentId = parts[1] || online.value[0]?.id
const agent = computed(() => (agentId ? online.value.find((a) => a.id === agentId) : online.value[0]))
const live = computed(() => agent.value && liveOf(agent.value))
const config = computed(() => live.value?.config)
const conversation = computed(() =>
  view.value.conversations.find((c) => c.id === session && c.agent === agent.value?.id),
)
const folder = ref(false),
  modal = ref(''),
  title = ref(''),
  scroller = ref<HTMLDivElement>(),
  composer = ref<InstanceType<typeof Composer>>()
const tail = computed(() => view.value.items.at(-1))
const a2a = computed(() => tail.value?.via === 'a2a')
const pending = computed(
  () => tail.value && (pendingJob(tail.value.status) || tail.value.status === 'paused'),
)

const draft = useDraft(config, ready, busy, replaces)
const {
  prompt,
  files,
  reading,
  operation,
  schedule,
  approval,
  reason,
  selected,
  requiredApproval,
  review,
  why,
  nonce,
  reset,
} = draft
const preview = ref<ResourceFile>()
const savedFile = ref<{ id: string; index: number }>()
const savedJob = computed(() => view.value.items.find((j) => j.id === savedFile.value?.id && !j.withheld))
const exportWhy = computed(() =>
  view.value.items.some((j) => j.withheld)
    ? '对话含已撤权资料，请仅下载仍获准的单条回答'
    : view.value.items.find((j) => j.answerDenied)?.answerDenied,
)
async function exportPart<T>(request: Record<string, unknown>) {
  const id = team.value.id
  const who = state.value.me.id
  const result = await attempt(() => requestJobs<T>({ team: id, op: 'export', ...request }, who))
  if (!mounted || team.value.id !== id || state.value.me.id !== who) return
  if (!result) void load()
  return result
}
async function saveOriginal() {
  const selected = savedFile.value
  if (!selected) return
  await downloadFile(
    'original',
    { kind: 'attachment', ...selected },
    () => mounted && selected === savedFile.value && modal.value === 'preview',
  )
}
async function saveAttachment() {
  const selected = savedFile.value
  if (!selected) return
  const data = await exportPart<ResourceFile>({
    kind: 'attachment',
    ...selected,
  })
  if (data && savedFile.value === selected && modal.value === 'preview')
    download(data.name + '.txt', data.text)
}
const reuseReason = computed(() => {
  const file = preview.value
  if (!file) return '请重新打开附件'
  if (!conversation.value?.current || conversation.value.count >= 100)
    return '本对话已只读，请下载文字后在新对话中添加'
  if (reading.value || busy.value) return '当前操作结束后可添加'
  if (files.value.some((f) => f.name === file.name && f.text === file.text))
    return '已添加到本轮，移除后可以重新添加'
  return attachmentLimit(files.value, [file])
})
function reuse() {
  if (!preview.value || reuseReason.value) return
  files.value.push(preview.value)
  modal.value = ''
  nextTick(() => composer.value?.focus())
}
function inspectFile(f: ResourceFile, saved?: { id: string; index: number }) {
  savedFile.value = saved
  preview.value = f
  modal.value = 'preview'
}
const selectedJobId = ref('')
const currentJob = computed(() => view.value.items.find((j) => j.id === selectedJobId.value && !j.withheld))
const unavailable = computed(() => !config.value || !!(ready.value && session && !conversation.value))
const results = computed(() => view.value.items.filter((j) => j.status === 'done' && !j.withheld))
let mounted = true
watch([unavailable, currentJob], ([lost, item]) => {
  if (lost || (modal.value === 'trace' && !item)) {
    modal.value = ''
    selectedJobId.value = ''
  }
  if (lost) {
    preview.value = undefined
    savedFile.value = undefined
    title.value = ''
    folder.value = false
  }
})
watch(
  () => view.value.items,
  (items) => {
    if (modal.value === 'preview' && savedFile.value && preview.value) {
      const file = preview.value
      if (
        !items.some((j) => {
          const f = j.files[savedFile.value!.index]
          return !j.withheld && j.id === savedFile.value!.id && f?.name === file.name && f.text === file.text
        })
      ) {
        modal.value = ''
        preview.value = undefined
      }
    }
  },
)
onBeforeUnmount(() => {
  mounted = false
  ui.dirty = false
})
function scroll(force = false) {
  const e = scroller.value
  if (!e || (!force && e.scrollHeight - e.scrollTop - e.clientHeight > 150)) return
  nextTick(() => e.scrollTo({ top: e.scrollHeight }))
}
watch(
  [
    () => view.value.items.length,
    () => tail.value?.status,
    () => tail.value?.answer.length,
    () => tail.value?.operationResult?.id,
  ] as const,
  ([, , , receipt], old) => {
    const first = !old?.[0]
    // Follow a new receipt before a long model answer pushes it off screen.
    // Do not move the reader away from an earlier turn.
    const before = scroller.value
    const follow = first || !before || before.scrollHeight - before.scrollTop - before.clientHeight <= 150
    nextTick(() => {
      const e = scroller.value
      if (receipt && receipt !== old?.[3] && e) {
        if (!follow) return
        const card = e.querySelector('.exchange:last-child [data-operation-result]')
        if (card) {
          e.scrollTo({
            top: e.scrollTop + card.getBoundingClientRect().top - e.getBoundingClientRect().top - 12,
          })
          return
        }
      }
      scroll(first)
    })
  },
)
function start(id = agent.value?.id) {
  folder.value = false
  if (!id) return
  if ((!parts[1] || parts[1] === id) && !session && id === agent.value?.id) {
    if (ui.dirty && !confirm('开始新对话会清空当前未发送的内容，继续吗？')) return
    reset()
    composer.value?.focus()
    return
  }
  openChat(id)
}
function choose(e: Event) {
  const select = e.target as HTMLSelectElement
  const id = select.value
  select.value = agent.value?.id || ''
  start(id)
}

function openPlan() {
  modal.value = 'plan'
}
function savePlan(time: string, approve: boolean, note: string) {
  schedule.value = time
  approval.value = approve
  reason.value = note
  modal.value = ''
}
function chooseOperation(value?: ChatRequest['operation']) {
  operation.value = value
  modal.value = ''
}
async function send() {
  if (why.value || pending.value || !agent.value || !live.value) return
  const expired = scheduleReason(schedule.value, Date.now(), true)
  if (expired) {
    toast(expired, true)
    openPlan()
    return
  }
  if (
    operation.value &&
    (!selected.value || !window.confirm(operationConfirmation(selected.value, operation.value.args)))
  )
    return
  const submitted = nonce.value,
    recipient = agent.value.id
  const result = await action({
    op: a2a.value ? 'a2a' : 'send',
    agent: recipient,
    v: live.value.v,
    session,
    text: prompt.value,
    files: files.value,
    nonce: submitted,
    replaces: replaces.value || undefined,
    confirmCorrection: !!replaces.value && !!operation.value,
    operation: operation.value,
    confirmed: !!operation.value,
    due: schedule.value ? Date.parse(schedule.value) : undefined,
    approval: review.value,
    reason: reason.value,
  } satisfies Submission)
  // The task is already in history. Only its original draft may take the
  // user into the returned conversation, even on the same route.
  if (!result || !mounted || submitted !== nonce.value) return
  const nextSession = session || (typeof result === 'object' && 'session' in result && result.session)
  if (typeof nextSession !== 'string' || !nextSession) {
    toast('未收到会话标识，请先在任务中心核对', true)
    return
  }
  reset()
  ui.dirty = false
  if (!session) {
    go('chat/' + recipient + '/' + team.value.id + '/' + nextSession, true)
    return
  }
  scroll(true)
}
function useStarter() {
  prompt.value = config.value?.starter || ''
  composer.value?.focus()
}
async function exportSession() {
  await downloadFile('export', { kind: 'session', session, format: 'md' }, () => mounted)
}
function rename() {
  title.value = conversation.value?.title || ''
  modal.value = 'rename'
}
async function saveName() {
  if (await action({ op: 'rename', session, title: title.value }, '已修改标题')) modal.value = ''
}
async function remove() {
  if (await action({ op: 'delete', session }, '已删除对话'))
    go('chat/' + agent.value?.id + '/' + team.value.id, true)
}
function detail(j: WorkItem) {
  if (j.withheld) return
  selectedJobId.value = j.id
  modal.value = 'trace'
}
async function cancel() {
  if (tail.value?.operation && !confirm('已执行的 MCP 操作不会自动撤回。仍要停止吗？')) return
  await action({ op: 'cancel', id: tail.value?.id }, '任务已取消')
}
async function saveFile(j: WorkItem, format = 'md') {
  if (format === 'copy') {
    const current = await exportPart<{ answer: string }>({
      kind: 'answer',
      id: j.id,
      copy: true,
    })
    if (current) await intoClipboard(current.answer)
    return
  }
  await downloadFile('export', { kind: 'answer', id: j.id, format }, () => mounted)
}
function downloadAll() {
  if (!results.value.length) {
    toast('完成一轮对话后即可导出')
    return
  }
  exportSession()
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>对话工作台</h1>
      <p>选择已发布的 Agent，继续上次的工作。</p>
    </div>
    <div class="row wrap">
      <button class="secondary library-button" @click="folder = true"><PanelLeft />历史对话</button>
      <button class="secondary" @click="go('tasks')"><Clock3 />任务中心</button>
      <Btn class="primary" :why="!online.length ? '请先发布 Agent 或申请使用权限' : ''" @click="start()"
        ><Plus />新对话</Btn
      >
    </div>
  </header>
  <div v-if="error" class="row info warn">
    {{ error }}<button class="text-btn" @click="load">重新加载</button>
  </div>
  <div class="workspace" :class="{ folder }">
    <HistoryShelf
      v-model:filter="filter"
      :conversations="view.conversations"
      :session="session"
      :ready="ready"
      @close="folder = false"
    />
    <Empty v-if="!online.length" title="没有可用的 Agent" detail="请先发布 Agent 或向管理员申请权限。"
      ><button class="secondary" @click="go('agents')">查看 Agent 中心</button></Empty
    >
    <Empty
      v-else-if="!config || !agent || !live || unavailable"
      title="此对话或 Agent 不可用"
      detail="请确认团队、成员权限和发布状态。"
      ><button class="secondary" @click="go('chat')">新建对话</button></Empty
    >
    <div class="room" v-else>
      <div class="room-top row">
        <Avatar :icon="config.icon" :size="34" />
        <div class="grow">
          <select class="agent-select" aria-label="选择对话 Agent" :value="agent.id" @change="choose">
            <option v-for="a in online" :value="a.id">
              {{ liveOf(a)!.config.name }}
            </option>
          </select>
          <p class="hint ellipsis">
            {{
              conversation
                ? 'v' + conversation.v + ' · ' + conversation.title
                : 'v' +
                  live.v +
                  ' · ' +
                  (config.delivery === 'complete' ? '整段返回' : '流式返回') +
                  ' · ' +
                  modelName(config.model)
            }}
          </p>
        </div>
        <Btn class="ico" tip="本次对话的交付物" v-if="session" @click="modal = 'results'"><Archive /></Btn>
        <Popover v-if="conversation">
          <template #trigger
            ><button class="ico" aria-label="对话操作"><Ellipsis /></button
          ></template>
          <button @click="rename"><PencilLine />重命名</button>
          <button @click="action({ op: 'pin', session })">
            <Pin />{{ conversation.pinned ? '取消置顶' : '置顶对话' }}
          </button>
          <Btn :why="exportWhy" @click="exportSession"><Download />导出对话</Btn>
          <button class="danger-text" @click="modal = 'delete'"><Trash2 />删除对话</button>
        </Popover>
      </div>
      <div class="room-scroll" ref="scroller">
        <div class="room-welcome" v-if="!session">
          <Avatar :icon="config.icon" :size="70" />
          <h2>{{ config.name }}</h2>
          <p>{{ config.description || '告诉我你想完成的任务。' }}</p>
          <button class="suggestion" v-if="config.starter" @click="useStarter">
            {{ config.starter }}<ChevronRight :size="16" />
          </button>
          <p v-if="config.links?.length" class="hint">
            已连接 {{ config.links.length }} 个协作助手，运行进度中可查看分工。
          </p>
        </div>
        <div v-else class="transcript">
          <Exchange
            v-for="j in view.items"
            :key="j.id"
            :j="j"
            :busy="busy"
            :controls="j.id === tail?.id && !!conversation?.current"
            :connection="j.id === tail?.id ? connection : undefined"
            @inspect="inspectFile"
            @changed="load"
            @detail="detail"
            @save="saveFile"
            @retry="action({ op: 'retry', id: $event })"
          />
        </div>
      </div>
      <div class="input-zone">
        <div v-if="conversation && (!conversation.current || conversation.count >= 100)" class="info">
          {{ conversation.current ? '本次对话已达 100 轮上限。' : '配置或授权已变化，历史对话仅供查看。' }}
          <button class="text-btn" @click="start()">新建对话</button>
        </div>
        <Composer
          ref="composer"
          v-else
          :draft="draft"
          :agent="agent.id"
          :a2a="a2a"
          :pending="pending"
          @inspect="inspectFile"
          @plan="openPlan"
          @operation="modal = 'op'"
          @send="send"
          @cancel="cancel"
        />
      </div>
    </div>
  </div>
  <Operation
    v-if="modal === 'op' && config"
    :config="config"
    :value="operation"
    @change="chooseOperation"
    @close="modal = ''"
  />

  <ScheduleDialog
    v-else-if="modal === 'plan'"
    :time="schedule"
    :approval="approval"
    :reason="reason"
    :required-approval="requiredApproval"
    @cancel="modal = ''"
    @save="savePlan"
  />
  <Modal
    v-else-if="modal && modal !== 'op'"
    :title="
      (
        {
          rename: '重命名对话',
          delete: '删除对话',
          results: '对话交付物',
          preview: '附件文字预览',
          trace: '任务进度',
        } as Record<string, string>
      )[modal]!
    "
    :exit="() => (modal = '')"
  >
    <label v-if="modal === 'rename'" class="field"
      ><span>对话标题</span><input maxlength="64" v-model="title" @keydown.enter="saveName"
    /></label>
    <p v-if="modal === 'delete'">
      这会删除本次对话、附件和全部结果。团队仍保留用量和运行记录。该操作无法恢复。
    </p>
    <div class="stack" v-if="modal === 'preview' && preview">
      <div>
        <strong>{{ preview.name }}</strong>
        <p class="hint">
          {{ preview.text.length }} 字 ·
          {{ savedFile ? '如需针对原文追问，可将它加入本轮。' : '发送前请核对时间、数值和敏感信息。' }}
        </p>
      </div>
      <p class="info" v-if="/\.xlsx$/i.test(preview.name)">
        Excel 只读取可见工作表中的值和已有的公式计算结果，未保存结果的公式会留空。
      </p>
      <pre class="preview-text">{{ preview.text }}</pre>
    </div>

    <Deliverables v-if="modal === 'results'" :results="results" @save="saveFile" />
    <div class="stack" v-if="modal === 'trace' && currentJob">
      <div class="row">
        <JobStatus :job="currentJob" /><strong>{{ currentJob.name }} · v{{ currentJob.v }}</strong>
      </div>
      <p class="hint" v-if="currentJob.skills.length">Skills · {{ currentJob.skills.join('、') }}</p>
      <JobTimeline :job="currentJob" :head="currentJob.id === tail?.id ? eventHead : undefined" />
      <details v-if="currentJob.history.length">
        <summary>查看操作说明</summary>
        <ul class="history-steps">
          <li v-for="e in currentJob.history">
            {{ e.text }}<small>{{ dateTime(e.at) }} {{ e.runId }}</small>
          </li>
        </ul>
      </details>
    </div>
    <template #footer>
      <button class="secondary" @click="modal = ''">关闭</button>
      <template v-if="modal === 'preview' && preview">
        <Btn
          v-if="savedFile && preview.original"
          class="secondary"
          :why="savedJob?.attachmentDenied"
          @click="saveOriginal"
          >下载原件</Btn
        >
        <Btn v-if="savedFile" class="secondary" :why="savedJob?.attachmentDenied" @click="saveAttachment"
          >下载文字</Btn
        >
        <Btn v-if="savedFile" class="primary" :why="reuseReason" @click="reuse">复用文字</Btn>
      </template>
      <Btn
        v-if="modal === 'rename'"
        class="primary"
        :why="!title.trim() ? '请填写标题' : ''"
        @click="saveName"
        >保存</Btn
      >
      <Btn
        v-if="modal === 'delete'"
        class="primary"
        :why="pending ? '请先停止未完成的任务' : ''"
        @click="remove"
        >确认删除</Btn
      >
      <Btn v-if="modal === 'results' && results.length" class="primary" :why="exportWhy" @click="downloadAll">
        <Download />导出完整对话
      </Btn>
      <button
        v-if="modal === 'trace' && currentJob"
        class="primary"
        @click="go('tasks/item/' + currentJob.id)"
      >
        查看任务中心
      </button>
    </template>
  </Modal>
</template>
<style scoped>
.workspace {
  border: 1px solid var(--line);
  border-radius: 18px;
  height: calc(100dvh - clamp(30px, 3vw, 48px) - 118px);
  min-height: 560px;
  display: grid;
  grid-template-columns: minmax(210px, 24%) minmax(0, 1fr);
  overflow: hidden;
}
.room {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.room-top {
  padding: 15px 22px;
  border-bottom: 1px solid var(--line);
}
.agent-select {
  width: auto;
  display: block;
  max-width: 100%;
  border: 0;
  min-height: 0;
  height: 25px;
  background-color: transparent;
  font-weight: 600;
  font-size: 15px;
  padding-left: 0;
}
.room-scroll {
  overflow-y: auto;
  min-height: 140px;
  flex: 1;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.room-welcome {
  min-height: 100%;
  margin: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  flex-direction: column;
  gap: 12px;
  max-width: 510px;
  padding: 24px;
}
.room-welcome h2 {
  font-size: 22px;
  margin-top: 6px;
}
.room-welcome p {
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.suggestion {
  border: 1px solid #e7e4f8;
  color: #5f4bac;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: left;
  background: #faf9ff;
  padding: 11px 15px;
  border-radius: 12px;
  font-size: 13px;
  margin-top: 14px;
  gap: 9px;
}
.suggestion:hover {
  border-color: #bfb5f2;
}
.input-zone,
.transcript {
  max-width: 900px;
  width: 100%;
  padding: 24px clamp(18px, 3vw, 56px);
  margin: auto;
}
.input-zone {
  padding-block: 12px 13px;
  overflow-y: auto;
  max-height: calc(100% - 220px);
}
details summary {
  cursor: pointer;
  color: var(--dark);
  font-size: 13px;
  margin-bottom: 12px;
}
.library-button {
  display: none;
}
@media (max-width: 1050px) {
  .workspace {
    grid-template-columns: minmax(0, 1fr);
    position: relative;
  }
  .shelf {
    display: none;
  }
  .folder .shelf {
    display: flex;
    position: absolute;
    inset: 0;
    z-index: 3;
    background: #fafbfe;
    border: 0;
  }
  .library-button {
    display: inline-flex;
  }
}
@media (max-width: 820px) {
  .workspace {
    height: calc(100dvh - 198px);
    min-height: 540px;
  }
}
@media (max-width: 680px) {
  .web-header > div.row {
    gap: 7px;
  }
  .web-header button,
  .web-header :deep(.btn-holder button) {
    font-size: 12px;
    padding: 0 9px;
    min-height: 34px;
  }
  .workspace {
    min-height: 400px;
    height: calc(100dvh - 240px);
  }
  .room-top {
    padding: 11px 14px;
  }
  .input-zone,
  .transcript {
    padding: 12px;
  }
  .room-welcome {
    padding: 20px 16px;
    gap: 9px;
  }
  .room-welcome :deep(.mascot) {
    width: 55px;
    height: 55px;
  }
  .suggestion {
    margin-top: 4px;
  }
}
@media (max-width: 680px) and (max-height: 740px) {
  .web-header p {
    display: none;
  }
  .workspace {
    height: calc(100dvh - 196px);
    min-height: 380px;
  }
  .room-scroll {
    min-height: 100px;
  }
  .input-zone {
    max-height: calc(100% - 176px);
  }
}
</style>
