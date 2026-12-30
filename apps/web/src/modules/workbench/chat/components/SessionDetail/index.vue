<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NInput } from 'naive-ui'
import FilePicker from '../../../../../components/FilePicker/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { bindingKey } from '@mira/contracts/tool-binding'
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowUp, BookOpen, Bot, Check, Files, ListChecks, Plus, RefreshCw, Search, X } from '@lucide/vue'
import type { AgentPath } from '@mira/contracts/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { ui, useUnsaved } from '../../../../../composables/useUi'
import { go } from '../../../../../router/navigation'
import { can, explain, PlatformError, requestId } from '../../../../../utils/request/platform'
import { availableAgents, choiceTag, fieldLabels, payerLabel, resolveRoute } from '../../../agent/public'
import {
  activeJob,
  scheduleReason,
  jobLabel,
  toolLabel,
  uploadJobFile,
  type Submission,
} from '../../../tasks/public'
import SessionMessages from '../SessionMessages/index.vue'
import { resolveCitation, useCitationSearch } from '../../../../resources/knowledge/public'
import { useConversation } from '../../composables/useConversation'

const {
  jobId,
  agentId: target,
  basisId: basis,
  reference: citation,
  embedded,
} = defineProps<{
  jobId?: string
  agentId?: string
  basisId?: string
  reference?: string
  embedded?: boolean
}>()
const emit = defineEmits<{ turn: [jobId?: string] }>()
type Citation = Awaited<ReturnType<typeof resolveCitation>>
const { busy, error, run } = useOperation()
const submitted = ref('')
const { job, previous, state, receiving, messages, trace, signal, clear, read, stream, sendText } =
  useConversation({
    input: submission,
    accepted: (next) => {
      pending = undefined
      submitted.value = next.jobId
      if (can('jobs.read')) emit('turn', next.jobId)
    },
    failed,
    historyFailed: reportFailure,
  })
