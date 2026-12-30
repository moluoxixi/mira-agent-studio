<script setup lang="ts">
import { NCheckbox, NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, FlaskConical, Plus, Save, Send, Square, Trash2 } from '@lucide/vue'
import type { CapabilityDescription } from '@mira/contracts/capabilities'
import type { CreationDraft } from '@mira/contracts/creation'
import type {
  AgentReview,
  AgentSample,
  AgentSamples,
  DraftContent,
  EditorOptions,
  TrialResult,
} from '@mira/contracts/agent-studio'
import { can, explain, PlatformError, principal, requestId } from '../../../../../utils/request/platform'
import { describeCapability, resolveAsset } from '../../../../resources/catalog/public'
import { current, go } from '../../../../../router/navigation'
import { ui } from '../../../../../composables/useUi'
import { useOperation } from '../../../../../composables/useOperation'
import {
  editorOptions,
  readDraft,
  readSamples,
  saveDraft,
  saveSamples,
  submitDraft,
  type DraftChange,
} from '../../client'
import { testDraft, trialStatus } from '../../trial'
import { checkBinding } from '../../checks'
import { toolLabel } from '../../../tasks/public'
import { draftDifferences, newConfig, runReason, sampleIssue, mergeBrief } from '../../studio'
import BriefEditor from '../BriefEditor/index.vue'
import ConfigDiff from '../ConfigDiff/index.vue'
import DraftResources from '../DraftResources/index.vue'
import CreationPanel from '../CreationPanel/index.vue'
import TrialEvidence from '../TrialEvidence/index.vue'

const { busy, run, error, success } = useOperation()
const [, page, resourceId, resourceVersion] = current.value.split('/')
const [givenAgent, givenDraft] = page === 'edit' ? [resourceId, resourceVersion] : []
const agentId = givenAgent || requestId(),
  draftId = givenDraft || requestId()
const resources = ref<InstanceType<typeof DraftResources>>()
async function pickCapability(item: CapabilityDescription, keep: () => boolean) {
  if (!resources.value || dirty.value || remote.value || busy.value)
    throw Error('请先保存并核对当前草稿，再选用建议。')
  return resources.value.pickCapability(item, () => keep() && !dirty.value && !remote.value && !busy.value)
}
function addSample(sample: Required<Pick<AgentSample, 'question' | 'contains' | 'origin'>>) {
  if (!samplesLoaded.value || busy.value || !can('agents.setSamples')) return
  if (
    sampleSet.value.items.length >= 100 ||
    sampleSet.value.items.some((row) => row.question === sample.question)
  )
    return
  sampleSet.value.items.push({ ...sample, id: requestId(), required: false })
  success.value = '已加入下方题集，请核对并单独保存题集。'
}
function removeSample(index: number) {
  const sample = sampleSet.value.items[index]
  if (busy.value || !can('agents.setSamples') || !sample || sample.holdout) return
  sampleSet.value.items.splice(index, 1)
}
const loaded = ref(false),
  draft = ref<DraftContent>({ title: '', revision: 0, config: { tools: [] } })
const options = ref<EditorOptions>({ models: [], environments: [] })
const sampleSet = ref<AgentSamples>({ revision: 0, items: [] }),
  samplesLoaded = ref(false)
const saved = ref(''),
  storedSamples = ref(''),
  reserve = ref(false),
  question = ref('')
const remote = ref<DraftContent>(),
  review = ref<AgentReview>()
const results = ref<Record<string, TrialResult>>({})
type TrialRequest = { change: ReturnType<typeof testedKey>; test: Parameters<typeof testDraft>[1] }
const waitingTrials = ref<Record<string, TrialRequest>>({})
const waitingSamples = shallowRef<{ before: AgentSamples; key: string; identity: typeof principal.value }>()
watch(
  [() => draft.value.revision, () => sampleSet.value.revision],
  () => {
    waitingTrials.value = {}
  },
  { flush: 'sync' },
)
const mode = ref<'' | 'whole' | 'stream'>('')
const running = ref(''),
  confirming = ref(false),
  stopped = ref('')
let active: AbortController | undefined
let closed = false
const gate = ref(''),
  gateInfo = ref(''),
  recheck = ref(0)
