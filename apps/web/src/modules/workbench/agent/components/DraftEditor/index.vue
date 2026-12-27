<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import { ArrowLeft, FlaskConical, Plus, Save, Send, Square, Trash2 } from '@lucide/vue'
import type {
  AgentReview,
  AgentSamples,
  DraftContent,
  EditorOptions,
  TrialResult,
} from '@mira/contracts/agent-studio'
import { can, explain, PlatformError, requestId } from '../../../../../utils/request/platform'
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
import { toolLabel } from '../../../tasks/public'
import { draftDifferences, newConfig, runReason, sampleIssue } from '../../studio'
import DraftResources from '../DraftResources/index.vue'

const { busy, run, error, success } = useOperation()
const [, , givenAgent, givenDraft] = current.value.split('/')
const agentId = givenAgent || requestId(),
  draftId = givenDraft || requestId()
const loaded = ref(false),
  draft = ref<DraftContent>({ title: '', revision: 0, config: {} })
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
const mode = ref<'' | 'whole' | 'stream'>('')
const running = ref(''),
  confirming = ref(false),
  stopped = ref('')
let active: AbortController | undefined
const gate = ref(''),
  gateInfo = ref(''),
  recheck = ref(0)
const outdated = ref(false)
const changedMessage = '题集已在其他窗口更新，请重新读取题集后核对'
const dirty = computed(() => loaded.value && JSON.stringify(draft.value) !== saved.value)
const changedSet = computed(
  () => samplesLoaded.value && JSON.stringify(sampleSet.value) !== storedSamples.value,
)
const saving = computed(() => busy.value && '正在处理，请稍候')
const ready = computed(
  () =>
    saving.value ||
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
      if (outdated.value) gate.value = changedMessage
      else if (status.missingRequired)
        gate.value = `还有 ${status.missingRequired} 道必过题，请用${modeName}回答完成试跑后再送审`
      else if (status.needsTrial) gate.value = `请先按草稿的${modeName}方式完成一次试跑`
      else {
        gate.value = ''
        gateInfo.value = status.verified ? '本稿已通过试跑检查' : '本稿尚未验证，当前规则允许送审'
      }
    } catch (cause) {
      if (!controller.signal.aborted) gate.value = explain(cause)
    }
  },
)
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
    } else replaceDraft({ title: '', revision: 0, config: newConfig(initial) })
    loaded.value = true
  })
}
onMounted(load)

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
      if (cause instanceof PlatformError && cause.code === 'REVISION_CONFLICT' && can('agents.draft'))
        remote.value = await readDraft({ agentId, draftId })
      throw cause
    }
  }, '草稿已保存')
}
function acceptBase() {
  if (!remote.value) return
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
  return run(async () => {
    const before: AgentSamples = JSON.parse(JSON.stringify(sampleSet.value))
    const revision = await saveSamples(agentId, before, key('samples', before).requestId)
    storedSamples.value = JSON.stringify({ ...before, revision })
    sampleSet.value.revision = revision
    results.value = {}
    commands.clear()
  }, '题集已更新，请重新试跑')
}
function testedKey(op: string, data: unknown) {
  const revision = sampleSet.value.revision
  return {
    ...key(op, [data, revision]),
    ...(samplesLoaded.value ? { expectedSampleRevision: revision } : {}),
  }
}
function trial(index?: number) {
  if (ready.value || outdated.value) return
  return run(async () => {
    const sample = index === undefined ? undefined : sampleSet.value.items[index]
    const row = sample ? 'sample-' + sample.id : 'manual'
    const test = {
      ...(sample ? { sampleId: sample.id } : { question: question.value }),
      ...(mode.value ? { delivery: mode.value } : {}),
    }
    const op = 'trial-' + row
    const change = testedKey(op, test)
    const controller = new AbortController()
    active = controller
    running.value = row
    stopped.value = ''
    delete results.value[row]
    try {
      const result = await testDraft(change, test, controller.signal, (progress, last) => {
        results.value[row] = progress
        confirming.value = last
      })
      results.value[row] = result
      if (result.state !== 'unknown' && result.state !== 'pending') commands.delete(op)
    } catch (cause) {
      delete results.value[row]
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
        <Btn class="secondary" @click="go('agents/drafts')"><ArrowLeft />我的草稿</Btn>
        <h1>{{ draft.revision ? '编辑助手' : '创建助手' }}</h1>
        <p>
          {{ draft.revision ? '草稿修订 ' + draft.revision : '可以先保存名称，稍后补齐配置。'
          }}{{ dirty ? ' · 有未保存修改' : '' }}
        </p>
      </div>
      <Btn
        v-if="loaded"
        class="primary"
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
    <Btn v-if="error && !loaded" class="secondary" @click="load">重新读取</Btn>
    <section v-if="remote" class="p-panel p-stack">
      <h2>另一窗口已保存修订 {{ remote.revision }}</h2>
      <p role="alert">
        当前输入已保留。{{
          differences.length ? '请核对以下差异，选择保留哪份内容。' : '两份内容相同，仅修订号有变化。'
        }}
      </p>
      <div v-for="change in differences" :key="change.name" class="p-stack example">
        <strong>{{ change.name }}</strong>
        <div class="p-grid">
          <div>
            <span class="p-muted">当前输入</span>
            <pre>{{ change.mine }}</pre>
          </div>
          <div>
            <span class="p-muted">服务器新修订</span>
            <pre>{{ change.saved }}</pre>
          </div>
        </div>
      </div>
      <div class="p-row">
        <Btn class="secondary" @click="acceptBase">保留本地修改并重新检查</Btn>
        <Btn class="secondary" @click="remote && replaceDraft(remote)">舍弃本地修改，载入新修订</Btn>
      </div>
    </section>
    <template v-if="loaded">
      <label class="p-field"
        >助手名称<input v-model="draft.title" maxlength="100" placeholder="例如  仓储复核员"
      /></label>
      <DraftResources v-model="draft.config" :options="options" />
      <section v-if="samplesLoaded" class="p-panel p-stack">
        <div class="p-between">
          <h2>测试题集 · 修订 {{ sampleSet.revision }}</h2>
          <div class="p-row">
            <Btn class="secondary" :why="saving" @click="refreshSamples">重新读取题集</Btn>
            <template v-if="can('agents.setSamples')">
              <Btn
                class="secondary"
                :why="saving || (sampleSet.items.length >= 100 && '已达 100 题，请先移除旧题')"
                @click="sampleSet.items.push({ id: requestId(), question: '', contains: '', required: true })"
                ><Plus />添加测试题</Btn
              >
              <Btn
                class="secondary"
                :why="saving || sampleIssue(sampleSet.items) || (!changedSet && '当前题集尚未修改')"
                @click="persistSamples"
                >保存题集</Btn
              >
            </template>
          </div>
        </div>
        <p class="p-muted">题集由同一助手的草稿共用。题目有改动时，需要重新取得试跑结果。</p>
        <article v-for="(sample, index) in sampleSet.items" :key="sample.id" class="p-stack example">
          <template v-if="can('agents.setSamples')">
            <div class="p-form">
              <label class="p-field"
                >问题 {{ index + 1 }}<input v-model="sample.question" maxlength="5000"
              /></label>
              <label class="p-field">回答须包含<input v-model="sample.contains" maxlength="500" /></label>
              <label class="p-field"
                >要求<select v-model="sample.required">
                  <option :value="undefined">沿用企业要求</option>
                  <option :value="true">必过</option>
                  <option :value="false">选填</option>
                </select></label
              >
            </div>
          </template>
          <p v-else>{{ sample.question }} · 预期包含「{{ sample.contains }}」</p>
          <div class="p-row">
            <Btn
              v-if="can('agents.trial')"
              class="secondary"
              :why="ready || (outdated && changedMessage)"
              @click="trial(index)"
              ><FlaskConical />试跑本题</Btn
            >
            <Btn
              v-if="can('agents.setSamples')"
              class="secondary"
              :why="saving"
              @click="sampleSet.items.splice(index, 1)"
              ><Trash2 />移除</Btn
            >
            <Btn
              v-if="running === 'sample-' + sample.id"
              class="secondary"
              :why="confirming && '完整回答已收到，正在核对回执，请稍候'"
              @click="stopTrial"
              ><Square />停止试跑</Btn
            >
            <p v-if="results['sample-' + sample.id] && !changedSet && !dirty" role="status">
              {{ trialState[results['sample-' + sample.id].state] }} ·
              {{ results['sample-' + sample.id].delivery === 'stream' ? '流式' : '整段'
              }}{{
                results['sample-' + sample.id].delivery !== draft.config.delivery ? '（仅供比较）' : ''
              }}
              · {{ results['sample-' + sample.id].answer }}
            </p>
          </div>
        </article>
      </section>
      <section v-if="can('agents.trial') || can('agents.submit')" class="p-panel p-stack">
        <h2>试跑与送审</h2>
        <p class="p-muted">试跑按当前草稿、题集和回答方式留证。修改后需要重新核验。</p>
        <template v-if="can('agents.trial')">
          <label class="p-field"
            >试跑回答方式<select v-model="mode">
              <option value="">跟随草稿</option>
              <option value="stream">流式返回</option>
              <option value="whole">整段返回</option>
            </select></label
          >
          <p v-if="mode && mode !== draft.config.delivery" class="p-muted">
            回答方式与草稿不同。本次结果仅供比较，不能作为当前稿送审依据。
          </p>
          <label class="p-field"
            >试跑问题<textarea
              v-model="question"
              maxlength="5000"
              rows="2"
              placeholder="输入一条需要助手回答的问题"
            />
          </label>
          <div class="p-row">
            <Btn
              class="secondary"
              :why="ready || (outdated && changedMessage) || (!question.trim() && '请输入试跑问题')"
              @click="trial()"
              ><FlaskConical />试跑当前稿</Btn
            >
            <Btn
              v-if="running === 'manual'"
              class="secondary"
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
          <Btn class="secondary" :why="saving" @click="recheck++">重新核对</Btn>
        </div>
        <div v-if="can('agents.submit')" class="p-between">
          <label v-if="can('agents.reserve')"
            ><input v-model="reserve" type="checkbox" /> 提前预留版号，仅用于申请授权</label
          >
          <Btn
            class="primary"
            :why="ready || gate || (!!review && '此修订已送审，请在审核中心核对进度')"
            @click="submit"
            ><Send />提交审核</Btn
          >
        </div>
        <p v-if="review" role="status">
          审核编号 {{ review.reviewId }} · 需 {{ review.votesRequired }} 人审核
          {{ review.reservedVersion ? ' · 预留 v' + review.reservedVersion : '' }}
        </p>
        <Btn v-if="review && can('agents.reviewList')" class="secondary" @click="go('reviews')"
          >去审核中心</Btn
        >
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
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 260px;
  overflow: auto;
}
</style>
