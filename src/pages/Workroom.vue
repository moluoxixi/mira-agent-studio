<script setup lang="ts">
import { computed, nextTick, ref, watch, onBeforeUnmount } from 'vue'
import {
  Plus,
  Search,
  Pin,
  PanelLeft,
  Paperclip,
  ArrowUp,
  CalendarClock,
  Clock3,
  Cable,
  Copy,
  Download,
  FileText,
  Trash2,
  X,
  PencilLine,
  ThumbsUp,
  ThumbsDown,
  Square,
  LoaderCircle,
  MessagesSquare,
  ChevronRight,
  Archive,
  Ellipsis,
  Table2,
  Sheet,
  CheckCircle2,
  RefreshCw,
} from '@lucide/vue'
import { liveOf, type ChatRequest } from '../../shared/types'
import { canResumeOperation, progressLabel } from '../../shared/business'
import { retryBlock } from '../../shared/execution'
import { jobLabel, pendingJob, type WorkItem, type ResourceFile } from '../../shared/web'
import {
  state,
  team,
  current,
  go,
  dateTime,
  ago,
  intoClipboard,
  api,
  ui,
  attempt,
  toast,
  act,
  modelName,
} from '../studio'
import {
  useWork,
  online,
  openChat,
  extractFile,
  acceptFiles,
  download,
  tableData,
  downloadFile,
  dateInput,
} from '../web'
import { hasOriginal } from '../file-transfer'
import VerificationPanel from '../components/VerificationPanel.vue'
import PolicyDocEvidence from '../components/PolicyDocEvidence.vue'
import QualityFeedback from '../components/QualityFeedback.vue'
import JobSteps from '../components/JobSteps.vue'
import { modeNames } from '../../shared/execution'
import Modal from '../components/Modal.vue'
import Empty from '../components/Empty.vue'
import Answer from '../components/Answer.vue'
import Evidence from '../components/Evidence.vue'
import Avatar from '../components/Avatar.vue'
import Popover from '../components/Popover.vue'
import Operation from '../components/Operation.vue'

const parts = current.value.split('/'),
  session = parts[3] || ''
const replaces = ref(parts[4] || '')
const filter = ref('')
const { view, ready, busy, error, action, load } = useWork(session, filter)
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
  composer = ref<HTMLTextAreaElement>()
const histories = computed(() =>
  view.value.conversations.filter(
    (c) =>
      c.match?.toLowerCase().includes(filter.value.trim().toLowerCase()) ||
      (c.name + ' ' + c.title).toLowerCase().includes(filter.value.trim().toLowerCase()),
  ),
)
const tail = computed(() => view.value.items.at(-1))
const a2a = computed(() => tail.value?.via === 'a2a')
const pending = computed(
  () => tail.value && (pendingJob(tail.value.status) || tail.value.status === 'paused'),
)
const prompt = ref(''),
  files = ref<ResourceFile[]>([]),
  upload = ref<HTMLInputElement>(),
  reading = ref(false)
const operation = ref<ChatRequest['operation']>(),
  schedule = ref(''),
  approval = ref(false),
  reason = ref(''),
  workingTime = ref(''),
  workingReason = ref(''),
  workingApproval = ref(false)