const choices = ref<AgentPath[]>([])
const selected = ref('')
const recipient = ref('')
const input = ref('')
const tool = ref('')
const supplement = ref(false)
const schedule = ref('')
const documents = ref<{ fileId: string; name: string }[]>([])
const library = ref(false)
const question = ref('')
const citations = ref<Citation[]>([])
const results = ref<Citation[]>([])
const uncertain = ref(false)
const routeChanged = ref(false)
let declined: AgentPath | undefined
const path = computed(() => choices.value.find((row) => row.basisId === selected.value))
const assistantOptions = computed(() => {
  const labels = choices.value.map(
    (row) => `${row.title} · 版本 ${row.version} · ${row.target} · ${payerLabel(row)}`,
  )
  return choices.value.map((row, index) => {
    const label = labels[index]
    const duplicate = labels.indexOf(label) !== labels.lastIndexOf(label)
    return {
      value: row.basisId,
      label:
        label +
        (duplicate ? ' · 授权 ' + row.basisId : '') +
        (row.basisId === selected.value ? '（当前）' : ''),
    }
  })
})
const fields = computed(() => path.value?.fields ?? [])
const canDeliver = computed(
  () =>
    !jobId &&
    path.value?.targetKind === 'space' &&
    fields.value.includes('deliver') &&
    can('jobs.deliver') &&
    can('jobs.read'),
)
watch(
  [selected, canDeliver],
  () => {
    recipient.value = ''
  },
  { flush: 'sync' },
)
const searchBasis = computed(() =>
  fields.value.includes('knowledge') && can('knowledge.search') && can('knowledge.citation')
    ? (job.value?.basisId ?? path.value?.basisId)
    : undefined,
)
const retrieval = useCitationSearch(signal, () => searchBasis.value)
const pendingSearch = retrieval.pending
const noMatches = ref(false)
watch(searchBasis, async (id) => {
  question.value = ''
  results.value = []
  noMatches.value = false
  pendingSearch.value = ''
  library.value = false
  if (!id) return
  try {
    if (await retrieval.restore()) library.value = true
  } catch (cause) {
    if (!signal.aborted && searchBasis.value === id) error.value = explain(cause)
  }
})
const canAsk = computed(
  () =>
    can('jobs.submit') &&
    (!jobId || ['succeeded', 'failed', 'rejected', 'cancelled'].includes(job.value?.state ?? '')),
)
const tools = computed(() =>
  (path.value?.tools ?? []).filter(({ policy }) => {
    if (!can('enterprise.receipt')) return false
    if (policy.intent)
      return (
        can('enterprise.write') &&
        can('enterprise.confirm') &&
        (policy.action !== 'stock.cancel' || can('enterprise.cancel'))
      )
    return can('enterprise.read')
  }),
)
const hasNewerTurn = computed(() => (previous.value.at(-1)?.round ?? 0) > (job.value?.round ?? 0))
const hasDraft = computed(
  () =>
    !submitted.value &&
    !!(
      input.value ||
      recipient.value ||
      tool.value ||
      schedule.value ||
      supplement.value ||
      documents.value.length ||
      citations.value.length
    ),
)
useUnsaved(() => hasDraft.value)
const reason = computed(() => {
  if (submitted.value) return '本次提问已受理，请开始新对话'
  if (busy.value || receiving.value) return '正在处理，请稍候'
  if (uncertain.value) return '上次提交尚未确认，请先按原编号核对'
  if (hasNewerTurn.value) return '会话已有新一轮，请先复制草稿，再切换到最新一轮发送'
  if (!jobId && (!path.value || routeChanged.value)) return '请先选择助手并核对授权条件'
  if (!jobId && documents.value.length && !fields.value.includes('files'))
    return '所选授权不含附件，请移除附件后发送'
  if (!jobId && tool.value && !tools.value.some((b) => bindingKey(b) === tool.value))
    return '所选授权不含这项办理方式，请重新选择'
  if (recipient.value && (!canDeliver.value || !/^[\w-]{1,96}$/.test(recipient.value)))
    return '请核对收件人编号或清空收件人'
  if (recipient.value && (documents.value.length || citations.value.length || tool.value || supplement.value))
    return '指定收件人仅用于独立问答，请移除附件、引用和业务操作，取消补充，或清空收件人'
  if (!input.value.trim()) return '输入本轮问题后即可发送'
  return scheduleReason(schedule.value, Date.now(), true) || false
})
let pending: Submission | undefined
function submission(text: string): Submission {
  if (pending) return pending
  const route = job.value
    ? { sessionId: job.value.sessionId, expectedRound: job.value.round }
    : {
        agentId: path.value!.agentId,
        basisId: selected.value,
        selection: path.value!,
        ...(recipient.value ? { recipient: recipient.value } : {}),
      }
  pending = {
    ...route,
    submissionId: requestId(),
    text,
    ...(schedule.value ? { due: Date.parse(schedule.value) } : {}),
    ...(tool.value
      ? { tool: tools.value.find((b) => bindingKey(b) === tool.value)! }
      : supplement.value
        ? { needsInput: true }
        : {}),
    ...(documents.value.length ? { fileIds: documents.value.map((item) => item.fileId) } : {}),
    ...(citations.value.length ? { citationIds: citations.value.map((item) => item.citationId) } : {}),
  }
  return pending
}
function failed(cause: Error) {
  if (
    pending &&
    'selection' in pending &&
    cause instanceof PlatformError &&
    ['NO_ROUTE', 'ROUTE_REQUIRED', 'ROUTE_CHANGED'].includes(cause.code)
  ) {
    declined = pending.selection
    pending = undefined
    uncertain.value = false
    routeChanged.value = true
    selected.value = ''
    choices.value = []
    results.value = []
    citations.value = []
    library.value = false
    return
  }
  if (
    pending &&
    cause instanceof PlatformError &&
    [400, 401, 403, 404, 409, 422, 429].includes(cause.status) &&
    !['BAD_RESPONSE', 'DELIVERY_UNKNOWN', 'STALE_SCOPE'].includes(cause.code)
  )
    pending = undefined
  uncertain.value = !!pending
  reportFailure(cause)
}
function reportFailure(cause: unknown) {
  if (cause instanceof PlatformError && [401, 403, 404].includes(cause.status)) clearVisible()
  error.value = explain(cause)
}
function clearVisible() {
  clear()
  choices.value = []
  selected.value = ''
  results.value = []
  citations.value = []
  library.value = false
}
function returnToDraft() {
  if (!window.confirm('上次提交可能已受理。返回编辑后再次发送会新建任务。已核对任务中心，仍要返回吗？'))
    return
  uncertain.value = false
  pending = undefined
  error.value = ''
}
async function load() {
  if (jobId) {
    await read(jobId)
    selected.value = job.value?.basisId ?? ''
  }
  if (can('agents.available') && can('jobs.submit')) choices.value = await availableAgents(false, signal)
  if (!jobId && target) {
    const match = choices.value.find((item) => item.agentId === target && item.basisId === basis)
    if (!match) throw Error('助手版本或授权已不可用，请回到 Agent 中心重新选择')
    const automatic = citation?.startsWith('auto-')
    if (automatic) {
      const offer = await resolveRoute(target, signal)
      if (signal.aborted) return
      if (offer.basisId !== basis || choiceTag(offer) !== citation)
        throw Error('试点或默认版本已变化，请回到 Agent 中心重新选择')
      choices.value = choices.value.map((item) => (item.basisId === basis ? offer : item))
    }
    selected.value = match.basisId
    if (citation && !automatic) {
      if (!fields.value.includes('knowledge') || !can('knowledge.citation'))
        throw Error('此助手不能使用该知识引用')
      citations.value = [await resolveCitation(citation, signal, match.basisId)]
    }
  } else if (!jobId && choices.value.length === 1) selected.value = choices.value[0].basisId
}
onMounted(async () => {
  await run(load)
  if (!signal.aborted && !error.value) void stream()
})
watch(
  () => job.value,
  (item, _, cleanup) => {
    if (item?.state !== 'scheduled' || !item.due) return
    let timer: ReturnType<typeof setTimeout>
    const wake = () => {
      const remaining = item.due! - Date.now()
      if (remaining <= 0) void reload()
      else timer = setTimeout(wake, Math.min(remaining + 100, 86400000))
    }
    timer = setTimeout(wake, Math.max(250, Math.min(item.due - Date.now() + 100, 86400000)))
    cleanup(() => clearTimeout(timer))
  },
)
function send(recheck = false) {
  if (recheck ? !pending : !!reason.value) return
  const passed = !recheck && scheduleReason(schedule.value, Date.now(), true)
  if (passed) {
    error.value = passed
    return
  }
  return run(async () => {
    await sendText(recheck ? pending!.text : input.value.trim())
    if (routeChanged.value && !signal.aborted) await reloadChoices()
  })
}
async function reloadChoices() {
  const items = await availableAgents(false, signal)
  if (!signal.aborted) choices.value = items.filter((row) => row.agentId === declined?.agentId)
}
function terms(row: AgentPath) {
  const target = row.targetKind === 'space' ? '空间' : '个人'
  const payer = payerLabel(row)
  const scope = row.fields.map((field) => fieldLabels[field]).join('、')
  const operations = row.tools?.length
    ? '（' +
      row.tools.map((t) => toolLabel(t.name) + ' · ' + t.serviceId + ' v' + t.version).join('、') +
      '）'
    : ''
  const choice =
    row.choice?.kind === 'pilot'
      ? '试点至 ' + new Date(row.choice.expiresMs).toLocaleString('zh-CN') + ' · '
      : row.choice?.kind === 'default'
        ? '默认版 · '
        : ''
  return `${choice}${target} ${row.target} · ${payer} · ${scope}${operations} · 有效至 ${new Date(row.expiresMs).toLocaleString('zh-CN')}`
}
function difference(row: AgentPath) {
  if (!declined || declined.basisId !== row.basisId) return '另一项可用授权'
  const changed = []
  if (declined.version !== row.version) changed.push('版本')
  if (declined.payer !== row.payer || declined.sponsorSpace !== row.sponsorSpace) changed.push('费用承担方')
  if (declined.sponsorship !== row.sponsorship) changed.push('代付状态')
  if (declined.fields.includes('deliver') !== row.fields.includes('deliver')) changed.push('指定收件范围')
  if (declined.target !== row.target || declined.targetKind !== row.targetKind) changed.push('接收方')
  if (declined.expiresMs !== row.expiresMs) changed.push('有效期')
  if (
    declined.fields.filter((f) => f !== 'deliver').join() !==
      row.fields.filter((f) => f !== 'deliver').join() ||
    JSON.stringify(declined.tools) !== JSON.stringify(row.tools)
  )
    changed.push('可用范围')
  return (changed.join('、') || '授权修订') + '已变化'
}
function acceptSelection(id: string) {
  if (busy.value || !routeChanged.value || !choices.value.some((row) => row.basisId === id)) return
  selected.value = id
  routeChanged.value = false
  declined = undefined
  error.value = ''
}
function choose(basisId: string) {
  if (basisId === selected.value) return
  const row = choices.value.find((item) => item.basisId === basisId)
  if (row) go('chat/' + row.agentId + '/' + row.basisId)
}
function addFile(event: Event) {
  const node = event.target as HTMLInputElement
  const file = node.files?.[0]
  node.value = ''
  if (!file || documents.value.length >= 4) return
  return run(async () => {
    documents.value.push({ fileId: await uploadJobFile(file), name: file.name })
  })
}
function find() {
  return run(async () => {
    const query = question.value.trim()
    if (!pendingSearch.value && !query) return
    if (!searchBasis.value) throw Error('请先选择已授权检索和引用知识的助手')
    results.value = []
    noMatches.value = false
    const hits = pendingSearch.value ? await retrieval.lookup() : await retrieval.start(query)
    if (question.value.trim() === query) {
      results.value = hits
      noMatches.value = !hits.length
    }
  })
}
async function reload() {
  if (!jobId || (job.value && ui.dirty)) return
  await run(async () => {
    clearVisible()
    await load()
  })
  if (!signal.aborted && !error.value) void stream()
}
</script>

