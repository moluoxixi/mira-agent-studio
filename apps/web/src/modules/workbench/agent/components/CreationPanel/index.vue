<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NInput } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import { computed, onScopeDispose, ref, watch } from 'vue'
import type { AgentBrief } from '@mira/contracts/agent-brief'
import type { AgentSample, AgentTool } from '@mira/contracts/agent-studio'
import type { CapabilityDescription } from '@mira/contracts/capabilities'
import type { MatchingPlan } from '@mira/contracts/matching'
import { mcpMaterialWarning, type McpFormSuggestion } from '@mira/contracts/creation'
import { ChevronRight, Sparkles } from '@lucide/vue'
import type {
  CreationDraft,
  CreationField,
  CreationKind,
  CreationProgress,
  SkillDraftPin,
} from '@mira/contracts/creation'
import { can, explain, PlatformError, requestId } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { useUnsaved } from '../../../../../composables/useUi'
import { go } from '../../../../../router/navigation'
import { managementFor } from '../../../../management/gateway/public'
import { yuan } from '../../../../management/usage/public'
import { creationCommand, readCreation } from '../../client'
import MatchingPanel from '../MatchingPanel/index.vue'
import DependencyPanel from '../DependencyPanel/index.vue'

const props = defineProps<{
  kind: CreationKind
  mcpSource?: string
  draft?: CreationDraft
  skillDraft?: SkillDraftPin
  currentTitle?: string
  currentPrompt?: string
  brief?: AgentBrief
  boundTools?: AgentTool[]
  samples?: AgentSample[]
  select?: (item: CapabilityDescription, keep: () => boolean) => Promise<string>
  blocked?: string | false
}>()
const emit = defineEmits<{
  saved: [draft: CreationDraft]
  skillSaved: [draft: SkillDraftPin]
  refresh: []
  matched: []
  sample: [sample: Required<Pick<AgentSample, 'question' | 'contains' | 'origin'>>]
}>()
const visible = computed(
  () =>
    can('creation.read') &&
    (props.kind === 'agent'
      ? can('agents.draft') && can('agents.save')
      : props.kind === 'skill'
        ? can('skills.save')
        : can('onboarding.verifyTools') && managementFor(can).includes('tools.manage')),
)
const headings = { agent: '让 AI 帮我配置', skill: '技能创建进度', mcp: '让 AI 帮我配置 MCP' }
const fields = { title: '助手名称', prompt: '职责', instructions: '交付说明' }
const statuses: Record<CreationProgress['state'], string> = {
  editing: '可编辑',
  reserved: '等待确认发送',
  generating: '正在生成',
  ready: '请比较建议',
  completed: '本批已处理',
  failed: '建议不可用',
  unknown: '用量待核对',
  cancelled: '已取消',
  expired: '本批已过期',
  changed: '原稿已修改',
}
const { busy, run, error } = useOperation()
const progress = ref<CreationProgress>()
const key = ref('')
const plan = ref<MatchingPlan>()
const restoreEpoch = ref(0)
watch(
  () => props.brief?.source.creationId,
  (id) => {
    if (id && !progress.value && !key.value) key.value = id
  },
  { immediate: true },
)
watch(
  [
    () => progress.value?.creationId,
    () => progress.value?.revision,
    () => props.draft?.agentId,
    () => props.draft?.draftId,
    () => props.draft?.revision,
  ],
  () => {
    plan.value = undefined
  },
  { flush: 'sync' },
)
function sampleReason(question: string) {
  return (
    decideReason.value ||
    (!props.samples && '请先采纳名称或保存原稿，再加入题集') ||
    (props.samples && props.samples.length >= 100 && '请先移除一道旧题，最多 100 道') ||
    (props.samples?.some((row) => row.question === question) &&
      '题集已有这个问题，请保留原题或核对后选择另一题')
  )
}
function queueSample(index: number) {
  const current = progress.value
  const sample = current?.support?.samples?.[index]
  if (
    closed ||
    !visible.value ||
    !can('agents.samples') ||
    !can('agents.setSamples') ||
    !current?.batch ||
    !['ready', 'completed'].includes(current.state) ||
    !sample ||
    sampleReason(sample.question)
  )
    return
  emit('sample', { ...sample, origin: { creationId: current.creationId, batch: current.batch, index } })
}