const outdated = ref(false)
const changedMessage = '题集已在其他窗口更新，请重新读取题集后核对'
const dirty = computed(() => loaded.value && JSON.stringify(draft.value) !== saved.value)
const changedSet = computed(
  () =>
    samplesLoaded.value &&
    (!!waitingSamples.value || JSON.stringify(sampleSet.value) !== storedSamples.value),
)
const sampleProblem = computed(() => {
  const items = sampleSet.value.items
  if (storedSamples.value) {
    const before: AgentSamples = JSON.parse(storedSamples.value)
    const fixed = (rows: AgentSample[]) => JSON.stringify(rows.filter((row) => row.holdout))
    if (fixed(items) !== fixed(before.items)) return '保留题须由独立核题人维护，请重新读取原题集'
  }
  return sampleIssue(items)
})
function trialReason(sample: AgentSample) {
  return (
    ready.value ||
    (outdated.value && changedMessage) ||
    (sample.check &&
      !checkBinding(sample.check, draft.value.config.tools) &&
      '草稿缺少本题要求的只读库存工具版本，请核对来源、选入并保存后重试')
  )
}
const saving = computed(() => busy.value && '正在处理，请稍候')
const samplePending = computed(() => waitingSamples.value && '请先按原操作号核对题集')
const sampleSaveReason = computed(
  () =>
    saving.value ||
    (!waitingSamples.value &&
      ((outdated.value && changedMessage) ||
        sampleProblem.value ||
        (!changedSet.value && '请先添加、调整或移除题目'))),
)
const ready = computed(
  () =>
    saving.value ||
    samplePending.value ||
    runReason(draft.value, options.value, dirty.value) ||
    (changedSet.value && '请先保存题集，试跑和送审以当前题集修订为准'),
)
const differences = computed(() =>
  remote.value ? draftDifferences(draft.value, remote.value, toolLabel) : [],
)
const trialState: Record<string, string> = {
  verified: '已通过',
  failed: '未通过',
  pending: '处理中',
  unknown: '结果待核对',
  rejected: '已拒绝',
}
watch(
  [dirty, changedSet],
  () => {
    ui.dirty = dirty.value || changedSet.value
  },
  { flush: 'sync' },
)
onScopeDispose(() => {
  closed = true
  ui.dirty = false
  active?.abort()
})
watch(
  [loaded, ready, recheck, () => draft.value.revision, () => sampleSet.value.revision],
  async (_, __, cleanup) => {
    gate.value = ''
    gateInfo.value = ''
    if (!loaded.value || ready.value || !can('agents.submit')) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    gate.value = '正在核对当前稿的授权和试跑记录，请稍候'
    try {
      const status = await trialStatus(
        { agentId, draftId, expectedRevision: draft.value.revision },
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (review.value && !status.review) commands.delete('submit')
      review.value = status.review
      const modeName = status.delivery === 'stream' ? '流式' : '整段'
      outdated.value = samplesLoaded.value && status.sampleRevision !== sampleSet.value.revision
      if (outdated.value) {
        results.value = {}
        gate.value = changedMessage
      } else if (status.missingRequired)
        gate.value = `还有 ${status.missingRequired} 道必过题，请用${modeName}回答完成试跑后再送审`
      else if (status.needsTrial) gate.value = `请先按草稿的${modeName}方式完成一次试跑`
      else {
        gate.value = ''
        gateInfo.value = status.verified ? '本稿已通过试跑检查' : '本稿尚未验证，当前规则允许送审'
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        results.value = {}
        gate.value = explain(cause)
      }
    }
  },
)
function planChanged() {
  // The matching plan can advance without a new draft or sample revision.
  results.value = {}
  recheck.value++
}
function replaceDraft(row: DraftContent) {
  error.value = ''
  draft.value = row
  saved.value = JSON.stringify(row)
  remote.value = undefined
  results.value = {}
  review.value = undefined
}
async function getSamples() {
  if (!can('agents.samples')) return
  const before = JSON.stringify(sampleSet.value)
  const next = await readSamples(agentId)
  if (before !== JSON.stringify(sampleSet.value))
    throw Error('读取期间题目有修改，已保留当前输入。请核对后重新读取。')
  if (next.revision !== sampleSet.value.revision) results.value = {}
  sampleSet.value = next
  storedSamples.value = JSON.stringify(sampleSet.value)
  samplesLoaded.value = true
  outdated.value = false
}
function refreshSamples() {
  if (samplePending.value) return
  if (changedSet.value && !window.confirm('重新读取将舍弃未保存的题集修改，继续吗？')) return
  return run(getSamples)
}
function load() {
  return run(async () => {
    const initial = await editorOptions(agentId)
    options.value = initial
    if (givenDraft) {
      replaceDraft(await readDraft({ agentId, draftId }))
      await getSamples()
    } else {
      replaceDraft({ title: '', revision: 0, config: newConfig(initial) })
      if (page === 'new' && resourceId && resourceVersion) {
        const space = principal.value?.space
        if (!space) throw new PlatformError(404, 'NOT_VISIBLE')
        const currentSkill = await describeCapability({
          kind: 'skill',
          id: resourceId,
          version: Number(resourceVersion),
        })
        const pin = await resolveAsset(currentSkill, space)
        if (closed || principal.value?.space !== space) return
        draft.value.config.skills = [pin]
      }
    }
    loaded.value = true
  })
}
onMounted(load)

function refreshCreation(target?: CreationDraft) {
  if (target && (target.agentId !== agentId || target.draftId !== draftId)) return
  return run(async () => {
    const row = await readDraft({ agentId, draftId })
    if (closed) return
    if (dirty.value || (target && row.revision !== target.revision)) {
      remote.value = row
      return
    }
    replaceDraft(row)
    if (!samplesLoaded.value) await getSamples()
  })
}

// 回包中断后原样重投沿用命令号，改动内容或修订时才分配新号。
const commands = new Map<string, { signature: string; id: string }>()
function key(op: string, data: unknown): DraftChange {
  const expectedRevision = draft.value.revision
  const signature = JSON.stringify([op, expectedRevision, data])
  if (commands.get(op)?.signature !== signature) commands.set(op, { signature, id: requestId() })
  return { agentId, draftId, expectedRevision, requestId: commands.get(op)!.id }
}
function save() {
  return run(async () => {
    const before: DraftContent = JSON.parse(JSON.stringify(draft.value))
    try {
      const revision = await saveDraft(key('save', before), before)
      if (closed) return
      saved.value = JSON.stringify({ ...before, revision })
      draft.value.revision = revision
      remote.value = undefined
      review.value = undefined
      results.value = {}
      commands.clear()
      if (!givenDraft && can('agents.draft') && !dirty.value)
        go('agents/edit/' + agentId + '/' + draftId, true)
      else if (!samplesLoaded.value) await getSamples()
    } catch (cause) {
      if (
        !closed &&
        cause instanceof PlatformError &&
        cause.code === 'REVISION_CONFLICT' &&
        can('agents.draft')
      )
        remote.value = await readDraft({ agentId, draftId })
      throw cause
    }
  }, '草稿已保存')
}
function acceptBase() {
  if (!remote.value) return
  const incoming = remote.value.config.brief
  if (incoming)
    draft.value.config.brief = draft.value.config.brief
      ? mergeBrief(draft.value.config.brief, incoming)
      : incoming
  saved.value = JSON.stringify(remote.value)
  draft.value.revision = remote.value.revision
  remote.value = undefined
  results.value = {}
  review.value = undefined
  commands.clear()
  error.value = ''
  success.value = '已保留本地修改，请核对后再次保存。'
}
function persistSamples() {
  if (!can('agents.setSamples') || sampleSaveReason.value) return
  const pending = waitingSamples.value
  const message = pending ? '已核对上次保存。后续修改请另行保存，再重新试跑。' : '题集已更新，请重新试跑'
  return run(async () => {
    const request = pending ?? {
      before: JSON.parse(JSON.stringify(sampleSet.value)),
      key: requestId(),
      identity: principal.value,
    }
    const guard = () => {
      if (closed || principal.value !== request.identity || !can('agents.setSamples'))
        throw new PlatformError(409, 'STALE_SCOPE')
    }
    try {
      guard()
      const revision = await saveSamples(agentId, request.before, {
        requestId: request.key,
        ...(pending && { lookupOnly: true }),
      })
      guard()
      waitingSamples.value = undefined
      storedSamples.value = JSON.stringify({ ...request.before, revision })
      sampleSet.value.revision = revision
      results.value = {}
      commands.clear()
    } catch (cause) {
      waitingSamples.value = PlatformError.uncertain(cause) ? request : undefined
      throw cause
    }
  }, message)
}
function testedKey(op: string, data: unknown) {
  const revision = sampleSet.value.revision
  return {
    ...key(op, [data, revision]),
    ...(samplesLoaded.value ? { expectedSampleRevision: revision } : {}),
  }
}
function trial(index?: number) {
  if (!can('agents.trial') || ready.value || outdated.value) return
  const sample = index === undefined ? undefined : sampleSet.value.items[index]
  if (index !== undefined && (!sample || trialReason(sample))) return
  return run(async () => {
    const row = sample ? 'sample-' + sample.id : 'manual'
    const pending = waitingTrials.value[row]
    const test = pending?.test ?? {
      ...(sample ? { sampleId: sample.id } : { question: question.value }),
      ...(mode.value ? { delivery: mode.value } : {}),
    }
    const op = 'trial-' + row
    const change = pending?.change ?? testedKey(op, test)
    const controller = new AbortController()
    active = controller
    running.value = row
    stopped.value = ''
    delete results.value[row]
    try {
      const result = await testDraft(
        pending ? { ...change, lookupOnly: true } : change,
        test,
        controller.signal,
        (progress, last) => {
          results.value[row] = progress
          confirming.value = last
        },
        !!sample?.check,
      )
      results.value[row] = result
      if (result.state !== 'unknown' && result.state !== 'pending') {
        commands.delete(op)
        delete waitingTrials.value[row]
      } else if (sample?.check) waitingTrials.value[row] = { test, change }
    } catch (cause) {
      delete results.value[row]
      if (pending && controller.signal.aborted) {
        stopped.value = '已停止核对，仍可按原操作号查询结果。'
        return
      }
      if (cause instanceof PlatformError && cause.code === 'SAMPLE_SET_CHANGED') {
        outdated.value = true
        results.value = {}
      }
      if (!controller.signal.aborted && sample?.check && PlatformError.uncertain(cause))
        waitingTrials.value[row] = { test, change }
      else delete waitingTrials.value[row]
      if (!controller.signal.aborted) throw cause
      stopped.value = '已停止试跑，不计入通过记录。已发出的模型请求按实际用量结算。'
      commands.delete(op)
    } finally {
      active = undefined
      running.value = ''
      confirming.value = false
    }
  })
}
function stopTrial() {
  if (!confirming.value) active?.abort()
}
function submit() {
  return run(async () => {
    review.value = await submitDraft(testedKey('submit', reserve.value), reserve.value)
  }, '已送审。继续编辑不会改变这次提交的内容。')
}
</script>

<template>
  <div class="p-page editor">
    <header class="p-heading">
      <div>
        <Btn @click="go('agents/drafts')"><ArrowLeft />我的草稿</Btn>
        <h1>{{ draft.revision ? '编辑助手' : '创建助手' }}</h1>
        <p>
          {{ draft.revision ? '草稿修订 ' + draft.revision : '可以先保存名称，稍后补齐配置。'
          }}{{ dirty ? ' · 有未保存修改' : '' }}
        </p>
      </div>
      <Btn
        v-if="loaded"
        type="primary"
        :why="
          saving ||
          (!draft.title.trim() && '请输入助手名称') ||
          (!!remote && '请先核对服务器上的新修订') ||
          (!dirty && '修改内容后即可保存')
        "
        @click="save"
        ><Save />保存草稿</Btn
      >
    </header>
    <p v-if="error && !remote" role="alert" class="p-error">{{ error }}</p>
    <p v-if="success" role="status" class="p-success">{{ success }}</p>
    <Btn v-if="error && !loaded" @click="load">重新读取</Btn>
    <section v-if="remote" class="p-panel p-stack">
      <h2>另一窗口已保存修订 {{ remote.revision }}</h2>
      <p role="alert">
        当前输入已保留。{{
          differences.length ? '请核对以下差异，选择保留哪份内容。' : '两份内容相同，仅修订号有变化。'
        }}
      </p>
      <ConfigDiff :changes="differences" />
      <p v-if="remote.config.brief" class="p-muted">
        保留本地输入时将同时保留新修订的创建来源、禁令与待确认问题。
      </p>
      <div class="p-row">
        <Btn @click="acceptBase">保留本地修改并重新检查</Btn>
        <Btn @click="remote && replaceDraft(remote)">舍弃本地修改，载入新修订</Btn>
      </div>
    </section>
    <template v-if="loaded">
      <CreationPanel
        kind="agent"
        :draft="{ agentId, draftId, revision: draft.revision }"
        :current-title="draft.title"
        :current-prompt="draft.config.prompt"
        :brief="draft.config.brief"
        :bound-tools="draft.config.tools"
        :select="pickCapability"
        :samples="samplesLoaded ? sampleSet.items : undefined"
        @sample="addSample"
        :blocked="
          saving || (dirty && '请先保存手工修改，再处理建议') || (!!remote && '请先核对服务器上的新修订')
        "
        @saved="refreshCreation"
        @refresh="refreshCreation()"
        @matched="planChanged"
      />
      <label class="p-field"
        >助手名称<NInput v-model:value="draft.title" maxlength="100" placeholder="例如  仓储复核员"
      /></label>
      <BriefEditor
        v-if="draft.config.brief"
        v-model="draft.config.brief"
        :draft="draft"
        :reason="ready || gate"
      />
      <DraftResources ref="resources" v-model="draft.config" :options="options" :agent-id="agentId" />
      <section v-if="samplesLoaded" class="p-panel p-stack">
        <div class="p-between">
          <h2>测试题集 · 修订 {{ sampleSet.revision }}</h2>
          <div class="p-row">
            <Btn :why="saving || samplePending" @click="refreshSamples">重新读取题集</Btn>
            <template v-if="can('agents.setSamples')">
              <Btn
                :why="saving || (sampleSet.items.length >= 100 && '已达 100 题，请先移除旧题')"
                @click="sampleSet.items.push({ id: requestId(), question: '', contains: '', required: true })"
                ><Plus />添加测试题</Btn
              >
              <Btn :why="sampleSaveReason" @click="persistSamples">
                {{ waitingSamples ? '按原操作号核对题集' : '保存题集' }}
              </Btn>
            </template>
          </div>
        </div>
        <p class="p-muted">
          助手编号 <code>{{ agentId }}</code> · 同一助手共用题集。改题后须重新试跑。
        </p>
        <p class="p-muted">保留题由另一位有核题权限的成员在「独立核题」维护。请向对方提供助手编号。</p>
        <p v-if="waitingSamples" class="p-muted" role="status">
          上次保存结果未知。只核对操作号
          <code>{{ waitingSamples.key }}</code>，后续修改请在核对完成后另行保存。
        </p>
        <p v-if="outdated" class="p-error" role="alert">{{ changedMessage }}</p>
        <article v-for="(sample, index) in sampleSet.items" :key="sample.id" class="p-stack example">
          <div class="p-row">
            <strong>第 {{ index + 1 }} 题</strong>
            <span v-if="sample.holdout" class="p-badge">独立保留题 · 必过</span>
            <span v-else-if="sample.origin" class="p-badge"
              >已选生成题 · {{ sample.origin.creationId }} 第 {{ sample.origin.batch }} 批第
              {{ sample.origin.index + 1 }} 题</span
            >
            <span v-else class="p-muted">人工题</span>
          </div>
          <p v-if="sample.holdout || sample.origin || !can('agents.setSamples')">
            {{ sample.question }} · {{ sample.check ? '核题说明' : '回答须包含' }}「{{ sample.contains }}」
          </p>
          <div v-if="can('agents.setSamples') && !sample.holdout" class="p-form">
            <template v-if="!sample.origin">
              <label class="p-field"
                >问题 {{ index + 1 }}<NInput v-model:value="sample.question" maxlength="5000"
              /></label>
              <label class="p-field"
                >回答须包含<NInput v-model:value="sample.contains" maxlength="500"
              /></label>
            </template>
            <label class="p-field"
              >要求<BaseSelect
                :value="sample.required === undefined ? '' : String(sample.required)"
                @update:value="sample.required = $event === '' ? undefined : $event === 'true'"
                :options="[
                  { value: '', label: '沿用企业要求' },
                  { value: 'true', label: '必过' },
                  { value: 'false', label: '选填' },
                ]"
            /></label>
          </div>
          <TrialEvidence
            v-if="sample.check"
            :check="sample.check"
            :result="!outdated && !dirty && !changedSet ? results['sample-' + sample.id] : undefined"
          />
          <p v-if="waitingTrials['sample-' + sample.id]" role="status" class="p-muted">
            结果待核对。再次操作沿用原试跑方式和操作号
            <code>{{ waitingTrials['sample-' + sample.id].change.requestId }}</code>。
          </p>
          <div class="p-row">
            <Btn v-if="can('agents.trial')" :why="trialReason(sample)" @click="trial(index)"
              ><FlaskConical />{{
                waitingTrials['sample-' + sample.id]
                  ? '按原号核对本题'
                  : sample.check
                    ? '隔离试跑本题'
                    : '试跑本题'
              }}</Btn
            >
            <Btn v-if="can('agents.setSamples') && !sample.holdout" :why="saving" @click="removeSample(index)"
              ><Trash2 />移除</Btn
            >
            <Btn
              v-if="running === 'sample-' + sample.id"
              :why="confirming && '完整回答已收到，正在核对回执，请稍候'"
              @click="stopTrial"
              ><Square />{{ waitingTrials['sample-' + sample.id] ? '停止核对' : '停止试跑' }}</Btn
            >
            <p v-if="results['sample-' + sample.id] && !changedSet && !dirty && !outdated" role="status">
              {{ trialState[results['sample-' + sample.id].state] }} ·
              {{ results['sample-' + sample.id].delivery === 'stream' ? '流式' : '整段'
              }}{{ results['sample-' + sample.id].delivery !== draft.config.delivery ? '（仅供比较）' : '' }}
              <template v-if="!sample.check"> · {{ results['sample-' + sample.id].answer }}</template>
            </p>
          </div>
        </article>
      </section>
      <section v-if="can('agents.trial') || can('agents.submit')" class="p-panel p-stack">
        <h2>试跑与送审</h2>
        <p class="p-muted">试跑按当前草稿、题集和回答方式留证。修改后需要重新核验。</p>
        <template v-if="can('agents.trial')">
          <label class="p-field"
            >试跑回答方式<BaseSelect
              v-model:value="mode"
              :options="[
                { value: '', label: '跟随草稿' },
                { value: 'stream', label: '流式返回' },
                { value: 'whole', label: '整段返回' },
              ]"
          /></label>
          <p v-if="mode && mode !== draft.config.delivery" class="p-muted">
            回答方式与草稿不同。本次结果仅供比较，不能作为当前稿送审依据。
          </p>
          <label class="p-field"
            >试跑问题<NInput
              type="textarea"
              v-model:value="question"
              maxlength="5000"
              :rows="2"
              placeholder="输入一条需要助手回答的问题"
            />
          </label>
          <div class="p-row">
            <Btn
              :why="ready || (outdated && changedMessage) || (!question.trim() && '请输入试跑问题')"
              @click="trial()"
              ><FlaskConical />试跑当前稿</Btn
            >
            <Btn
              v-if="running === 'manual'"
              :why="confirming && '完整回答已收到，正在核对回执，请稍候'"
              @click="stopTrial"
              ><Square />停止试跑</Btn
            >
          </div>
          <p v-if="stopped" role="status">{{ stopped }}</p>
          <div v-if="results.manual && !dirty && !changedSet" class="p-stack" role="status">
            <strong
              >{{ trialState[results.manual.state] }} ·
              {{ results.manual.delivery === 'stream' ? '流式' : '整段' }}</strong
            >
            <p>{{ results.manual.answer }}</p>
            <small>试跑编号 {{ results.manual.runId }}</small>
          </div>
        </template>
        <div v-if="gate || gateInfo" class="p-between">
          <p role="status" class="p-muted">{{ gate || gateInfo }}</p>
          <Btn :why="saving" @click="recheck++">重新核对</Btn>
        </div>
        <div v-if="can('agents.submit')" class="p-between">
          <NCheckbox v-if="can('agents.reserve')" v-model:checked="reserve"
            >提前预留版号，仅用于申请授权</NCheckbox
          >
          <Btn
            type="primary"
            :why="ready || gate || (!!review && '此修订已送审，请在审核中心核对进度')"
            @click="submit"
            ><Send />提交审核</Btn
          >
        </div>
        <p v-if="review" role="status">
          审核编号 {{ review.reviewId }} · 需 {{ review.votesRequired }} 人审核
          {{ review.reservedVersion ? ' · 预留 v' + review.reservedVersion : '' }}
        </p>
        <Btn v-if="review && can('agents.reviewList')" @click="go('reviews')">去审核中心</Btn>
      </section>
    </template>
  </div>
</template>
<style scoped>
.editor {
  max-width: 1060px;
}
.editor h1 {
  margin-top: 14px;
}
.example {
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
</style>
