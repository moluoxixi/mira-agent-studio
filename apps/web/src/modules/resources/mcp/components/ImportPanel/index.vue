<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NCheckboxGroup, NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import FilePicker from '../../../../../components/FilePicker/index.vue'
import { computed, onMounted, ref, watch } from 'vue'
import {
  materialWarning,
  type ActiveService,
  type ImportMaterial,
  type ToolImport,
  type ToolConnection,
  type Verification,
  type OnboardingReceipt,
} from '@mira/contracts/mcp'
import { extractFile } from '../../../../../utils/files/extract.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { useUnsaved } from '../../../../../composables/useUi.ts'
import { can, principal, requestId, PlatformError } from '../../../../../utils/request/platform.ts'
import { batchReceipt, importTools, verifyImported } from '../../importer.ts'
import { publishRequest, publishService, verifyTools } from '../../client.ts'

const props = defineProps<{ connections: ToolConnection[]; services: ActiveService[] }>()
const emit = defineEmits<{ published: [ActiveService] }>()
const { run, error, busy } = useOperation()
const formats = {
  mcp: '已登记 MCP',
  openapi: 'OpenAPI',
  swagger: 'Swagger',
  word: 'Word 正文',
  markdown: 'Markdown',
  curl: '脱敏 cURL',
  response: '响应样例',
  requirement: '接入需求',
}
const issues: Record<string, string> = {
  parameter_mismatch: '参数与登记不符或引用尚未展开',
  connection_required: '没有匹配的获准连接，已记为需求',
  unapproved_projection: '含未获准的返回字段',
  projection_changed: '各份材料的输出口径不同',
  unverified_operation: '操作后果或适配器待核实',
}
const kind = ref<ImportMaterial['kind']>('markdown')
const connection = ref('')
const service = ref('')
const reference = ref('')
const text = ref('')
const materials = ref<ImportMaterial[]>([])
const batch = ref<ToolImport>()
const checked = ref<Verification>()
const selected = ref<string[]>([])
const lookup = ref('')
const pending = ref('')
const notice = ref('')
const expanded = ref(false)
const user = principal.value!
const storage = ['mira-import', user.tenant, user.actor, user.identityEpoch, user.space].join('/')
const prior = computed(() =>
  Math.max(0, ...props.services.filter((s) => s.serviceId === service.value).map((s) => s.version)),
)
const sources = computed(() => props.services.filter((s) => s.connectionId === connection.value))
const wait = computed(() =>
  busy.value ? '正在核对，请等待完成' : pending.value ? '请先按原操作号核对结果' : '',
)
const addReason = computed(
  () =>
    wait.value ||
    (materials.value.length >= 12
      ? '一次最多 12 份，请移除重复材料'
      : kind.value === 'mcp'
        ? !sources.value.some((s) => s.digest === reference.value) && '请选择当前连接已登记的服务版本'
        : !text.value.trim()
          ? '请粘贴脱敏说明或选择文件'
          : materialWarning(text.value)),
)
const stageReason = computed(
  () =>
    wait.value ||
    (text.value.trim()
      ? '请先添加或清空编辑中的资料'
      : !/^[a-z][a-z0-9_-]{1,47}$/.test(service.value) || ['stock', 'procurement'].includes(service.value)
        ? '请填写 2 至 48 位、小写字母开头且未保留的标识'
        : materials.value.length === 0
          ? '请至少添加一份资料'
          : ''),
)
const checkReason = computed(
  () =>
    wait.value ||
    (!selected.value.length || selected.value.length > 8
      ? '请选择 1 至 8 个准备核验的操作'
      : selected.value.some((id) => batch.value?.items.find((i) => i.digest === id)?.state !== 'ready')
        ? '请先移除待核项或修正原材料'
        : ''),
)
function reset() {
  batch.value = undefined
  checked.value = undefined
  selected.value = []
  notice.value = ''
}
watch([connection, service, text, materials], reset, { deep: true, flush: 'sync' })
watch(
  selected,
  () => {
    checked.value = undefined
  },
  { deep: true, flush: 'sync' },
)
watch(connection, () => {
  materials.value = materials.value.filter((i) => i.kind !== 'mcp')
  reference.value = ''
})
useUnsaved(() => !!(text.value || (materials.value.length && !batch.value && !checked.value)))
function remember(id: string) {
  pending.value = id
  if (id) lookup.value = id
  try {
    if (id) sessionStorage.setItem(storage, id)
    else sessionStorage.removeItem(storage)
  } catch {
    /* original number remains visible */
  }
}
async function file(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || busy.value) return
  await run(async () => {
    if (file.size > 2_000_000 || !/\.(docx|md|json|ya?ml|txt)$/i.test(file.name))
      throw Error('请拆分为 2 MB 内的 Word、Markdown、JSON、YAML 或文本文件。')
    if (/\.docx$/i.test(file.name)) {
      kind.value = 'word'
      text.value = await extractFile(file)
    } else text.value = await file.text()
  })
}
function add() {
  if (addReason.value) return
  const sourceId = 'source_' + requestId()
  if (kind.value === 'mcp') {
    const s = sources.value.find((row) => row.digest === reference.value)
    if (!s) return
    materials.value.push({ kind: 'mcp', sourceId, serviceId: s.serviceId, version: s.version })
    reference.value = ''
  } else {
    materials.value.push({ kind: kind.value, sourceId, text: text.value.trim() })
    text.value = ''
  }
}
function edit(index: number) {
  const [item] = materials.value.splice(index, 1)
  kind.value = item.kind
  if (item.kind !== 'mcp') text.value = item.text
}
function apply(result: ToolImport | OnboardingReceipt) {
  if (result.state === 'unknown') {
    notice.value = '结果尚未到达，请保留原号稍后查询。'
    return
  }
  remember('')
  if ('items' in result) {
    selected.value = []
    checked.value = undefined
    batch.value = result
  } else if (result.state === 'published') {
    materials.value = []
    emit('published', result)
  } else if (result.state === 'verified' || result.state === 'blocked') checked.value = result
}
function send(id: string, action: () => Promise<ToolImport | OnboardingReceipt>) {
  return run(async () => {
    remember(id)
    notice.value = ''
    try {
      apply(await action())
    } catch (cause) {
      if (cause instanceof PlatformError && cause.status < 500 && cause.code !== 'BAD_RESPONSE') remember('')
      throw cause
    }
  })
}
function stage() {
  if (stageReason.value) return
  const id = requestId()
  const input = {
    requestId: id,
    connectionId: connection.value || undefined,
    serviceId: service.value,
    expectedRevision: prior.value,
    materials: [...materials.value],
  }
  return send(id, () => importTools(input))
}
function verify() {
  if (checkReason.value || !batch.value) return
  const id = requestId()
  const input = verifyImported(batch.value, selected.value, id)
  return send(id, () => verifyTools(input))
}
function publish() {
  if (wait.value || checked.value?.state !== 'verified') return
  const input = publishRequest(requestId(), checked.value)
  return send(input.requestId, () => publishService(input))
}
function recover() {
  const id = pending.value || lookup.value
  if (!id || busy.value) return
  return run(async () => apply(await batchReceipt(id)))
}
onMounted(() => {
  try {
    remember(sessionStorage.getItem(storage) ?? '')
  } catch {
    remember('')
  }
  if (pending.value) {
    expanded.value = true
    void recover()
  }
})
</script>
<template>
  <details
    class="p-stack import"
    :open="expanded"
    @toggle="expanded = ($event.target as HTMLDetailsElement).open"
  >
    <summary>从已有 MCP 或资料批量接入</summary>
    <p class="p-muted">仅核对已登记的操作。Word 在本地提取正文。导入不会运行命令、访问外链或提交业务单。</p>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <div class="p-row">
      <label class="p-field"
        >原操作号<TrimInput v-model="lookup" maxlength="96" :input-props="{ autocomplete: 'off' }"
      /></label>
      <Btn
        :why="busy ? '正在查询，请稍候' : !lookup && !pending && '请填写导入、核验或发布的原操作号'"
        @click="recover"
        >按原号核对</Btn
      >
    </div>
    <p v-if="pending" role="status">待核对 {{ pending }}。结果确认前请保留原操作号。</p>
    <div v-else class="p-stack">
      <div class="p-form">
        <label class="p-field"
          >登记连接<BaseSelect
            v-model:value="connection"
            :options="[
              { value: '', label: '尚无连接，仅登记需求' },
              ...connections.map((s) => ({ value: s.connectionId, label: s.title })),
            ]"
        /></label>
        <label class="p-field"
          >服务标识<TrimInput v-model="service" placeholder="例如 branches" maxlength="48"
        /></label>
        <label class="p-field">资料类型<BaseSelect v-model:value="kind" :options="formats" /></label>
      </div>
      <label v-if="kind === 'mcp'" class="p-field"
        >现有版本<BaseSelect
          v-model:value="reference"
          :options="[
            { value: '', label: '选择登记连接中的服务' },
            ...sources.map((s) => ({ value: s.digest, label: s.serviceId + ' v' + s.version })),
          ]"
      /></label>
      <template v-else>
        <label class="p-field"
          >脱敏内容<NInput
            type="textarea"
            v-model:value="text"
            :rows="4"
            maxlength="64000"
            placeholder="GET /branches 参数：store 返回：sku,available"
          />
        </label>
        <label class="p-field"
          >本地资料<FilePicker accept=".docx,.md,.json,.yaml,.yml,.txt" @change="file"
        /></label>
        <p v-if="text && materialWarning(text)" role="alert" class="p-error">{{ materialWarning(text) }}</p>
      </template>
      <div class="p-row">
        <Btn :why="addReason" @click="add">添加资料</Btn>
        <Btn :why="stageReason" @click="stage">提取并比较 {{ materials.length }} 份资料</Btn>
      </div>
      <div class="p-between" v-for="(m, i) in materials" :key="m.sourceId">
        <span>{{ formats[m.kind] }} · {{ m.sourceId }}</span>
        <div class="p-row">
          <Btn
            v-if="m.kind !== 'mcp'"
            :why="wait || (!!text && '请先添加或清空编辑中的资料')"
            @click="edit(i)"
            >修正</Btn
          >
          <Btn :why="wait" @click="materials.splice(i, 1)">移除</Btn>
        </div>
      </div>
      <template v-if="batch">
        <p class="p-muted">
          {{ batch.state === 'requirement' ? '接入需求已登记。暂无可接入操作。' : '请勾选需要核验的操作。' }}
          原号 {{ batch.requestId }}
        </p>
        <NCheckboxGroup v-model:value="selected" class="p-stack"
          ><section v-for="item in batch.items" :key="item.digest" class="p-stack item">
            <NCheckbox v-if="item.state === 'ready'" :value="item.digest"
              >{{ item.method }} {{ item.path }} · {{ item.proposal?.name }} ·
              {{ item.proposal?.effect === 'write' ? '写入，需双审' : '只读' }}</NCheckbox
            >
            <strong v-else
              >{{ item.method }} {{ item.path }} ·
              {{ item.state === 'blocked' ? '待核对' : '接入需求' }}</strong
            >
            <span v-if="item.proposal"
              >输入 {{ item.proposal.parameters.join('、') }} · 返回
              {{ item.proposal.fields.join('、') }}</span
            >
            <span v-for="reason in item.differences" :key="reason" class="p-error">{{
              issues[reason] ?? '请核对登记的定义'
            }}</span>
            <p class="p-muted" v-for="e in item.evidence" :key="e.sourceId + e.location">
              {{ formats[e.kind] }} · {{ e.location }} · {{ e.sourceId }} · 摘要 {{ e.digest.slice(0, 10) }}
              <span v-if="e.inputs.length"> · 输入 {{ e.inputs.join('、') }}</span>
              <span v-if="e.outputs.length"> · 返回 {{ e.outputs.join('、') }}</span>
            </p>
          </section></NCheckboxGroup
        >
        <Btn
          v-if="batch.state === 'imported' && can('onboarding.verifyTools')"
          :why="checkReason"
          @click="verify"
          >核验所选 {{ selected.length }} 项</Btn
        >
      </template>
      <template v-if="checked">
        <p role="status">
          {{ checked.serviceId }} v{{ checked.expectedRevision + 1 }} · 核验号 {{ checked.requestId }}
        </p>
        <p v-for="check in checked.checks" :key="check.name">
          {{ check.name }} · {{ check.state === 'verified' ? '核验通过' : '待修正，请核对登记版本与范围' }}
        </p>
        <Btn
          v-if="can('onboarding.publishService')"
          :why="wait || (checked.state !== 'verified' && '请先修正或移除失败项，再核验全部所选操作')"
          @click="publish"
          >发布所选操作</Btn
        >
      </template>
    </div>
  </details>
</template>
<style scoped>
.import,
.item {
  border-top: 1px solid var(--line);
  padding-top: 1rem;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
</style>