const goal = ref(''),
  forbidden = ref(''),
  modelId = ref(''),
  modelVersion = ref(1)
const sending = ref(false)
let closed = false
let readNumber = 0
let retry = { signature: '', requestId: '' }
onScopeDispose(() => {
  closed = true
})
const sameDraft = computed(() => {
  if (progress.value?.skillDraft) return props.skillDraft?.id === progress.value.skillDraft.id
  const draft = progress.value?.draft
  return !draft || (props.draft?.agentId === draft.agentId && props.draft.draftId === draft.draftId)
})
const draftMoved = computed(
  () => sameDraft.value && !!progress.value?.draft && props.draft?.revision !== progress.value.draft.revision,
)
const different = computed(
  () =>
    !sameDraft.value &&
    !!(props.draft?.revision || progress.value?.draft?.revision || progress.value?.skillDraft),
)
const edits = computed(
  () =>
    progress.value && (progress.value.goal !== goal.value || progress.value.forbidden !== forbidden.value),
)
const changed = computed(() => edits.value ?? !!(goal.value || forbidden.value))
useUnsaved(() => changed.value)
const waiting = computed(() => busy.value && '正在读取或保存，完成后可继续')
const locked = computed(
  () =>
    waiting.value ||
    (sending.value && '正在发送，完成后可继续，也可取消本次创建') ||
    props.blocked ||
    (different.value && '请打开原稿，在对应稿件上继续'),
)
const goalReason = computed(
  () =>
    locked.value ||
    (!goal.value.trim() && '请填写创建目标') ||
    (props.kind === 'mcp' && mcpMaterialWarning(goal.value + '\n' + forbidden.value)) ||
    false,
)
const mcpSourceReason = computed(() => {
  if (locked.value) return locked.value
  if (!props.mcpSource) return '请先在接入表单选择已获准的操作'
  if (goal.value.includes(props.mcpSource)) return '目标已有此操作，切换操作后可再次带入'
  return goal.value.length + props.mcpSource.length + 1 > 4096 && '请精简目标，为操作说明留出空间'
})
function includeMcpSource() {
  if (props.mcpSource && !mcpSourceReason.value)
    goal.value = [goal.value, props.mcpSource].filter(Boolean).join('\n')
}
const decideReason = computed(
  () =>
    locked.value ||
    (edits.value && '先保存或还原目标，再核对本批建议') ||
    (progress.value?.skillDraft &&
      (props.skillDraft?.revision !== progress.value.skillDraft.revision ||
        props.skillDraft.digest !== progress.value.skillDraft.digest) &&
      '技能原稿已变，请刷新创建进度后重新比较') ||
    (draftMoved.value && '草稿已变，请先保存目标与当前修订'),
)
const prepareReason = computed(
  () =>
    decideReason.value ||
    (!/^[\w-]{1,96}$/.test(modelId.value) && '请填写获准辅助创建的模型编号') ||
    ((!Number.isSafeInteger(modelVersion.value) || modelVersion.value < 1) && '请填写正整数版本号'),
)
const generative = computed(() => props.kind !== 'skill' || !!progress.value?.skillDraft)
const manual = computed(() => generative.value && (!can('creation.generate') || !can('models.use')))
const active = computed(() => progress.value && progress.value.state !== 'cancelled')
const pending = computed(() => progress.value?.call?.billing === 'sent')
function commandId(op: string, body: object) {
  const signature = JSON.stringify([op, body])
  if (retry.signature !== signature) retry = { signature, requestId: requestId() }
  return retry.requestId
}
function clear() {
  readNumber++
  restoreEpoch.value = 0
  progress.value = undefined
  error.value = key.value = goal.value = forbidden.value = modelId.value = ''
  modelVersion.value = 1
  retry = { signature: '', requestId: '' }
}
function reset() {
  if (changed.value && !window.confirm('创建目标尚未保存，确定舍弃本次修改吗？')) return
  clear()
}
async function refresh(replace = false) {
  const scope = ++readNumber
  const previous = [goal.value, forbidden.value]
  const next = await readCreation(key.value).catch((cause) => {
    if (scope === readNumber && cause instanceof PlatformError && [401, 403, 404].includes(cause.status))
      clear()
    throw cause
  })
  if (closed || scope !== readNumber || next.creationId !== key.value) return
  if (next.kind !== props.kind) throw Error('创建种类不一致，请进入相应的创建页面恢复')
  if ((replace || !changed.value) && previous[0] === goal.value && previous[1] === forbidden.value) {
    goal.value = next.goal
    forbidden.value = next.forbidden
  }
  if (next.call) {
    modelId.value = next.call.modelId
    modelVersion.value = next.call.modelVersion
  }
  progress.value = next
  return next
}
function restore() {
  if (changed.value && !window.confirm('确定舍弃未保存的创建目标，重新读取吗？')) return
  return run(async () => {
    const next = await refresh(true)
    if (next?.draft && sameDraft.value && !draftMoved.value) restoreEpoch.value++
  })
}
function start() {
  if (goalReason.value) return
  return run(async () => {
    key.value ||= requestId()
    const values = { creationId: key.value, goal: goal.value, forbidden: forbidden.value }
    const target =
      props.kind === 'agent'
        ? { kind: props.kind, draft: props.draft! }
        : props.kind === 'skill' && props.skillDraft
          ? { kind: props.kind, skillDraft: props.skillDraft }
          : { kind: props.kind }
    await creationCommand('start', {
      ...values,
      ...target,
      requestId: commandId('start', { ...values, ...target }),
    })
    if (!closed) await refresh(values.goal === goal.value && values.forbidden === forbidden.value)
  })
}
function change() {
  const row = progress.value!
  return { creationId: row.creationId, expectedRevision: row.revision }
}
function revise(keepSuggestions = false) {
  if (goalReason.value) return
  return run(async () => {
    const body = {
      ...change(),
      goal: goal.value,
      forbidden: forbidden.value,
      ...(props.draft && { draftRevision: props.draft.revision }),
      ...(props.skillDraft &&
        progress.value?.skillDraft && {
          draftRevision: props.skillDraft.revision,
          draftDigest: props.skillDraft.digest,
        }),
      ...(keepSuggestions && { keepSuggestions: true as const }),
    }
    await creationCommand('revise', { ...body, requestId: commandId('revise', body) })
    if (!closed) await refresh(body.goal === goal.value && body.forbidden === forbidden.value)
  })
}
function prepare(focus?: 'instructions') {
  return run(async () => {
    const body = {
      ...change(),
      step: 'prepare' as const,
      ...(focus && { focus }),
      modelId: modelId.value,
      modelVersion: modelVersion.value,
    }
    try {
      await creationCommand('generate', { ...body, requestId: commandId('generate', body) })
    } catch (cause) {
      throw Error(explain(cause) + ' 请核对辅助创建授权和预算，仍可手工编辑。')
    }
    if (!closed) await refresh()
  })
}
async function send() {
  if (sending.value || decideReason.value || progress.value?.state !== 'reserved') return
  const body = { ...change(), step: 'send' as const, batch: progress.value.batch! }
  sending.value = true
  error.value = ''
  try {
    await creationCommand('generate', { ...body, requestId: commandId('generate', body) })
    if (!closed && active.value) await refresh()
  } catch (cause) {
    if (!closed && active.value) error.value = explain(cause) + ' 请按创建号刷新，核对原调用后再操作。'
  } finally {
    sending.value = false
  }
}
function cancel() {
  return run(async () => {
    if (sending.value) {
      const batch = progress.value?.batch
      const next = await refresh()
      if (!next || next.batch !== batch || next.state === 'cancelled') return
    }
    const body = change()
    await creationCommand('cancel', { ...body, requestId: commandId('cancel', body) })
    if (!closed) await refresh(true)
  })
}
function decide(field: CreationField, accept: boolean) {
  return run(async () => {
    const row = progress.value!
    const body = {
      ...change(),
      batch: row.batch!,
      draftRevision: row.draft!.revision,
      accepted: accept ? [field] : [],
      rejected: accept ? [] : [field],
    }
    const receipt = await creationCommand('accept', { ...body, requestId: commandId('accept', body) })
    if (closed) return
    if (accept && receipt.draft) emit('saved', receipt.draft)
    await refresh()
  })
}
async function decideMcp(suggestion?: McpFormSuggestion) {
  const row = progress.value
  if (
    !row?.batch ||
    !row.mcpSuggestion ||
    !visible.value ||
    !can('creation.accept') ||
    decideReason.value ||
    (suggestion && suggestion !== row.mcpSuggestion)
  )
    return false
  const batch = row.batch
  let accepted = false
  await run(async () => {
    if (row.state === 'ready') {
      const body = { ...change(), batch, mcpDecision: suggestion ? 'apply' : 'reject' } as const
      await creationCommand('accept', { ...body, requestId: commandId('accept', body) })
    }
    if (closed) return
    const next = await refresh()
    accepted =
      !!suggestion &&
      next?.state === 'completed' &&
      next.batch === batch &&
      next.origin === row.origin &&
      next.revision === row.revision + (row.state === 'ready' ? 1 : 0) &&
      !!next.mcpSuggestion &&
      !edits.value &&
      visible.value &&
      can('creation.accept')
  })
  return accepted
}
function decideFiles(accepted: string[], rejected: string[]) {
  const progressAtClick = progress.value
  const pin = progressAtClick?.skillDraft
  if (!pin || !progressAtClick?.batch || !can('creation.accept') || decideReason.value) return
  const body = {
    ...change(),
    batch: progressAtClick.batch,
    draftRevision: pin.revision,
    draftDigest: pin.digest,
    accepted,
    rejected,
  }
  return run(async () => {
    const receipt = await creationCommand('accept', { ...body, requestId: commandId('accept', body) })
    if (closed) return
    if (receipt.skillDraft?.id !== pin.id) throw Error('技能修订回执不一致，请重新读取创建进度。')
    if (accepted.length) emit('skillSaved', receipt.skillDraft)
    await refresh()
  })
}
function dependencyAccepted(revision: number) {
  if (!sameDraft.value || !progress.value?.draft) return
  emit('refresh')
  return run(async () => {
    const next = await refresh()
    if (next?.draft?.revision === revision) restoreEpoch.value++
  })
}
function openOriginal() {
  const draft = progress.value!.draft!
  go('agents/edit/' + draft.agentId + '/' + draft.draftId)
}
</script>

