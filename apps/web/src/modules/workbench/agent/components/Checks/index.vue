<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NInput, type CheckboxInst, type InputInst } from 'naive-ui'
import FilePicker from '../../../../../components/FilePicker/index.vue'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import type { AgentSample, AgentSamples } from '@mira/contracts/agent-studio'
import type { TrialCheck } from '@mira/contracts/trial-check'
import { can, principal, PlatformError, requestId } from '../../../../../utils/request/platform'
import { useResourceAction } from '../../../../resources/authoring/public'
import { ResourceNotice } from '../../../../resources/authoring/ui'
import { describeCapability } from '../../../../resources/catalog/public'
import { activeService } from '../../../../resources/mcp/public'
import { readSamples, saveSamples } from '../../client'
import { canCurate } from '../../permission'
import { checkBinding, parseCheck, readCheck } from '../../checks'
import TrialEvidence from '../TrialEvidence/index.vue'

const target = ref('')
const samples = shallowRef<AgentSamples>()
const editing = ref(false),
  original = shallowRef<AgentSample>()
const question = ref(''),
  contains = ref('')
const structured = ref(false),
  raw = ref('')
const verified = shallowRef<{ check: TrialCheck; title: string; file?: string }>()
const entry = ref<InputInst>(),
  confirmBox = ref<CheckboxInst>()
const preview = ref<HTMLElement>(),
  summary = ref<HTMLElement>()
const selected = ref(false),
  confirmed = ref(false)
