<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { AgentBrief } from '@mira/contracts/agent-brief'
import type { AgentTool } from '@mira/contracts/agent-studio'
import type { CreationProgress } from '@mira/contracts/creation'
import type { CapabilityDescription, CapabilityKind, CapabilityRef } from '@mira/contracts/capabilities'
import type { MatchingPlan, MatchRequest, MatchSelection } from '@mira/contracts/matching'
import { isSkillRequirements, type SkillRequirements } from '@mira/contracts/skills'
import { skillIssues } from '@mira/domain/skill-requirements'
import { can, principal, PlatformError, requestId } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { useUnsaved } from '../../../../../composables/useUi'
import { amountE8, yuan } from '../../../../management/usage/public'
import { describeCapability } from '../../../../resources/catalog/public'
import { CapabilitySearch } from '../../../../resources/catalog/ui'
import { RequirementEditor } from '../../../../resources/skills/ui'
import { matchCreation, readMatchingPlan } from '../../client'
import { matchReason } from '../../studio'
import MatchFeedback from '../MatchFeedback/index.vue'

const props = defineProps<{
  progress: CreationProgress
  brief?: AgentBrief
  boundTools?: AgentTool[]
  restoreEpoch?: number
  blocked?: string | false
  select: (item: CapabilityDescription, keep: () => boolean) => Promise<string>
}>()
const emit = defineEmits<{ plan: [plan: MatchingPlan | undefined]; matched: [] }>()
const readable = computed(
  () => can('creation.plan') && can('capabilities.search') && can('capabilities.describe'),
)
const editable = computed(() => readable.value && can('creation.match') && can('agents.save'))
const plan = shallowRef<MatchingPlan>()
const adopted = computed(() => !!plan.value && plan.value.revision < props.progress.revision)
const { busy, run, error } = useOperation()
const message = ref('')
const planNames = { ready: '已匹配', missing: '需补齐', partial: '部分满足', clarify: '待确认' }
const kinds: Record<CapabilityKind, string> = {
  soul: '角色',
  agent: '协作助手',
  skill: '技能',
  tool: '工具',
  service: '服务',
  knowledge: '知识来源',
}
const defaults: SkillRequirements = { schemaVersion: 1, vocabularyRevision: 1, confirmed: false, items: [] }
const copy = (row: SkillRequirements) => JSON.parse(JSON.stringify(row)) as SkillRequirements
const requirements = ref(copy(defaults)),
  previous = ref(copy(defaults))