<template>
  <details v-if="visible" class="p-panel creation">
    <summary class="p-row">
      <ChevronRight class="arrow" /><Sparkles />
      {{ headings[kind] }}
      <span v-if="progress" class="p-badge">{{ statuses[progress.state] }}</span>
    </summary>
    <div class="p-stack contents">
      <p v-if="kind === 'agent' && !progress" class="p-muted">
        说说要解决的问题、交给谁、范围与时间口径。先核对费用，再决定是否生成。也可以直接在下方手工起草。
      </p>
      <div v-if="!progress" class="p-row">
        <label class="p-field"
          >已有创建号<TrimInput v-model="key" maxlength="96" placeholder="输入原号继续"
        /></label>
        <Btn :why="waiting || (!/^[\w-]{1,96}$/.test(key) && '请输入正确的创建号')" @click="restore"
          >恢复进度</Btn
        >
      </div>
      <template v-else>
        <div class="p-between">
          <p>
            创建号 <code>{{ progress.creationId }}</code> · 修订 {{ progress.revision }}
          </p>
          <Btn :why="waiting" @click="run(() => refresh())">刷新进度</Btn>
        </div>
        <p class="p-muted">请保留创建号，离开后可在原空间继续。</p>
        <p v-if="progress.draft">
          原稿 {{ progress.draft.draftId }} ·
          {{ progress.draft.revision ? '修订 ' + progress.draft.revision : '尚未建稿' }}
        </p>
        <p v-if="progress.skillDraft" class="p-muted">
          技能 {{ progress.skillDraft.id }} · 修订 {{ progress.skillDraft.revision }} · 摘要
          <code>{{ progress.skillDraft.digest }}</code>
        </p>
        <p v-if="progress.skillDraft && different">请先打开对应的本人技能草稿，再刷新进度。</p>
        <p v-if="progress.preserved?.length" class="p-muted">
          已保留人工修改或采纳的文件：{{ progress.preserved.join('、') }}
        </p>
        <Btn v-if="different && progress.draft?.revision" :why="waiting || blocked" @click="openOriginal"
          >打开原稿</Btn
        >
        <p v-if="draftMoved && progress.state !== 'changed'" role="status">
          草稿已保存新修订。请在下方保存目标与当前修订，再按当前条件匹配。
        </p>
        <p v-if="progress.state === 'changed'" role="status">
          原稿已有更新，请核对当前草稿并保存目标，以保留手工改动。
          <Btn :why="locked" @click="emit('refresh')">重新读取草稿</Btn>
          <Btn
            v-if="
              progress.skillDraft &&
              progress.batch &&
              progress.call?.billing === 'settled' &&
              can('creation.revise')
            "
            :why="
              locked ||
              (edits && '目标已改，请还原后再合并建议') ||
              (progress.skillDraft.revision === skillDraft?.revision && '请先重新读取草稿，核对手工修改')
            "
            @click="revise(true)"
          >
            保留手改文件，重新比较其余建议
          </Btn>
        </p>
        <div v-if="progress.call" class="call p-stack">
          <p v-if="progress.focus === 'instructions'">
            本次只重写交付说明，保留助手名称、手写角色与所选资源。
          </p>
          <strong
            >模型调用号 <code>{{ progress.origin }}</code> · 第 {{ progress.batch }} 批</strong
          >
          <p>
            处理方 {{ progress.call.processor }} · 模型 {{ progress.call.modelId }} 第
            {{ progress.call.modelVersion }} 版
          </p>
          <p>
            付款人 {{ progress.call.payer }} · 空间 {{ progress.call.space }} · 上限
            {{ yuan(progress.call.maxE8) }} 元
          </p>
          <p v-if="progress.call.billing === 'settled'">已结算 {{ yuan(progress.call.amountE8!) }} 元</p>
          <p v-else-if="progress.call.billing === 'released'">未发出，预留已释放。</p>
          <p v-else-if="pending" role="status">
            请求已发出，费用待核对。请保留原调用号供人工核账，勿换号重试。仍可手动编辑原稿。
          </p>
          <p v-else>已预留额度，须在 {{ new Date(progress.call.expiresMs).toLocaleString() }} 前确认。</p>
        </div>
      </template>
      <p v-if="error" role="alert" class="p-error">{{ error }}</p>
      <p v-if="manual || progress?.state === 'failed'" role="status">
        暂时无法使用建议，请核对模型、辅助创建授权与返回内容。仍可手工编辑草稿。
      </p>
      <p v-if="progress?.state === 'expired'">建议或预留已过期。请重新核对目标和预算后再生成。</p>
      <p v-if="progress?.state === 'completed' && kind !== 'mcp'">本批没有更多差异，已确认的内容会保留。</p>
      <p v-if="progress?.confirmed.length">
        已保留 {{ progress.confirmed.map((field) => fields[field]).join('、') }}
      </p>
      <template
        v-if="progress && (progress.state === 'reserved' || pending || progress.state === 'cancelled')"
      >
        <p>目标　{{ progress.goal }}</p>
        <p>禁止操作　{{ progress.forbidden || '未填写' }}</p>
        <template v-if="progress.state === 'reserved' && !manual">
          <p>只向上述处理方发送目标和禁止操作。原稿不会发出，生成后按实际用量计费。</p>
          <Btn type="primary" :why="decideReason" @click="send">确认并发送</Btn>
        </template>
      </template>
      <template v-else>
        <p v-if="kind === 'skill' && !progress" class="p-muted">
          {{
            skillDraft
              ? '将以上次保存的本人技能修订为基稿，只发送目标和禁止操作。请说明输入、预期结果、不适用情形和已确认的规则。'
              : '当前仅保存目标。如需生成文件，请先新建或打开本人的技能草稿并保存，再开始创建。'
          }}
        </p>
        <p v-if="kind === 'skill' && progress && !progress.skillDraft" class="p-muted">
          此创建号只记录目标。打开已保存的技能草稿后，可另起一批文件建议。
        </p>
        <template v-if="kind === 'mcp'">
          <p class="p-muted">
            说明要解决的问题，带入下方所选操作的方法、相对路径和字段名。请勿填写地址、样例值或凭据。
            只有需求时，AI 会列出待补信息。
          </p>
          <div class="p-row">
            <Btn :why="mcpSourceReason" @click="includeMcpSource">带入已登记操作</Btn>
            <code v-if="mcpSource">{{ mcpSource.split('\n')[0] }}</code>
          </div>
        </template>
        <label class="p-field"
          >创建目标<NInput
            type="textarea"
            v-model:value="goal"
            :rows="kind === 'mcp' ? 4 : 2"
            maxlength="4096"
            :placeholder="
              kind === 'mcp'
                ? '例如，按门店查询商品编码和可用库存。'
                : '想完成什么、结果交给谁。请勿填写凭据或私密原文。'
            "
          />
        </label>
        <label class="p-field"
          >禁止操作<NInput
            type="textarea"
            v-model:value="forbidden"
            :rows="2"
            maxlength="1024"
            placeholder="例如 只能汇总，禁止下单"
          />
        </label>
        <p v-if="kind === 'agent'" class="p-muted">
          禁令会随原稿保留。有禁令时禁止所有写入工具。名单、调度和授权不会由模型设定。
        </p>
        <div class="p-row">
          <Btn v-if="!progress && can('creation.start')" type="primary" :why="goalReason" @click="start"
            >保存创建目标</Btn
          >
          <Btn
            v-if="progress && can('creation.revise')"
            :why="
              goalReason ||
              (!edits &&
                !draftMoved &&
                !['changed', 'expired', 'failed'].includes(progress.state) &&
                '修改目标或原稿后即可保存')
            "
            @click="revise()"
            >保存目标与当前修订</Btn
          >
          <Btn v-if="progress && edits" :why="waiting" @click="restore">还原目标</Btn>
        </div>
        <article v-if="progress?.mcpSuggestion" class="call p-stack">
          <p v-if="'requirement' in progress.mcpSuggestion" role="status">
            待补信息 · {{ progress.mcpSuggestion.requirement }}
          </p>
          <slot
            v-else
            name="mcp"
            :suggestion="progress.mcpSuggestion"
            :forbidden="progress.forbidden"
            :decide="decideMcp"
            :reason="decideReason"
            :accepted="progress.state === 'completed'"
          />
          <div v-if="progress.state === 'ready' && can('creation.accept')" class="p-row">
            <Btn :why="decideReason" @click="decideMcp()">拒绝本批建议</Btn>
          </div>
        </article>
        <template v-if="progress?.state === 'ready'">
          <slot
            v-if="progress.skillDraft && sameDraft && progress.fileSuggestions"
            name="files"
            :files="progress.fileSuggestions"
            :revision="progress.revision"
            :decide="decideFiles"
            :reason="decideReason"
          />
          <article v-for="(value, field) in progress.suggestions" :key="field" class="call p-stack">
            <strong>{{ fields[field] }}</strong>
            <p v-if="sameDraft">
              当前　{{
                (field === 'title'
                  ? currentTitle
                  : field === 'instructions'
                    ? brief?.instructions
                    : currentPrompt) || '未填'
              }}
            </p>
            <p>建议　{{ value }}</p>
            <div v-if="can('creation.accept')" class="p-row">
              <Btn
                type="primary"
                :why="
                  decideReason ||
                  (field !== 'title' && !progress.draft?.revision && '请先采纳名称或手动保存名称后重新生成')
                "
                @click="decide(field, true)"
                >采纳并保存{{ fields[field] }}</Btn
              >
              <Btn :why="decideReason" @click="decide(field, false)">拒绝此项</Btn>
            </div>
          </article>
        </template>
        <template v-if="progress?.support && sameDraft">
          <p v-for="question in progress.support.questions" :key="question">建议核对 · {{ question }}</p>
          <p v-if="progress.support.questions?.length" class="p-muted">
            采纳一项后，可在草稿的交付与限制中填写答案。
          </p>
          <article v-for="(sample, index) in progress.support.samples" :key="index" class="call p-stack">
            <strong>建议试题 {{ index + 1 }}</strong>
            <p>{{ sample.question }} · 预期包含「{{ sample.contains }}」</p>
            <Btn
              v-if="can('agents.samples') && can('agents.setSamples')"
              :why="sampleReason(sample.question)"
              @click="queueSample(index)"
              >加入待保存题集</Btn
            >
          </article>
          <p v-if="progress.support.samples?.length" class="p-muted">试题需单独保存，不会自动执行。</p>
        </template>
        <div v-if="progress && generative && !manual && progress.state !== 'changed'" class="p-row">
          <label class="p-field">获准辅助创建的模型编号<TrimInput v-model="modelId" maxlength="96" /></label>
          <label class="p-field">模型版本<BaseNumber v-model="modelVersion" :min="1" /></label>
          <Btn :why="prepareReason" @click="prepare()">核价并预留额度</Btn>
          <Btn
            v-if="kind === 'agent' && progress.draft?.revision"
            :why="prepareReason"
            @click="prepare('instructions')"
            >只重写交付说明并核价</Btn
          >
        </div>
      </template>
      <MatchingPanel
        v-if="active && sameDraft && progress?.draft && select"
        :key="progress.creationId"
        :progress="progress"
        :brief="brief"
        :bound-tools="boundTools"
        :restore-epoch="restoreEpoch"
        :select="select"
        :blocked="
          decideReason ||
          (pending && '正在核实费用，请等待处理结果') ||
          (progress.state === 'changed' && '请先保存目标与当前修订')
        "
        @plan="plan = $event"
        @matched="emit('matched')"
      />
      <DependencyPanel
        v-if="active && sameDraft && progress?.draft"
        :creation-id="progress.creationId"
        :plan-id="plan?.planId"
        @accepted="dependencyAccepted"
      />
      <div v-if="progress" class="p-row">
        <Btn v-if="active && can('creation.cancel')" :why="waiting" @click="cancel">取消本次创建</Btn>
        <Btn :why="waiting || (sending && '正在发送，完成或取消后可切换')" @click="reset"
          >收起并切换创建号</Btn
        >
      </div>
    </div>
  </details>
</template>
<style scoped>
.creation {
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
details[open] .arrow {
  transform: rotate(90deg);
}
.contents {
  margin-top: 16px;
}
.call {
  padding: 12px;
  border-left: 3px solid var(--purple);
}
.call p {
  white-space: pre-wrap;
}
</style>
