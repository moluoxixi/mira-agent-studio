<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import type {
  DependencyDetail,
  DependencyKind,
  DependencyPage,
  DependencyStep,
} from '@mira/contracts/dependencies'
import { can, principal } from '../../../../../utils/request/platform.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { dependencies, dependencyDetail, requestDependency } from '../../dependencies.ts'

const props = defineProps<{ creationId?: string; planId?: string; kind?: 'skill' | 'tool' }>()
const emit = defineEmits<{ accepted: [number] }>()
const phases = {
  assigned: '待补齐',
  requirement: '仅登记需求',
  submitted: '待原作者核对',
  returned: '已退回',
  cancelled: '已取消',
  declined: '未采纳',
  accepted: '已采纳',
}
const kinds = { skill: '技能', tool: '工具', service: '服务' }
const reasons = {
  no_interface: '尚无可调用接口',
  outside_scope: '超出受托范围',
  needs_definition: '口径需要补充',
}
const page = ref<DependencyPage>()
const expanded = ref(false)
const detail = ref<DependencyDetail>()
const lookup = ref('')
const assignee = ref('')
const id = ref('')
const version = ref(1)
const serviceId = ref('')
const serviceVersion = ref(1)
const gapId = ref('')
const { run, busy, error } = useOperation()
const allowed = computed(() => !!principal.value?.space && can('creation.resume'))
const write = computed(() => can('creation.requestDependency'))
const wait = computed(() => (busy.value ? '正在核对原单，请稍候' : ''))
const gaps = computed(() => page.value?.gaps ?? [])
const rows = computed(
  () =>
    page.value?.items.filter(
      (r) => !props.kind || r.kind === props.kind || (props.kind === 'tool' && r.kind === 'service'),
    ) ?? [],
)
const need = computed(() => gaps.value.find((g) => g.requirementId + '/' + g.expectedKind === gapId.value))
const open = computed(
  () => detail.value && ['assigned', 'submitted', 'requirement'].includes(detail.value.phase),
)
const local = computed(() => detail.value?.kind === 'skill')
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const valid = (s: string) => /^[a-zA-Z0-9_-]{1,96}$/.test(s)
const ready = computed(
  () =>
    wait.value ||
    (!valid(id.value) || !positive(version.value)
      ? '请填写获准版本的标识和版本号'
      : !local.value && (!valid(serviceId.value) || !positive(serviceVersion.value))
        ? '请补充服务标识与服务版本号'
        : ''),
)
let generation = 0
function resetInputs() {
  id.value = ''
  version.value = 1
  serviceId.value = ''
  serviceVersion.value = 1
}
function reset() {
  generation++
  expanded.value = false
  page.value = undefined
  detail.value = undefined
  lookup.value = ''
  gapId.value = ''
  assignee.value = principal.value?.actor ?? ''
  error.value = ''
  resetInputs()
}
watch([() => props.creationId, () => props.planId, () => props.kind, principal], reset, {
  immediate: true,
  flush: 'sync',
})
onScopeDispose(reset)
watch(
  lookup,
  () => {
    if (detail.value?.dependencyId !== lookup.value) detail.value = undefined
    resetInputs()
  },
  { flush: 'sync' },
)
async function list(more = false) {
  const scope = generation
  const afterId = more ? page.value?.next : undefined
  const data = await dependencies(
    props.creationId
      ? { creationId: props.creationId, ...(props.planId ? { planId: props.planId } : {}), afterId }
      : { inbox: true, afterId },
  )
  if (scope !== generation) return
  page.value = more ? { ...data, items: [...(page.value?.items ?? []), ...data.items] } : data
}
function refresh(more = false) {
  return run(async () => {
    if (!more) {
      page.value = undefined
      detail.value = undefined
      gapId.value = ''
      resetInputs()
    }
    await list(more)
  })
}
onMounted(async () => {
  if (allowed.value && !props.creationId && props.kind === 'skill') await refresh()
})
async function toggleInbox() {
  expanded.value = !expanded.value
  if (expanded.value && !page.value) await refresh()
}
async function load(value: string) {
  const scope = generation
  detail.value = undefined
  lookup.value = value
  const ticket = await dependencyDetail(value)
  if (scope !== generation || lookup.value !== value) return
  if (props.creationId && ticket.creationId !== props.creationId)
    throw Error('子单不属于当前原稿，请返回对应的创建记录。')
  if (props.kind && ticket.kind !== props.kind && !(props.kind === 'tool' && ticket.kind === 'service'))
    throw Error('子单类型与本页不符，请在相应的资源页核对。')
  detail.value = ticket
}
function inspect(value: string) {
  if (!valid(value)) return
  return run(() => load(value))
}
function send(input: DependencyStep) {
  if (!write.value || busy.value) return
  const scope = generation
  return run(async () => {
    const result = await requestDependency(input)
    if (scope !== generation) return
    if (result.phase === 'accepted' && result.draftRevision) emit('accepted', result.draftRevision)
    if (scope !== generation) return
    await load(result.dependencyId)
    if (scope === generation) await list()
  })
}
function assign() {
  const current = page.value,
    gap = need.value
  if (
    !gap ||
    !current?.creationId ||
    !current.planId ||
    !current.revision ||
    !current.requirementRevision ||
    !valid(assignee.value)
  )
    return
  return send({
    step: 'assign',
    creationId: current.creationId,
    planId: current.planId,
    requirementId: gap.requirementId,
    expectedRevision: current.revision,
    kind: gap.expectedKind,
    assignee: assignee.value,
    requirementRevision: current.requirementRevision,
  })
}
function act(
  step: 'cancel' | 'decline' | 'return' | 'submit' | 'accept',
  reason: NonNullable<DependencyDetail['reason']> = 'needs_definition',
) {
  const ticket = detail.value
  if (!ticket) return
  const key = { dependencyId: ticket.dependencyId, expectedRevision: ticket.revision }
  if (step === 'accept' && ticket.result)
    return send({ ...key, step, previewDigest: ticket.result.previewDigest })
  if (step === 'submit' && !ready.value) {
    const ref = { id: id.value, version: version.value }
    return send({
      ...key,
      step,
      ref: local.value
        ? { ...ref, kind: 'skill' }
        : { ...ref, kind: 'tool', serviceId: serviceId.value, serviceVersion: serviceVersion.value },
    })
  }
  if (step === 'return') return send({ ...key, step, reason })
  return step === 'decline' || step === 'cancel' ? send({ ...key, step }) : undefined
}
function label(kind: DependencyKind) {
  return kinds[kind]
}
</script>
<template>
  <section v-if="allowed" class="p-stack p-panel" aria-label="能力补齐">
    <div class="p-between">
      <template v-if="creationId">
        <h3>补齐原稿中的能力</h3>
        <Btn :why="wait" @click="refresh()">查看原稿缺口与进度</Btn>
      </template>
      <template v-else>
        <h2>
          交给我的接入需求
          <span v-if="page" class="p-badge">{{ page.next ? '已加载 ' : '' }}{{ rows.length }} 项</span>
        </h2>
        <Btn :why="wait" :aria-expanded="expanded" @click="toggleInbox">{{
          expanded ? '收起待办' : '查看待办'
        }}</Btn>
      </template>
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <p v-else-if="!creationId && busy" class="p-muted" role="status">正在核对接入需求…</p>
    <p v-else-if="!creationId && expanded && page && !rows.length && !detail" class="p-muted" role="status">
      {{ page.next ? '已加载的记录中没有本类需求，请加载更多。' : '暂无交给我的接入需求。' }}
    </p>
    <div v-if="creationId || expanded" class="p-stack">
      <div class="p-row">
        <Btn v-if="!creationId" :why="wait" @click="refresh()">刷新待办</Btn>
        <label class="p-field"
          >子单号<TrimInput v-model="lookup" maxlength="96" :input-props="{ autocomplete: 'off' }"
        /></label>
        <Btn :why="wait || (!valid(lookup) && '请填写完整子单号')" @click="inspect(lookup)">按原号找回</Btn>
      </div>
      <div class="p-stack" v-if="page && creationId && write && gaps.length">
        <div class="p-form">
          <label class="p-field"
            >待补事项<BaseSelect
              v-model:value="gapId"
              :options="[
                { value: '', label: '选择一个缺口' },
                ...gaps.map((g) => ({
                  value: g.requirementId + '/' + g.expectedKind,
                  label: label(g.expectedKind) + ' · ' + g.scope.object + ' / ' + g.scope.grain,
                })),
              ]"
          /></label>
          <label class="p-field">接手人标识<TrimInput v-model="assignee" maxlength="96" /></label>
        </div>
        <template v-if="need">
          <p>
            接手人将看到 {{ need.scope.object }} · {{ need.scope.grain }} · {{ need.scope.action }}，输入
            {{ need.scope.inputs.join('、') }}。
          </p>
          <p v-for="o in need.scope.outputs" :key="o.name">{{ o.name }} · {{ o.meaning }}（{{ o.unit }}）</p>
          <p v-if="need.scope.requiredSource">
            限定来源 {{ need.scope.requiredSource.installation }} · {{ need.scope.requiredSource.serviceId }}
          </p>
          <p class="p-muted">仅传递这项需求的业务条件和合成样例。接手人无法打开你的原稿。</p>
        </template>
        <Btn
          :why="
            wait ||
            (!need ? '请选择需要补齐的条目' : !valid(assignee) ? '请填写有权处理该事项的成员标识' : '')
          "
          @click="assign"
        >
          {{ assignee === principal?.actor ? '由我补齐' : '转交这项需求' }}
        </Btn>
      </div>
      <div v-for="row in rows" :key="row.dependencyId" class="p-between">
        <span>{{ label(row.kind) }} · {{ phases[row.phase] }} · {{ row.dependencyId }}</span>
        <Btn :why="wait" @click="inspect(row.dependencyId)">查看</Btn>
      </div>
      <Btn v-if="page?.next" :why="wait" @click="refresh(true)">加载更多</Btn>
      <article v-if="detail" class="p-stack">
        <strong>{{ label(detail.kind) }} · {{ phases[detail.phase] }} · {{ detail.dependencyId }}</strong>
        <p v-if="detail.reason">{{ reasons[detail.reason] }}</p>
        <p>
          {{ detail.scope.object }} · {{ detail.scope.grain }} · {{ detail.scope.action }} ·
          {{ detail.scope.scope }}
        </p>
        <p>
          数量 {{ detail.scope.count }} · 最长时效 {{ detail.scope.freshnessSeconds }} 秒 · 禁止
          {{ detail.scope.forbidden.join('、') || '无附加动作' }}
        </p>
        <p v-if="detail.scope.requiredSource">
          限定来源 {{ detail.scope.requiredSource.installation }} ·
          {{ detail.scope.requiredSource.serviceId }}
        </p>
        <p>合成输入 {{ JSON.stringify(detail.scope.example) }}</p>
        <p v-for="o in detail.scope.outputs" :key="o.name">{{ o.name }} · {{ o.meaning }}（{{ o.unit }}）</p>
        <p v-if="detail.check === 'changed'">原稿口径或缺口已变化。请返回原稿重新比较，当前不会写入草稿。</p>
        <p v-if="detail.check === 'unavailable'">
          无法核实版本或当前权限。请刷新原单，确认接入与授权后再继续。
        </p>
        <template v-if="detail.worker && write && ['assigned', 'requirement'].includes(detail.phase)">
          <p>请完成独立审核并发布后，提交已核实版本。作者还需单独确认采纳。</p>
          <div class="p-form">
            <template v-if="!local">
              <label class="p-field">服务标识<TrimInput v-model="serviceId" maxlength="96" /></label>
              <label class="p-field">服务版本<BaseNumber v-model="serviceVersion" :min="1" /></label>
            </template>
            <label class="p-field"
              >{{ local ? '技能' : '工具' }}标识<TrimInput v-model="id" maxlength="96"
            /></label>
            <label class="p-field"
              >{{ local ? '技能' : '工具' }}版本<BaseNumber v-model="version" :min="1"
            /></label>
          </div>
          <div class="p-row">
            <Btn :why="ready" @click="act('submit')">提交确切版本</Btn>
            <Btn
              v-if="!local && detail.phase === 'assigned'"
              :why="wait"
              @click="act('return', 'no_interface')"
              >暂无接口，保留需求</Btn
            >
            <Btn :why="wait" @click="act('return')">退回补充口径</Btn>
          </div>
        </template>
        <template v-if="detail.owner && write && open">
          <template v-if="detail.result && detail.check === 'confirmed'">
            <p>
              将在原稿新增 {{ detail.result.title }} · {{ detail.result.ref.id }} v{{
                detail.result.ref.version
              }}
            </p>
            <p v-if="detail.result.ref.kind === 'tool'">
              服务 {{ detail.result.ref.serviceId }} v{{ detail.result.ref.serviceVersion }} · 字段
              {{ detail.result.fields?.join('、') }}
            </p>
            <p>版本摘要 {{ detail.result.digest }}</p>
            <Btn :why="wait" @click="act('accept')">确认写入原稿</Btn>
          </template>
          <Btn v-if="detail.phase === 'submitted'" :why="wait" @click="act('decline')">不采纳该结果</Btn>
          <Btn v-else :why="wait" @click="act('cancel')">取消该子单</Btn>
        </template>
      </article>
    </div>
  </section>
</template>