const operations = computed(
  () =>
    config.value?.services.flatMap((link) => {
      const service = team.value.services.find((s) => s.id === link.id && s.enabled)
      if (!service) return []
      return service.capabilities
        .filter((c) => c.kind === 'tool' && service.allowed.includes(c.id) && link.caps.includes(c.id))
        .map((cap) => ({ service, cap }))
    }) || [],
)
const selected = computed(() =>
  operations.value.find(
    (o) => o.service.id === operation.value?.service && o.cap.id === operation.value?.cap,
  ),
)
const requiredApproval = computed(
  () =>
    !!(
      !!replaces.value ||
      team.value.approveTasks ||
      config.value?.approve ||
      selected.value?.service.approval ||
      selected.value?.service.type === 'http'
    ),
)
const review = computed(() => requiredApproval.value || approval.value)
const why = computed(() =>
  !ready.value
    ? '正在加载对话，请稍候'
    : busy.value
      ? '正在提交，请稍候'
      : reading.value
        ? '正在读取附件，请稍候'
        : !config.value
          ? '请先选择可用的 Agent'
          : replaces.value && !operation.value
            ? '请先指定补救操作并确认参数'
            : operation.value && !selected.value
              ? '操作已不可用，请移除或重新选择'
              : !prompt.value.trim()
                ? '输入问题后即可发送'
                : schedule.value && Date.parse(schedule.value) <= Date.now()
                  ? '请重新选择未来的执行时间'
                  : '',
)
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
  const result = await attempt(() => api<T>('jobs', { team: id, op: 'export', ...request }, who))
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
  const data = await exportPart<ResourceFile>({ kind: 'attachment', ...selected })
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
  if (files.value.length >= 4) return '每轮最多 4 份，请移除其他附件'
  if (files.value.reduce((n, f) => n + f.text.length, file.text.length) > 120000)
    return '合计上限为 12 万字，请移除其他附件'
  return ''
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
const selectedJob = ref<WorkItem>()
const currentJob = computed(() => view.value.items.find((j) => j.id === selectedJob.value?.id))
const results = computed(() => view.value.items.filter((j) => j.status === 'done' && !j.withheld))
const nonce = ref(crypto.randomUUID())
let mounted = true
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
watch(
  [prompt, files, operation, schedule, approval, reason],
  () => {
    ui.dirty = !!(prompt.value || files.value.length || operation.value || schedule.value || approval.value)
    nonce.value = crypto.randomUUID()
  },
  { deep: true },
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
  () => [view.value.items.length, tail.value?.status, tail.value?.answer.length].join(':'),
  (_, old) => {
    nextTick(() => scroll(!old || old.startsWith('0:')))
  },
)
function start(id = agent.value?.id) {
  folder.value = false
  if (!id) return
  if ((!parts[1] || parts[1] === id) && !session && id === agent.value?.id) {
    if (ui.dirty && !confirm('开始新对话会清空当前未发送的内容，继续吗？')) return
    prompt.value = ''
    files.value = []
    operation.value = undefined
    clearPlan()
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
  workingTime.value = schedule.value
  workingApproval.value = approval.value
  workingReason.value = reason.value
  modal.value = 'plan'
}
function savePlan() {
  schedule.value = workingTime.value
  approval.value = workingApproval.value
  reason.value = workingReason.value
  modal.value = ''
}
function clearPlan() {
  schedule.value = ''
  approval.value = false
  reason.value = ''
}
function chooseOperation(value?: ChatRequest['operation']) {
  operation.value = value
  modal.value = ''
}
async function addFiles() {
  const list = [...(upload.value?.files || [])]
  upload.value!.value = ''
  reading.value = true
  await attempt(async () => {
    if (files.value.length + list.length > 4) throw Error('每轮最多添加 4 份附件')
    const result: ResourceFile[] = []
    for (const f of list) result.push(await extractFile(f))
    if ([...files.value, ...result].reduce((sum, f) => sum + f.text.length, 0) > 120000)
      throw Error('附件合计不超过 12 万字')
    files.value.push(...result)
  })
  reading.value = false
}
async function send() {
  if (why.value || pending.value || !agent.value || !live.value) return
  if (
    operation.value &&
    !window.confirm(
      '确认本次执行「' +
        selected.value?.service.name +
        ' / ' +
        selected.value?.cap.name +
        '」？\n' +
        JSON.stringify(operation.value.args) +
        '\n可能修改外部系统。取消或超时不保证撤回已执行的操作。',
    )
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
  })
  if (!result || !mounted) return
  if (submitted === nonce.value) {
    prompt.value = ''
    files.value = []
    operation.value = undefined
    clearPlan()
    ui.dirty = false
  }
  if (!session) {
    go('chat/' + recipient + '/' + team.value.id + '/' + result.session, true)
    return
  }
  scroll(true)
}
function enter(e: KeyboardEvent) {
  if (!e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send()
  }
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
  selectedJob.value = j
  modal.value = 'trace'
}
async function cancel() {
  if (tail.value?.operation && !confirm('已执行的 MCP 操作不会自动撤回。仍要停止吗？')) return
  await action({ op: 'cancel', id: tail.value?.id }, '任务已取消')
}
const rating = (j: WorkItem) => {
  const r = state.value.runs.find((r) => r.id === j.runId)
  return r ? r.rating : j.rating
}
async function rate(j: WorkItem, v: 'good' | 'bad') {
  if (await act({ op: 'rating', id: j.runId, rating: rating(j) === v ? '' : v }, '已保存评价')) await load()
}
async function saveFile(j: WorkItem, format = 'md') {
  if (format === 'copy') {
    const current = await exportPart<{ answer: string }>({ kind: 'answer', id: j.id, copy: true })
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
    <div class="shelf">
      <div class="row">
        <strong class="grow">我的对话</strong><span class="hint">{{ view.conversations.length }}</span
        ><button class="ico library-button" @click="folder = false" aria-label="收起历史"><X /></button>
      </div>
      <label class="search"
        ><Search /><input
          v-model="filter"
          placeholder="搜索标题、内容或 Agent"
          maxlength="100"
          aria-label="搜索历史"
      /></label>
      <div class="web-options">
        <button
          v-for="c in histories"
          :class="{ selected: c.id === session }"
          :key="c.id"
          @click="openChat(c.agent, c.id)"
          :title="c.match || c.title"
        >
          <span class="row"
            ><Pin v-if="c.pinned" :size="12" /><strong class="ellipsis grow">{{ c.title }}</strong></span
          >
          <span v-if="filter.trim() && c.match" class="hint ellipsis search-match">{{ c.match }}</span>
          <span class="row"
            ><span class="hint ellipsis grow">{{ c.name }}</span
            ><span class="hint">{{ pendingJob(c.status) ? jobLabel[c.status] : ago(c.updated) }}</span></span
          >
        </button>
        <div class="history-empty" v-if="ready && !histories.length">
          <MessagesSquare :size="24" />
          <p>{{ filter ? '未找到对话' : '还没有历史对话' }}</p>
          <span v-if="!filter">发送第一条消息后会保存在这里</span>
        </div>
      </div>
      <div class="hint shelf-note">只有你的账号能查看自己的对话和附件。结束任务后可以删除对话。</div>
    </div>
    <Empty v-if="!online.length" title="没有可用的 Agent" detail="请先发布 Agent 或向管理员申请权限。"
      ><button class="secondary" @click="go('agents')">查看 Agent 中心</button></Empty
    >
    <Empty
      v-else-if="!config || !agent || !live || (ready && session && !conversation)"
      title="此对话或 Agent 不可用"
      detail="请确认团队、成员权限和发布状态。"
      ><button class="secondary" @click="go('chat')">新建对话</button></Empty
    >
    <div class="room" v-else>
      <div class="room-top row">
        <Avatar :icon="config.icon" :size="34" />
        <div class="grow">
          <select class="agent-select" aria-label="选择对话 Agent" :value="agent.id" @change="choose">
            <option v-for="a in online" :value="a.id">{{ liveOf(a)!.config.name }}</option>
          </select>
          <p class="hint ellipsis">
            {{
              conversation
                ? 'v' + conversation.v + ' · ' + conversation.title
                : 'v' +
                  live.v +
                  ' · ' +
                  modeNames[config.execution || 'answer'] +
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
          <article v-for="j of view.items" :key="j.id" class="exchange">
            <div class="question">{{ j.text }}</div>
            <div class="row wrap uploaded" v-if="j.files.length || j.operationName">
              <span v-if="j.operationName" class="pill"><Cable />{{ j.operationName }}</span>
              <button
                v-for="(f, index) in j.files"
                class="pill"
                title="查看文字、下载或再次使用"
                @click="inspectFile(f, { id: j.id, index })"
              >
                <FileText />{{ f.name }}
              </button>
            </div>
            <div class="row message-head">
              <Avatar :icon="j.icon" :size="27" /><strong>{{ j.name }}</strong
              ><span class="hint">v{{ j.v }}</span>
              <button class="trace-link" @click="detail(j)">
                <span class="pill" :class="j.status"
                  ><LoaderCircle v-if="j.status === 'running'" class="spin" />{{
                    progressLabel(j) || jobLabel[j.status]
                  }}</span
                ><ChevronRight :size="13" />
              </button>
            </div>
            <div class="respond">
              <JobSteps
                v-if="!j.withheld"
                :job="j"
                :controls="j.id === tail?.id && !!conversation?.current"
                @changed="load"
              />
              <Answer v-if="j.answer" :text="j.answer" />
              <div v-if="j.error" class="info warn">{{ j.error }}</div>
              <p class="muted" v-else-if="j.status === 'scheduled'">
                计划在 {{ dateTime(j.due) }} 执行，可在任务中心调整。
              </p>
              <p class="muted" v-else-if="j.status === 'approval'">
                {{
                  j.assignedReviewer
                    ? '等待' +
                      (team.members.find((m) => m.id === j.assignedReviewer)?.name || '指定审批人') +
                      '审批'
                    : '等待管理员分配审批人'
                }}{{ j.deadline ? ' · ' + dateTime(j.deadline) + ' 前处理' : '' }}。
              </p>
              <p class="muted" v-else-if="!j.answer && pendingJob(j.status)">{{ j.history.at(-1)?.text }}…</p>
              <div class="row wrap citations" v-if="j.sources.length">
                <span class="hint">参考</span><span class="pill" v-for="s in j.sources">{{ s }}</span>
              </div>
              <Evidence :items="j.evidence" />
              <Evidence :items="j.collaborators" peers />
              <VerificationPanel v-if="!j.withheld" :item="j" @changed="load" />
              <PolicyDocEvidence
                v-if="j.status === 'done' && !j.withheld && j.policyVerification"
                :result="j.policyVerification"
              />
              <div class="row wrap result-tools" v-if="j.status === 'done' && !j.withheld">
                <QualityFeedback :run-id="j.runId" />
                <Btn class="ico" :why="j.answerDenied" tip="复制回答" @click="saveFile(j, 'copy')"
                  ><Copy
                /></Btn>
                <Btn class="ico" :why="j.answerDenied" tip="下载 Markdown" @click="saveFile(j)"
                  ><Download
                /></Btn>
                <Btn
                  class="ico"
                  v-if="tableData(j.answer).length"
                  :why="j.answerDenied"
                  tip="导出表格 CSV"
                  @click="saveFile(j, 'csv')"
                  ><Table2
                /></Btn>
                <Btn
                  v-if="tableData(j.answer).length"
                  class="ico"
                  :why="j.answerDenied"
                  tip="下载 Excel 表格"
                  @click="saveFile(j, 'xlsx')"
                  ><Sheet
                /></Btn>
                <Btn
                  class="ico"
                  tip="有帮助"
                  :class="{ rated: rating(j) === 'good' }"
                  @click="rate(j, 'good')"
                  ><ThumbsUp
                /></Btn>
                <Btn class="ico" tip="没帮助" :class="{ rated: rating(j) === 'bad' }" @click="rate(j, 'bad')"
                  ><ThumbsDown
                /></Btn>
                <span class="hint">{{ ((j.ms || 0) / 1000).toFixed(1) }} 秒 · {{ j.tokens }} Tokens</span>
              </div>
              <button
                class="text-btn"
                v-if="
                  (!j.operation || canResumeOperation(j)) &&
                  !j.withheld &&
                  !retryBlock(j.actions) &&
                  j.id === tail?.id &&
                  conversation?.current &&
                  ['error', 'cancelled', 'rejected'].includes(j.status)
                "
                @click="action({ op: 'retry', id: j.id })"
              >
                <RefreshCw />{{
                  j.actions?.some((s) => s.outcome === 'unavailable') ? '重新申请未送达步骤' : '重新运行'
                }}
              </button>
            </div>
          </article>
        </div>
      </div>
      <div class="input-zone">
        <div v-if="conversation && (!conversation.current || conversation.count >= 100)" class="info">
          {{ conversation.current ? '本次对话已达 100 轮上限。' : '配置或授权已变化，历史对话仅供查看。' }}
          <button class="text-btn" @click="start()">新建对话</button>
        </div>
        <div class="composer" v-else>
          <div class="row wrap files" v-if="!a2a && (files.length || schedule || review || operation)">
            <span class="pill file-choice" v-for="(f, i) in files" :key="i">
              <button :title="f.name + ' · 点击预览提取的文字'" @click="inspectFile(f)">
                <FileText /><span class="ellipsis">{{ f.name }}</span>
              </button>
              <button :aria-label="'移除附件 ' + f.name" @click="files.splice(i, 1)"><X /></button>
            </span>
            <button v-if="operation && selected" class="pill accent" @click="modal = 'op'">
              <Cable />{{ selected.cap.name }}
            </button>
            <button v-else-if="operation" class="pill danger-text" @click="chooseOperation()">
              移除失效操作<X />
            </button>
            <button v-if="schedule || review" class="pill accent" @click="openPlan">
              <CalendarClock />{{ schedule ? dateTime(Date.parse(schedule)) : ''
              }}{{ review ? (schedule ? ' · 需审批' : '需审批') : '' }}
            </button>
          </div>
          <div class="info warn row wrap" v-if="replaces">
            <span class="grow">另行申请补救，原操作 {{ replaces }}。请重新选择工具并提交审批。</span
            ><button class="text-btn" @click="go('chat/' + agent?.id + '/' + team.id)">取消关联</button>
          </div>
          <textarea
            v-model="prompt"
            :readonly="busy"
            ref="composer"
            :placeholder="pending ? '可以准备下一条问题，待本轮结束后发送' : '输入问题，Shift + Enter 换行'"
            aria-label="对话内容"
            rows="2"
            maxlength="5000"
            @keydown.enter="enter"
          />
          <div class="row composer-bar">
            <span class="hint" v-if="a2a">A2A · 文字对话{{ review ? ' · 需审批' : '' }}</span>
            <template v-else>
              <input type="file" multiple hidden ref="upload" :accept="acceptFiles" @change="addFiles" />
              <Btn
                class="ico"
                :why="
                  reading
                    ? '读取完成后可继续添加'
                    : files.length >= 4
                      ? '每次最多 4 份，移除后可继续添加'
                      : ''
                "
                tip="附加 PDF、Word、表格或文本"
                @click="upload?.click()"
                ><Paperclip
              /></Btn>
              <Btn class="ico" tip="定时或申请审批" @click="openPlan"><CalendarClock /></Btn>
              <button v-if="operations.length" class="text-btn" @click="modal = 'op'">
                <Cable />MCP 操作
              </button>
            </template>
            <span class="hint push">{{ prompt.length }} / 5000</span>
            <Btn v-if="pending" class="secondary sm" :why="busy ? '正在处理，请稍候' : ''" @click="cancel"
              ><Square />停止</Btn
            >
            <Btn
              v-else
              class="primary send-btn"
              :why="why"
              @click="send"
              :tip="review ? '提交审批' : schedule ? '定时运行' : '发送'"
              ><ArrowUp
            /></Btn>
          </div>
        </div>
        <p class="input-tip">
          {{
            files.length
              ? state.originals
                ? files.some(hasOriginal)
                  ? '新上传的原件会加密保存，含隐藏内容。模型仅接收提取文字。'
                  : '本轮仅复用已提取的文字，不复制原件。'
                : '文件仅发送提取的文字，过长时按问题匹配或分段节选。'
              : config.links?.length
                ? '协作助手仅接收分工和本轮交办内容。'
                : '请核对重要信息，避免输入密码和敏感数据。'
          }}
        </p>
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
  <Modal
    v-else-if="modal && modal !== 'op'"
    :title="
      (
        {
          rename: '重命名对话',
          delete: '删除对话',
          plan: '运行安排',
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
    <div v-if="modal === 'plan'" class="stack">
      <label class="field"
        ><span>执行时间</span
        ><input type="datetime-local" :min="dateInput(Date.now() + 60000)" v-model="workingTime"
      /></label>
      <div class="row">
        <span class="hint grow"
          >留空立即执行。定时任务只在服务运行时执行，离线期间到期的任务会在启动后补跑。</span
        ><button v-if="workingTime" class="text-btn" @click="workingTime = ''">清空时间</button>
      </div>
      <p v-if="requiredApproval" class="info">团队规定此任务需由另一位发布人或管理员批准。</p>
      <label v-else class="web-check"
        ><input type="checkbox" v-model="workingApproval" />执行前请发布人或管理员审批</label
      >
      <label v-if="requiredApproval || workingApproval" class="field"
        ><span>申请说明</span
        ><textarea
          rows="3"
          maxlength="240"
          v-model="workingReason"
          placeholder="向审批人说明任务用途（选填）"
        /><span class="hint"
          >审批人可查看说明、Agent 和待办操作的具体参数。问题全文和附件不会自动转交。</span
        ></label
      >
    </div>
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
    <template v-if="modal === 'results'">
      <Empty v-if="!results.length" title="还没有交付物" detail="每轮完成后的回答都会保存在这里。" />
      <div class="stack" v-else>
        <div class="row wrap" v-for="j in results">
          <span class="icon-sq"><FileText /></span>
          <div class="grow">
            <strong class="ellipsis">{{ j.text }}</strong>
            <div class="hint">{{ dateTime(j.updated) }}</div>
          </div>
          <Btn class="secondary sm" :why="j.answerDenied" @click="saveFile(j)">MD</Btn>
          <Btn class="secondary sm" :why="j.answerDenied" @click="saveFile(j, 'txt')">TXT</Btn>
          <Btn
            v-if="tableData(j.answer).length"
            class="secondary sm"
            :why="j.answerDenied"
            @click="saveFile(j, 'csv')"
            >CSV</Btn
          >
          <Btn
            v-if="tableData(j.answer).length"
            class="secondary sm"
            :why="j.answerDenied"
            @click="saveFile(j, 'xlsx')"
            >XLSX</Btn
          >
        </div>
      </div>
    </template>
    <div class="stack" v-if="modal === 'trace' && currentJob">
      <div class="row">
        <span class="pill" :class="currentJob.status">{{
          progressLabel(currentJob) || jobLabel[currentJob.status]
        }}</span><strong>{{ currentJob.name }} · v{{ currentJob.v }}</strong>
      </div>
      <p class="hint" v-if="currentJob.skills.length">Skills · {{ currentJob.skills.join('、') }}</p>
      <ul class="history-steps">
        <li v-for="e in currentJob.history">
          {{ e.text }}<small>{{ dateTime(e.at) }} {{ e.runId }}</small>
        </li>
      </ul>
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
      <Btn
        v-if="modal === 'plan'"
        class="primary"
        :why="workingTime && Date.parse(workingTime) <= Date.now() ? '请选择未来的时间或清空时间' : ''"
        @click="savePlan"
        ><CheckCircle2 />确定</Btn
      >
      <Btn v-if="modal === 'results' && results.length" class="primary" :why="exportWhy" @click="downloadAll">
        <Download />导出完整对话
      </Btn>
      <button v-if="modal === 'trace'" class="primary" @click="go('tasks')">查看任务中心</button>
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
.shelf {
  display: flex;
  flex-direction: column;
  background: #fafbfe;
  border-right: 1px solid var(--line);
  padding: 20px 14px 14px;
  min-height: 0;
  gap: 15px;
}
.shelf > .row {
  padding-inline: 5px;
}
.shelf .search {
  width: 100%;
  min-width: 0;
  background: white;
}
.search-match {
  display: block;
  max-width: 100%;
  color: var(--purple);
}
.shelf .web-options {
  flex: 1;
  overflow: auto;
  scrollbar-width: thin;
}
.shelf .web-options > .selected .hint {
  color: #7668ae;
}
.history-empty {
  margin: auto;
  max-width: 175px;
  padding: 15px 0;
  text-align: center;
  font-size: 12px;
  color: #9399ad;
  line-height: 1.8;
}
.history-empty svg {
  color: #a9aeca;
  margin-bottom: 6px;
}
.history-empty p {
  font-size: 13px;
  margin-bottom: 3px;
}
.shelf-note {
  padding: 12px 6px 0;
  border-top: 1px solid var(--line);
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
  padding: 0 24px 0 0;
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
}
.composer {
  border: 1px solid #dfe2eb;
  border-radius: 16px;
  box-shadow: 0 3px 16px #24284608;
  padding: 13px 14px 11px;
}
.composer:focus-within {
  border-color: #b1a4f4;
  box-shadow: 0 0 0 3px #f5f3ff;
}
.composer textarea {
  width: 100%;
  font-size: 14px;
  min-height: 54px;
  max-height: 160px;
  resize: vertical;
  padding: 0 4px;
  border: none;
  box-shadow: none;
  outline: none;
}
.composer-bar {
  gap: 7px;
  margin-top: 3px;
}
.send-btn {
  border-radius: 11px;
  width: 35px;
  height: 35px;
  min-height: 35px;
  padding: 0;
}
.send-btn svg {
  width: 19px;
  height: 19px;
}
.input-tip {
  font-size: 11.5px;
  text-align: center;
  color: var(--soft);
  padding-top: 9px;
}
.files {
  gap: 6px;
  padding-bottom: 8px;
}
.file-choice {
  max-width: 100%;
  min-width: 0;
}
.file-choice button {
  gap: 4px;
  min-width: 0;
  font-size: 12px;
}
.file-choice button:hover {
  color: var(--purple);
}
.files button {
  max-width: 220px;
}
.question {
  max-width: 88%;
  margin-left: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  width: fit-content;
  background: #f0edff;
  border-radius: 16px 16px 3px 16px;
  padding: 12px 17px;
  line-height: 1.8;
  color: #342e53;
}
.uploaded button {
  white-space: normal;
  overflow-wrap: anywhere;
  max-width: 100%;
  min-width: 0;
}
.uploaded {
  justify-content: flex-end;
  margin-top: 6px;
}
.exchange + .exchange {
  margin-top: 28px;
}
.message-head {
  margin: 21px 0 10px;
  gap: 8px;
}
.trace-link {
  gap: 2px;
  color: var(--soft);
  margin-left: 4px;
}
.respond {
  padding-left: 35px;
}
.respond > .text-btn {
  margin-top: 12px;
}
.result-tools {
  gap: 4px;
  margin-top: 10px;
}
.result-tools .ico {
  width: 27px;
  height: 27px;
  color: var(--soft);
}
.result-tools svg {
  width: 15px;
}
.result-tools .rated {
  color: var(--purple);
}
.result-tools .hint {
  margin-left: 6px;
}
.citations {
  margin-top: 10px;
  gap: 5px;
}
.citations .pill {
  white-space: normal;
  overflow-wrap: anywhere;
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
    min-height: 490px;
    height: calc(100dvh - 240px);
  }
  .room-top {
    padding: 11px 14px;
  }
  .input-zone,
  .transcript {
    padding: 12px;
  }
  .composer {
    padding: 10px;
  }
  .composer-bar {
    gap: 4px;
  }
  .composer-bar .hint {
    font-size: 10px;
  }
  .respond {
    padding-left: 0;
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
</style>