const permitted = () => canCurate(can, principal.value?.space ?? null)
const visible = () => can('capabilities.describe') && can('onboarding.readResult') && can('enterprise.read')
const op = useResourceAction(() => editing.value)
const lookup = computed(
  () =>
    op.reason ||
    (!/^[a-zA-Z0-9_-]{1,96}$/.test(target.value) && '请填写助手编号，只含字母、数字、连字符或下划线'),
)
const full = computed(
  () =>
    op.reason ||
    ((samples.value?.items.length ?? 0) >= 100 && '题集已达 100 道，请替换现有保留题或请作者整理其他题目'),
)
const missingSource = '请联系管理员开通能力描述、企业目录和工具版本读取权限后再核验'
const reason = computed(
  () =>
    op.reason ||
    (!question.value.trim() && '请填写这道独立保留题的问题') ||
    (!contains.value.trim() && '请填写可核验的判据') ||
    (structured.value && !visible() && missingSource) ||
    (structured.value && !verified.value && '请导入合成 JSON 并核对只读库存版本') ||
    (structured.value && !selected.value && '请明确选择已核准的只读库存版本') ||
    (original.value &&
      original.value.question === question.value.trim() &&
      original.value.contains === contains.value.trim() &&
      JSON.stringify(original.value.check) === JSON.stringify(verified.value?.check) &&
      '保留题尚未修改，请调整问题或依据后再保存') ||
    (!confirmed.value && '请核对问题与依据并勾选确认'),
)
function invalidate() {
  verified.value = undefined
  selected.value = confirmed.value = false
}
watch(raw, invalidate, { flush: 'sync' })
watch(
  [question, contains],
  () => {
    confirmed.value = false
  },
  { flush: 'sync' },
)
function reset() {
  editing.value = structured.value = false
  original.value = undefined
  question.value = contains.value = raw.value = ''
  invalidate()
}
function clear() {
  reset()
  samples.value = undefined
  target.value = ''
  op.success = op.error = ''
}
watch(principal, clear, { flush: 'sync' })
watch(
  () => op.busy,
  async (busy) => {
    if (busy) return
    await nextTick()
    if (!op.error) (preview.value ?? summary.value)?.focus()
  },
)
function guard() {
  op.guard()
  if (!permitted()) throw new PlatformError(403, 'FORBIDDEN')
}
function load() {
  if (lookup.value || editing.value || !permitted()) return
  const id = target.value
  samples.value = undefined
  return op.run(async () => {
    const result = await readSamples(id)
    guard()
    if (id === target.value) samples.value = result
  })
}
function edit(item?: AgentSample, isStructured = false) {
  const current = samples.value
  if (!current || op.reason || editing.value || !permitted()) return
  if (item ? !item.holdout || !current.items.includes(item) : full.value) return
  reset()
  op.success = op.error = ''
  original.value = item
  question.value = item?.question ?? ''
  contains.value = item?.contains ?? ''
  structured.value = item ? !!item.check : isStructured
  raw.value = item?.check ? JSON.stringify(item.check, null, 2) : ''
  editing.value = true
  void nextTick(() => entry.value?.focus())
}
async function verify(check: TrialCheck) {
  guard()
  if (!visible()) throw Error(missingSource)
  const { serviceId, version, name, toolVersion, definitionDigest } = check.binding
  const changed = () => Error('当前授权或工具版本与合成材料不一致。请核对只读来源，重新导入后确认。')
  const { definition, access } = await describeCapability({
    kind: 'tool',
    id: name,
    version: toolVersion,
    serviceId,
    serviceVersion: version,
  })
  guard()
  if (
    access.path !== 'gateway' ||
    definition.action !== 'stock.read' ||
    definition.effect !== 'read' ||
    definition.digest !== definitionDigest
  )
    throw changed()
  const service = await activeService(serviceId, version)
  guard()
  // Independent review does not confer the right to bind or run this tool.
  if (
    !visible() ||
    !checkBinding(
      check,
      service.tools
        .filter((tool) => tool.effect === 'read')
        .map((tool) => ({ ...tool, serviceId: service.serviceId, version: service.version })),
    )
  )
    throw changed()
  return definition.title
}
function inspect(file?: File) {
  if (op.reason || !structured.value || !permitted() || !visible()) return
  invalidate()
  if (file) raw.value = ''
  const before = raw.value
  return op.run(async () => {
    const check = file ? await readCheck(file) : parseCheck(before)
    const title = await verify(check)
    if (before === raw.value && editing.value) verified.value = { check, title, file: file?.name }
  })
}
function filePicked(event: Event) {
  const field = event.target as HTMLInputElement
  const file = field.files?.[0]
  field.value = ''
  if (file) void inspect(file)
}
function choose() {
  if (!op.reason && verified.value && visible() && permitted()) {
    selected.value = true
    confirmed.value = false
    void nextTick(() => confirmBox.value?.focus())
  }
}
function save() {
  const base = samples.value,
    prior = original.value,
    agentId = target.value
  if (!editing.value || !base || reason.value || !permitted()) return
  const check = structured.value ? verified.value?.check : undefined
  const item: AgentSample = {
    id: prior?.id ?? requestId(),
    question: question.value.trim(),
    contains: contains.value.trim(),
    holdout: true,
    required: true,
    ...(check && { check }),
  }
  const items = prior ? base.items.map((row) => (row === prior ? item : row)) : [...base.items, item]
  const next = { revision: base.revision, items }
  return op.submit(async (command) => {
    guard()
    if (check) {
      try {
        await verify(check)
      } catch (error) {
        invalidate()
        // 首次核验失败时还没发出保存请求，不能把只读核验记成待核单。
        if (command.lookupOnly) throw error
        throw Error('未能重新核对只读工具。请检查授权和版本，重新导入再保存。')
      }
    }
    guard()
    try {
      const revision = await saveSamples(agentId, next, command)
      guard()
      samples.value = { revision, items }
      reset()
    } catch (cause) {
      if (PlatformError.uncertain(cause)) throw cause
      if (cause instanceof PlatformError && [403, 404].includes(cause.status)) {
        clear()
        throw Error('无法维护此助手的保留题。请核对当前空间与核题权限，确认核题人与作者是不同人员。')
      }
      if (cause instanceof PlatformError && cause.status === 409)
        throw Error('共用题集或授权已变化。当前输入仍保留，请核对后重新读取题集。')
      throw cause
    }
  }, '保留题已保存，请通知作者重新读取题集并按当前修订试跑。')
}
</script>