<template>
  <div class="p-page conversation" :class="{ embedded }">
    <header class="p-heading">
      <div>
        <component :is="embedded ? 'h2' : 'h1'">{{ path?.title ?? job?.agentId ?? '新对话' }}</component>
        <p v-if="job">版本 {{ job.version }} · 第 {{ job.round }} 轮 · {{ jobLabel(state) }}</p>
        <template v-else-if="path">
          <p>版本 {{ path.version }} · {{ terms(path) }}</p>
          <details class="p-muted">
            <summary>授权详情</summary>
            <p>助手编号 {{ path.agentId }} · 授权编号 {{ path.basisId }}</p>
          </details>
        </template>
      </div>
      <div v-if="job" class="p-row">
        <Btn @click="go('tasks/' + job.jobId)"><ListChecks />查看进度</Btn>
        <Btn v-if="can('jobs.submit')" @click="emit('turn')"><Plus />新对话</Btn>
      </div>
    </header>
    <nav v-if="previous.length > 1" class="p-tabs" aria-label="会话历史">
      <Btn
        text
        v-for="item of previous"
        :key="item.jobId"
        :aria-pressed="item.jobId === jobId"
        @click="item.jobId !== jobId && emit('turn', item.jobId)"
      >
        第 {{ item.round }} 轮
      </Btn>
    </nav>
    <template v-if="job">
      <SessionMessages :messages="messages" @changed="reload" />
      <details v-if="trace && can('governance.trace') && can('jobs.events')" class="p-muted">
        <summary>调试信息</summary>
        <p>进度序号 {{ trace.seq }} · 重连 {{ trace.reconnects }} 次 · 已接收 {{ trace.length }} 个字符</p>
      </details>
      <div v-if="!receiving && (!job.answer || activeJob(job.state))" class="p-row">
        <Btn :why="busy ? '正在加载，请稍候' : ui.dirty && '请先保存或清空草稿'" @click="reload">
          <RefreshCw />{{ activeJob(job.state) ? '重新连接' : '刷新状态' }}
        </Btn>
      </div>
    </template>
    <Btn v-else-if="jobId && error" :why="busy && '正在读取原任务，请稍候'" @click="reload">
      <RefreshCw />重新读取原任务
    </Btn>
    <div v-else-if="submitted" class="p-panel p-stack" role="status">
      <p>提问已受理，当前账号没有查看回复的权限。</p>
      <code>{{ submitted }}</code>
      <Btn v-if="!embedded" @click="go('agents/available')">返回 Agent 中心</Btn>
    </div>
    <template v-else-if="!jobId && !routeChanged">
      <div class="welcome">
        <span class="mark"><Bot :size="36" /></span>
        <h2>你想让助手做什么？</h2>
        <label v-if="!embedded && (choices.length > 1 || (choices.length && !path))" class="p-field">
          {{ path ? '切换助手' : '选择助手' }}
          <BaseSelect
            :value="null"
            :options="assistantOptions"
            :placeholder="path ? '查看其他可用助手和版本' : '请选择助手和版本'"
            @update:value="choose(String($event))"
          />
        </label>
        <p v-else-if="!choices.length && !busy && !error" class="p-muted">
          当前没有可用助手，请先获得使用授权。
        </p>
      </div>
    </template>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <section v-if="routeChanged" class="p-panel p-stack" role="status">
      <h2>使用条件已变化，请重新核对</h2>
      <p>尚未创建任务。问题和附件已保留，知识引用需要重新选择。</p>
      <p class="draft">{{ input }}</p>
      <article v-for="row in choices" :key="row.basisId" class="p-panel p-stack">
        <strong>{{ row.title }} · 版本 {{ row.version }} · {{ difference(row) }}</strong>
        <p>{{ terms(row) }}</p>
        <div>
          <Btn type="primary" :why="busy && '正在核对，请稍候'" @click="acceptSelection(row.basisId)"
            >按此条件继续编辑</Btn
          >
        </div>
      </article>
      <p v-if="!choices.length && !busy && !error">当前助手没有可用授权，请联系管理员确认。</p>
      <div>
        <Btn :why="busy && '正在核对，请稍候'" @click="run(reloadChoices)"><RefreshCw />重新读取授权</Btn>
      </div>
    </section>
    <section v-else-if="uncertain" class="p-panel p-stack">
      <h2>尚未确认本次提交</h2>
      <p>按原编号核对会保留相同的内容，不会重复创建任务。也可前往任务中心查看。</p>
      <div class="p-row">
        <Btn type="primary" :why="busy && '正在核对，请稍候'" @click="send(true)">按原编号核对</Btn>
        <Btn v-if="can('jobs.list')" @click="go('tasks')">任务中心</Btn>
        <Btn :why="busy && '正在核对，请稍候'" @click="returnToDraft">返回编辑</Btn>
      </div>
    </section>
    <p v-else-if="hasNewerTurn && !hasDraft" class="p-panel p-muted">请选择最新一轮继续提问。</p>
    <section v-else-if="!submitted && canAsk && (job || path)" class="p-stack p-panel composer">
      <p v-if="hasNewerTurn" role="status">会话已有新一轮。请先复制草稿，再切换到最新一轮继续提问。</p>
      <p v-if="!job && documents.length && !fields.includes('files')" class="p-error">
        当前授权不含附件。请移除附件后再发送。
      </p>
      <div v-if="!job && tool && !tools.some((b) => bindingKey(b) === tool)" class="p-row">
        <span>当前授权不含原办理方式。</span>
        <Btn @click="tool = ''">改为普通对话</Btn>
      </div>
      <div v-if="tools.length" class="p-row">
        <label class="p-field"
          >办理方式<BaseSelect
            v-model:value="tool"
            @update:value="supplement = false"
            :options="[
              { value: '', label: '普通对话' },
              ...tools.map((item) => ({
                value: bindingKey(item),
                label: toolLabel(item.name) + ' · ' + item.serviceId + ' v' + item.version,
              })),
            ]"
        /></label>
        <p v-if="tool" class="p-muted">提交后填写业务信息。涉及写入时还需要明确确认。</p>
      </div>
      <details>
        <summary>{{ schedule ? '预约时间 · ' + schedule.replace('T', ' ') : '预约执行' }}</summary>
        <div class="p-row">
          <label class="p-field"
            >执行时间（本地）<NInput
              placeholder=""
              v-model:value="schedule"
              :input-props="{ type: 'datetime-local' }"
          /></label>
          <Btn v-if="schedule" @click="schedule = ''">清除预约</Btn>
        </div>
        <p class="p-muted">可选未来 365 天内的时间。到期后开始排队，涉及业务办理仍需本人确认。</p>
      </details>
      <div v-if="library" class="p-stack library">
        <div v-if="pendingSearch" class="p-stack" role="status">
          <p>上次检索待核对。核对只读取原记录，不重复计费。</p>
          <code>{{ pendingSearch }}</code>
          <div>
            <Btn :why="busy && '请等待当前操作完成后再核对'" @click="find">按原号核对</Btn>
          </div>
        </div>
        <div v-else class="p-row">
          <NInput
            v-model:value="question"
            maxlength="5000"
            placeholder="查找当前空间的知识"
            @input="
              () => {
                results = []
                noMatches = false
              }
            "
            @keydown.enter.prevent="find"
            :input-props="{ type: 'search', autocomplete: 'off', 'aria-label': '知识检索' }"
          />
          <Btn :why="busy ? '正在检索，请稍候' : !question.trim() && '请输入检索内容'" @click="find"
            ><Search />检索</Btn
          >
        </div>
        <p v-if="noMatches" role="status">未找到匹配的内容，请尝试更具体的关键词。</p>
        <div v-for="hit in results" :key="hit.citationId" class="p-stack">
          <strong>{{ hit.title }}</strong>
          <p>{{ hit.text }}</p>
          <div>
            <Btn
              :why="
                citations.some((c) => c.citationId === hit.citationId)
                  ? '已引用，移除后可再次添加'
                  : citations.length >= 12 && '最多引用 12 条，请先移除一条'
              "
              @click="citations.push(hit)"
              ><Check />引用片段</Btn
            >
          </div>
        </div>
      </div>
      <div v-if="citations.length || documents.length" class="p-row">
        <Btn
          v-for="(item, i) in citations"
          :key="item.citationId"
          :aria-label="'移除引用 ' + item.title"
          @click="citations.splice(i, 1)"
          ><BookOpen />{{ item.title }}<X
        /></Btn>
        <Btn
          v-for="(item, i) in documents"
          :key="item.fileId"
          :aria-label="'移除附件 ' + item.name"
          @click="documents.splice(i, 1)"
          ><Files />{{ item.name }}<X
        /></Btn>
      </div>
      <div v-if="canDeliver" class="p-stack">
        <label class="p-field"
          >指定收件人（选填）
          <TrimInput
            v-model="recipient"
            maxlength="96"
            placeholder="当前空间的成员编号"
            :input-props="{ autocomplete: 'off' }"
          />
        </label>
        <p class="p-muted">仅交付本次独立问答的最终答复。请勿输入私人内容，收件人可在任务中心查看。</p>
      </div>
      <NInput
        type="textarea"
        :bordered="false"
        v-model:value="input"
        :rows="4"
        maxlength="32000"
        :placeholder="job ? '继续本轮会话…' : '输入问题或描述办理需求…'"
        @keydown.ctrl.enter.prevent="send()"
        @keydown.meta.enter.prevent="send()"
        :input-props="{ 'aria-label': '本轮问题' }"
      />
      <div class="p-between">
        <div class="p-row">
          <FilePicker
            v-if="fields.includes('files') && can('jobs.upload')"
            @change="addFile"
            :why="busy ? '正在处理附件，请稍候' : documents.length >= 4 && '每轮最多 4 份附件，请先移除一份'"
            ><Files />附件</FilePicker
          >
          <Btn v-if="searchBasis" :aria-expanded="library" @click="library = !library"
            ><BookOpen />引用知识</Btn
          >
          <NCheckbox v-if="!tool && can('jobs.supply')" v-model:checked="supplement"
            >等我补充再执行</NCheckbox
          >
        </div>
        <Btn
          type="primary"
          :why="reason"
          :aria-label="schedule ? '预约发送' : '发送'"
          tip="Ctrl 或 ⌘ + Enter 发送"
          @click="send()"
          >{{ schedule ? '预约发送' : '发送' }}<ArrowUp
        /></Btn>
      </div>
    </section>
  </div>
</template>

<style scoped>
.conversation {
  max-width: 860px;
  min-height: min(100%, 700px);
}
.embedded {
  min-height: min(55dvh, 500px);
}
.welcome {
  display: grid;
  justify-items: center;
  gap: 18px;
  margin-block: auto;
  padding: 5vh 0;
}
.welcome label {
  width: min(100%, 380px);
}
.mark {
  display: grid;
  place-items: center;
  width: 68px;
  height: 68px;
  border-radius: 24px;
  background: #ede9ff;
  color: var(--accent);
}
.draft {
  white-space: pre-wrap;
}
.composer {
  box-shadow: 0 8px 34px #3024680c;
  border-radius: 19px;
  margin-top: auto;
}
.composer:focus-within {
  border-color: #a298eb;
}
.composer label {
  font-size: 13px;
}
.library {
  padding: 12px 0;
  max-height: 300px;
  overflow: auto;
  border-bottom: 1px solid var(--line);
}
.library .n-input {
  width: auto;
  flex: 1;
  min-width: 140px;
}
.library code {
  overflow-wrap: anywhere;
}
</style>