const candidates = ref<CapabilityRef[]>([])
// An explicit empty candidate set must not be broadened when a plan is restored.
const restricted = ref(false)
const needs = ref<NonNullable<MatchRequest['needs']>>([])
const query = ref('')
const maxCost = ref('0')
const searchKind = ref<CapabilityKind>('tool')
const searchText = ref('')
const waiting = computed(() => busy.value && '正在核对最新方案和授权，请稍候')
const locked = computed(
  () =>
    waiting.value ||
    props.blocked ||
    (!['completed', 'editing'].includes(props.progress.state) &&
      '请先处理本批建议或保存新的目标，再核对能力'),
)
const scope = computed(() =>
  [props.progress.creationId, props.progress.revision, props.progress.draft?.revision].join('/'),
)
const fingerprint = computed(() =>
  JSON.stringify([
    query.value,
    maxCost.value,
    requirements.value,
    restricted.value,
    candidates.value,
    needs.value,
  ]),
)
const saved = ref(fingerprint.value)
const dirty = computed(() => saved.value !== fingerprint.value)
useUnsaved(() => dirty.value)
const budget = computed(() => {
  try {
    return amountE8(maxCost.value.trim())
  } catch {
    return NaN
  }
})
const reason = computed(
  () =>
    locked.value ||
    (!query.value.trim() && '请填写业务检索词，例如「门店可用量」') ||
    (!Number.isSafeInteger(budget.value) && '请填写非负费用上限，最多 8 位小数') ||
    (!isSkillRequirements(requirements.value) && '请修正业务依赖格式') ||
    (!requirements.value.confirmed && '请逐项核对业务依赖，并确认是否需要外部能力') ||
    (skillIssues(requirements.value).length > 0 && '请先处理依赖中的冲突') ||
    (requirements.value.items.some((row) => props.brief?.restrictions.includes(row.action)) &&
      '依赖动作与原稿禁令冲突，请移除该步骤') ||
    (needs.value.some((n) => !n.title.trim()) && '请填写附加需求的用途') ||
    (new Set(needs.value.map((n) => n.requirementId + '/' + n.expectedKind)).size !== needs.value.length &&
      '同一步骤中每种能力只需一项，请合并重复需求') ||
    (needs.value.some((n) => !requirements.value.items.some((item) => item.id === n.requirementId)) &&
      '请移除已删除步骤对应的附加需求'),
)
let generation = 0
let retry = { fingerprint: '', requestId: '' }
function clear() {
  generation++
  plan.value = undefined
  emit('plan', undefined)
  message.value = ''
}
function unavailable() {
  clear()
  candidates.value = []
  restricted.value = false
  error.value = '当前方案或授权已变化，请重新核对目标和能力。'
}
watch(
  principal,
  () => {
    clear()
    candidates.value = []
    restricted.value = false
    query.value = searchText.value = error.value = ''
    searchKind.value = 'tool'
    maxCost.value = '0'
    needs.value = []
    requirements.value = copy(defaults)
    previous.value = copy(defaults)
    saved.value = fingerprint.value
    retry = { fingerprint: '', requestId: '' }
  },
  { flush: 'sync' },
)
watch([scope, fingerprint], clear, { flush: 'sync' })
watch(
  () => props.blocked,
  () => {
    if (props.blocked && plan.value) clear()
  },
  { flush: 'sync' },
)
onScopeDispose(() => {
  generation++
})
function pin(row: CapabilityRef) {
  const scope = row.kind === 'tool' ? row.serviceId + ' v' + row.serviceVersion + ' / ' : ''
  return kinds[row.kind] + ' · ' + scope + ('itemId' in row ? row.itemId : row.id) + ' v' + row.version
}
function inDraft(row: MatchSelection) {
  const ref = row.ref
  if (ref.kind === 'skill' || ref.kind === 'service') return row.calls === 0 && row.costE8 === 0
  return (
    ref.kind === 'tool' &&
    !!props.boundTools?.some(
      (tool) =>
        tool.serviceId === ref.serviceId &&
        tool.version === ref.serviceVersion &&
        tool.name === ref.id &&
        tool.toolVersion === ref.version &&
        tool.definitionDigest === row.digest,
    )
  )
}
function applyPlan(next: MatchingPlan, restore: boolean) {
  // A handoff advances the creation and original draft together. The server
  // verifies the adoption history on each read and returns the original plan.
  const delta = props.progress.revision - next.revision
  if (delta < 0 || (!restore && delta !== 0) || next.draftRevision + delta !== props.progress.draft?.revision)
    throw Error('原稿或目标修订已变，请保存目标后重新匹配。')
  if (restore) {
    requirements.value = copy(next.requirements)
    query.value = next.query
    maxCost.value = yuan(next.maxCostE8)
    needs.value = next.needs.map((item) => ({ ...item }))
    candidates.value = next.candidates?.map((ref) => ({ ...ref })) ?? []
    restricted.value = next.candidates !== undefined
  }
  previous.value = copy(next.requirements)
  saved.value = fingerprint.value
  plan.value = next
  emit('plan', next)
}
function match(restore = false, automatic = false) {
  if (locked.value || !readable.value || (!restore && (!editable.value || reason.value))) return
  if (restore && dirty.value && !window.confirm('恢复最近方案将替换尚未匹配的业务依赖，继续吗？')) return
  clear()
  const ticket = generation,
    initial = fingerprint.value
  const { creationId, revision } = props.progress
  return run(async () => {
    try {
      const retries = scope.value + '-' + initial
      if (retry.fingerprint !== retries) retry = { fingerprint: retries, requestId: requestId() }
      const result = restore
        ? await readMatchingPlan(creationId)
        : await matchCreation({
            creationId,
            expectedRevision: revision,
            requestId: retry.requestId,
            query: query.value.trim(),
            maxCostE8: budget.value,
            requirements: copy(requirements.value),
            ...(restricted.value && { candidates: candidates.value.map((ref) => ({ ...ref })) }),
            ...(needs.value.length && { needs: needs.value.map((item) => ({ ...item })) }),
          })
      if (ticket !== generation || initial !== fingerprint.value || props.blocked || !readable.value) return
      applyPlan(result, restore)
      if (!restore) emit('matched')
      retry = { fingerprint: '', requestId: '' }
    } catch (cause) {
      if (ticket !== generation) return
      if (cause instanceof PlatformError && [401, 403, 404, 409].includes(cause.status)) {
        if (automatic && restore && cause.status === 404) return
        unavailable()
        if (restore && cause.status === 404) error.value = '没有可恢复的有效方案。请按当前目标重新核对。'
        return
      }
      throw cause
    }
  })
}
// Resolve an explicitly reopened creation or accepted handoff once the draft
// refresh finishes. Never submit a new plan or replace locally edited criteria.
let restored = 0
watch(
  [() => props.restoreEpoch, locked],
  ([epoch, blocked]) => {
    if (!epoch || epoch === restored || blocked || !readable.value) return
    restored = epoch
    if (!dirty.value) void match(true, true)
    else message.value = '已保留尚未匹配的条件。请先核对原稿和子单，再按当前条件匹配。'
  },
  { immediate: true },
)
async function candidate(item: CapabilityDescription, keep: () => boolean) {
  if (!keep() || !editable.value || !item.access.bind || locked.value)
    throw Error('当前不能选用，请先核对原稿与权限。')
  if (item.ref.kind !== 'tool') return props.select(item, keep)
  if (candidates.value.some((row) => pin(row) === pin(item.ref))) return '该版本已在比较列表。'
  if (candidates.value.length >= 40) throw Error('已达 40 项，请先移除一项。')
  candidates.value.push(item.ref)
  restricted.value = true
  return '已加入比较，尚未绑定原稿。'
}
function accept(row: MatchSelection) {
  const current = plan.value
  if (!current || !current.selections.includes(row) || !editable.value || locked.value || inDraft(row)) return
  if (adopted.value) return unavailable()
  const ticket = generation
  const keep = () => ticket === generation && readable.value && editable.value && !props.blocked
  return run(async () => {
    try {
      const actual = await readMatchingPlan(current.creationId, current.planId)
      if (!keep()) return
      if (
        actual.planId !== current.planId ||
        actual.revision !== current.revision ||
        actual.requirementRevision !== current.requirementRevision ||
        actual.draftRevision !== current.draftRevision ||
        !actual.selections.some(
          (item) =>
            item.requirementId === row.requirementId &&
            pin(item.ref) === pin(row.ref) &&
            item.digest === row.digest &&
            item.costE8 === row.costE8 &&
            item.calls === row.calls,
        )
      )
        return unavailable()
      const source = await describeCapability(row.ref)
      if (!keep()) return
      if (!source.access.bind || source.definition.digest !== row.digest) return unavailable()
      const note = await props.select(source, keep)
      if (keep()) message.value = note
    } catch (cause) {
      if (!keep()) return
      if (cause instanceof PlatformError) {
        unavailable()
        return
      }
      throw cause
    }
  })
}
function importRequirements() {
  const proposed = props.progress.support?.requirements
  if (!proposed || !editable.value || locked.value) return
  if (requirements.value.items.length && !window.confirm('替换当前匹配条件，保留原稿中已选资源，继续吗？'))
    return
  requirements.value = copy(proposed)
}
function useHint(kind: CapabilityKind, word: string) {
  query.value = word
  searchKind.value = kind
  searchText.value = word
}
function restoreScope() {
  candidates.value = []
  restricted.value = false
}
function searchTools() {
  searchKind.value = 'tool'
  searchText.value = ''
}
</script>
<template>
  <details v-if="readable" class="matching">
    <summary>
      核对能力与缺口
      <span v-if="plan" class="p-badge">{{ adopted ? '已采纳，待核对' : planNames[plan.state] }}</span>
    </summary>
    <div class="p-stack contents">
      <p class="p-muted">匹配只提供建议。您可以保留空选项、手动选用确切版本，或把缺口交给有权处理的人。</p>
      <section v-if="plan && adopted" class="p-panel p-stack" role="status">
        <strong>已采纳，请按新修订重新核对</strong>
        <p>
          原稿已从修订 {{ plan.draftRevision }} 更新到修订
          {{ progress.draft?.revision }}。上次方案中的缺口仅适用于旧稿，已保留原需求、比较范围和费用上限。
        </p>
        <p>请先在下方核对同批子单。重新匹配会替换原方案，尚未采纳的结果将不能直接写入原稿。</p>
        <Btn v-if="editable" class="primary" :why="reason" @click="match()">按原条件重新匹配</Btn>
        <p v-else>请联系有匹配权限的原稿作者重新核对。</p>
      </section>
      <div class="p-row">
        <Btn class="secondary" :why="locked" @click="match(true)">恢复最近方案</Btn>
        <Btn
          v-if="editable && progress.support?.requirements"
          class="secondary"
          :why="locked"
          @click="importRequirements"
          >带入建议的业务依赖</Btn
        >
      </div>
      <template v-if="editable">
        <div v-for="hint in progress.support?.resources" :key="hint.kind + hint.query" class="p-row">
          <span>{{ kinds[hint.kind] }}检索建议 · {{ hint.query }}　{{ hint.reason }}</span>
          <Btn class="secondary" :why="locked" @click="useHint(hint.kind, hint.query)">填入检索词</Btn>
        </div>
        <label class="p-field"
          >业务检索词<input v-model="query" maxlength="200" placeholder="例如门店可用量"
        /></label>
        <label class="p-field"
          >预计单次费用上限（元）<input v-model="maxCost" inputmode="decimal" maxlength="17"
        /></label>
        <RequirementEditor v-model="requirements" :previous="previous" :readonly="false" matching />
        <details v-if="requirements.items.length || needs.length">
          <summary>补充技能、角色或其他能力</summary>
          <div class="p-stack contents">
            <div v-for="(item, index) in needs" :key="index" class="p-row">
              <label class="p-field"
                >对应步骤<select v-model="item.requirementId">
                  <option v-for="step in requirements.items" :key="step.id" :value="step.id">
                    {{ step.id }}
                  </option>
                </select></label
              >
              <label class="p-field"
                >所需能力<select v-model="item.expectedKind">
                  <option
                    v-for="kind in ['skill', 'soul', 'service', 'knowledge', 'agent'] as const"
                    :key="kind"
                    :value="kind"
                  >
                    {{ kinds[kind] }}
                  </option>
                </select></label
              >
              <label class="p-field">用途<input v-model.trim="item.title" maxlength="128" /></label>
              <Btn class="secondary" @click="needs.splice(index, 1)">移除此需求</Btn>
            </div>
            <Btn
              v-if="requirements.items.length"
              class="secondary"
              :why="needs.length >= 16 && '已达 16 项，请移除一项后再添加'"
              @click="
                needs.push({ requirementId: requirements.items[0].id, expectedKind: 'skill', title: '' })
              "
              >添加需求</Btn
            >
          </div>
        </details>
        <details :open="!!searchText">
          <summary>
            {{
              searchKind === 'tool'
                ? '手动指定工具比较范围 · ' + candidates.length + ' 项'
                : '查找' + kinds[searchKind]
            }}
          </summary>
          <p v-if="searchKind === 'tool' && !restricted" class="p-muted">
            当前在授权范围内搜索。选择版本后，只比较业务检索词命中的指定工具。
          </p>
          <CapabilitySearch
            :key="searchKind + ':' + searchText"
            purpose="match"
            :kind="searchKind"
            :initial="searchText"
            :select="candidate"
            :select-label="searchKind === 'tool' ? '加入比较' : '选入草稿'"
          />
          <div v-for="(item, index) in candidates" :key="pin(item)" class="p-row">
            {{ pin(item) }} <Btn class="secondary" @click="candidates.splice(index, 1)">移出比较</Btn>
          </div>
          <Btn v-if="searchKind !== 'tool'" class="secondary" @click="searchTools">返回工具比较</Btn>
        </details>
        <div v-if="restricted" class="p-row">
          <span>{{
            candidates.length
              ? '仅比较指定的 ' + candidates.length + ' 个工具版本'
              : '本次不比较工具，可添加指定版本或恢复授权范围'
          }}</span>
          <Btn class="secondary" :why="locked" @click="restoreScope">恢复授权范围</Btn>
        </div>
        <Btn v-if="!adopted" class="primary" :why="reason" @click="match()">按当前条件匹配</Btn>
      </template>
      <p v-if="error" role="alert" class="p-error">{{ error }}</p>
      <p v-if="message" role="status">{{ message }}</p>
      <section v-if="plan && !adopted" class="p-panel p-stack">
        <h2>
          {{ planNames[plan.state] }} ·
          {{ plan.coverage === 'complete' ? '已覆盖本次范围' : '仅覆盖部分来源' }}
        </h2>
        <p>
          方案 <code>{{ plan.planId }}</code> · 目标修订 {{ plan.revision }} · 原稿修订
          {{ plan.draftRevision }} · 需求修订 {{ plan.requirementRevision }}
        </p>
        <p>预计调用 {{ plan.calls }} 次 · 预计 {{ yuan(plan.costE8) }} 元</p>
        <RequirementEditor v-if="!editable" v-model="requirements" :previous="previous" readonly matching />
        <p v-if="!plan.requirements.items.length">无需绑定外部工具，可按文本任务继续。</p>
        <p v-for="q in plan.questions" :key="q">需要确认 · {{ q }}</p>
        <article
          v-for="row in plan.selections"
          :key="row.requirementId + row.ref.kind"
          class="p-stack result"
        >
          <strong>{{ row.requirementId }} · {{ row.title }}</strong>
          <p>{{ pin(row.ref) }} · 调用 {{ row.calls }} 次 · {{ yuan(row.costE8) }} 元</p>
          <p v-if="row.inputs.length">输入 {{ row.inputs.map((v) => v.name).join('、') }}</p>
          <p v-if="row.outputs.length">
            输出 {{ row.outputs.map((v) => v.name + ' · ' + v.meaning + '（' + v.unit + '）').join('、') }}
          </p>
          <p v-if="inDraft(row)" class="p-muted">已在当前原稿中核对该版本，无需重复采纳。</p>
          <Btn
            v-else-if="editable && row.ref.kind !== 'service'"
            class="secondary"
            :why="locked"
            @click="accept(row)"
            >核对并选入草稿</Btn
          >
          <p v-else-if="row.ref.kind === 'service'" class="p-muted">请在工具接入页核对相关服务的可用工具。</p>
        </article>
        <p v-for="gap in plan.gaps" :key="gap.requirementId + gap.expectedKind">
          {{ gap.requirementId }} · 缺少{{ kinds[gap.expectedKind] }} · {{ matchReason(gap.reason) }} ·
          {{
            gap.requestable && can('creation.requestDependency') && can('creation.resume')
              ? '可在下方转交'
              : '请与有权限的同事核对范围和来源'
          }}
        </p>
        <details v-if="plan.excluded.length">
          <summary>查看未采用原因（{{ plan.excluded.length }}）</summary>
          <p v-for="row in plan.excluded" :key="row.requirementId + pin(row.ref)">
            {{ row.requirementId }} · {{ pin(row.ref) }} · {{ matchReason(row.reason) }}
          </p>
        </details>
        <MatchFeedback :key="plan.planId + ':' + plan.revision" :plan="plan" @unavailable="unavailable" />
      </section>
    </div>
  </details>
</template>
<style scoped>
.matching {
  border-top: 1px solid var(--line);
  padding-top: 12px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
.contents {
  margin-top: 12px;
}
.result {
  padding: 12px;
  border-left: 3px solid var(--purple);
}
</style>