<template>
  <section v-if="permitted()" class="p-panel p-stack checks">
    <div>
      <h2>独立核题</h2>
      <p class="p-muted">请由原稿作者以外的成员维护必过题。这里仅读取同一空间的共用题集，不读取作者草稿。</p>
    </div>
    <div v-if="!samples" class="p-row">
      <label class="p-field"
        >助手编号<TrimInput
          v-model="target"
          maxlength="96"
          placeholder="向原作者索取助手编号"
          @keydown.enter.prevent="load"
      /></label>
      <Btn type="primary" :why="lookup" @click="load">读取共用题集</Btn>
    </div>
    <template v-else>
      <div class="p-between">
        <strong ref="summary" tabindex="-1"
          >助手 {{ target }} · 题集修订 {{ samples.revision }} · 共 {{ samples.items.length }} 题</strong
        >
        <div v-if="!editing" class="p-row">
          <Btn :why="op.reason" @click="load">重新读取题集</Btn>
          <Btn :why="op.reason" @click="clear">更换助手</Btn>
        </div>
      </div>
      <template v-if="!editing">
        <div class="p-row">
          <Btn type="primary" :why="full || (!visible() && missingSource)" @click="edit(undefined, true)"
            >导入补货核验题</Btn
          >
          <Btn :why="full" @click="edit()">添加文字保留题</Btn>
        </div>
        <p v-if="!samples.items.length" class="p-muted">
          题集为空。核题人可以添加保留题，原作者可另行添加人工题或确认生成题。
        </p>
        <article v-for="row in samples.items" :key="row.id" class="p-stack sample">
          <div class="p-between">
            <strong>{{
              row.holdout ? '保留题 · 必过' : row.origin ? '已选生成题 · 只读' : '人工题 · 只读'
            }}</strong>
            <Btn
              v-if="row.holdout"
              :why="op.reason || (!!row.check && !visible() && missingSource)"
              @click="edit(row)"
              >替换此保留题</Btn
            >
          </div>
          <p>{{ row.question }}</p>
          <p class="p-muted">{{ row.check ? '核题说明' : '回答须包含' }}「{{ row.contains }}」</p>
          <TrialEvidence v-if="row.check" :check="row.check" />
        </article>
      </template>
      <div v-else-if="!op.reason" class="p-stack sample">
        <h2>{{ original ? '替换' : '新增' }}{{ structured ? '补货核验题' : '文字保留题' }}</h2>
        <div class="p-grid">
          <label class="p-field"
            >问题<NInput type="textarea" ref="entry" v-model:value="question" :rows="3" maxlength="5000" />
          </label>
          <label class="p-field"
            >{{ structured ? '独立核题说明' : '回答须包含'
            }}<NInput type="textarea" v-model:value="contains" :rows="3" maxlength="500" />
          </label>
        </div>
        <template v-if="structured">
          <p class="p-muted">
            只导入合成数据，禁止真实交易、收件地址和凭据。说明供人核对，系统按实际请求和逐行复算判分。
          </p>
          <label v-if="!verified" class="p-field"
            >合成 JSON 文件 · 最大 64 KiB<FilePicker accept=".json,application/json" @change="filePicked"
          /></label>
          <details v-if="!verified" :open="!!raw">
            <summary>粘贴或修改合成 JSON</summary>
            <label class="p-field"
              >补货核验数据<NInput
                type="textarea"
                v-model:value="raw"
                :rows="5"
                maxlength="65536"
                :input-props="{ spellcheck: 'false' }"
              />
            </label>
            <Btn :why="!raw.trim() && '请先粘贴补货核验数据'" @click="inspect()">核对材料与只读版本</Btn>
          </details>
          <template v-if="verified">
            <div class="p-between">
              <strong ref="preview" tabindex="-1"
                >已核对{{ verified.file ? '文件 ' + verified.file : '粘贴的合成数据' }}</strong
              >
              <Btn @click="invalidate">更换核验数据</Btn>
            </div>
            <TrialEvidence :check="verified.check" preview />
            <Btn v-if="!selected" @click="choose"
              >选择只读库存版本 · {{ verified.title }} v{{ verified.check.binding.toolVersion }}</Btn
            >
            <p v-else class="p-success" role="status">
              已选择 {{ verified.title }} v{{ verified.check.binding.toolVersion }}。保存前将再次核对授权。
            </p>
          </template>
        </template>
        <NCheckbox v-if="!structured || selected" ref="confirmBox" v-model:checked="confirmed"
          >我已核对问题与依据，确认{{ original ? '只替换这道' : '新增这道' }}必过题，保留其他题目。</NCheckbox
        >
        <div class="p-row">
          <Btn type="primary" :why="reason" @click="save">确认保存保留题</Btn>
          <Btn @click="op.discard() && reset()">取消编辑</Btn>
        </div>
      </div>
    </template>
    <ResourceNotice :op="op" />
  </section>
</template>
<style scoped>
.checks,
.sample {
  min-width: 0;
  overflow-wrap: anywhere;
}
.sample {
  padding-top: 14px;
  border-top: 1px solid var(--line);
}
summary {
  cursor: pointer;
}
</style>
