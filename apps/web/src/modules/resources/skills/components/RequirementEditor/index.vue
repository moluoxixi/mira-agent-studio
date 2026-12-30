<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NCheckboxGroup } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed } from 'vue'
import { actionPolicies, type ToolAction } from '@mira/contracts/tool-policy'
import {
  isSkillRequirements,
  type SkillInput,
  type SkillRequirement,
  type SkillRequirements,
} from '@mira/contracts/skills'
import { skillIssues, type SkillIssueCode } from '@mira/domain/skill-requirements'

const props = defineProps<{ readonly: boolean; previous: SkillRequirements; matching?: boolean }>()
const model = defineModel<SkillRequirements>({ required: true })
const actions: Record<ToolAction, string> = {
  'stock.read': '查询库存',
  'stock.receipt': '查询出库回执',
  'stock.submit': '提交出库申请',
  'stock.cancel': '撤回出库申请',
  'procurement.fulfill': '履行采购',
}
const writes = (Object.keys(actions) as ToolAction[]).filter((key) => actionPolicies[key].effect === 'write')
const messages: Partial<Record<SkillIssueCode, string>> = {
  definition: '请填写业务对象、每行代表什么，以及至少一个含单位和含义的输出字段。',
  input: '请提供输入来源。必需项只能引用已有必需项的输出。',
  cycle: '输入形成循环，请改用用户提供、当前上下文或其他独立来源。',
  forbidden: '所需动作与禁令冲突，请调整业务步骤或核对禁止的操作。',
  manual: '实时查询、指定系统或写入动作不能由手填数据代替。',
}
const issues = computed(() => skillIssues(model.value).filter((row) => row.code !== 'unconfirmed'))
const reason = computed(() =>
  !isSkillRequirements(model.value)
    ? '请核对字段名、数量、时效和来源标识。字段名用字母开头，仅含字母、数字、下划线且不能重复。'
    : issues.value.length
      ? '请处理列出的依赖冲突后再确认'
      : false,
)
const current = () => model.value.items
function inputLabel(value: SkillInput) {
  const origin =
    value.source === 'requirement'
      ? value.requirementId + ' / ' + value.output
      : value.source === 'user'
        ? '用户提供'
        : '当前上下文'
  return value.name + '（' + origin + '）'
}
function change(row?: SkillRequirement) {
  if (props.readonly) return
  model.value.confirmed = false
  if (!row) return
  const previous = props.previous.items.find((item) => item.id === row.id)
  if (previous && row.version === previous.version) row.version++
}
function add() {
  if (props.readonly || current().length >= 16) return
  const ids = new Set([...current(), ...props.previous.items].map((row) => row.id))
  let n = 1
  while (ids.has('need-' + n)) n++
  change()
  current().push({
    id: 'need-' + n,
    version: 1,
    action: 'stock.read',
    effect: 'read',
    object: '',
    grain: '',
    scope: 'current',
    freshnessSeconds: 600,
    count: 1,
    required: true,
    allowManual: false,
    inputs: [],
    outputs: [],
    forbidden: [],
  })
}
function remove(index: number) {
  if (props.readonly) return
  current().splice(index, 1)
  change()
}
function action(row: SkillRequirement, value: ToolAction) {
  if (props.readonly) return
  if (!Object.hasOwn(actionPolicies, value)) return
  change(row)
  row.action = value
  row.effect = actionPolicies[value].effect
}
function pin(row: SkillRequirement, checked: boolean) {
  if (props.readonly) return
  change(row)
  if (checked) row.requiredSource = { installation: '', serviceId: '' }
  else delete row.requiredSource
}
function inputSource(row: SkillRequirement, index: number, source: SkillInput['source']) {
  if (props.readonly) return
  change(row)
  const { name } = row.inputs[index]
  if (source === 'requirement') {
    const first = current().find((item) => item.id !== row.id && item.outputs.length)
    if (first) row.inputs[index] = { name, source, requirementId: first.id, output: first.outputs[0].name }
  } else if (source === 'user' || source === 'context') row.inputs[index] = { name, source }
}
function upstream(row: SkillRequirement) {
  return current().filter((item) => item.id !== row.id && item.outputs.length)
}
function selectedInput(owner: SkillRequirement, item: SkillInput, selected: string) {
  if (props.readonly || item.source !== 'requirement') return
  const row = current().find((r) => r.id === selected)
  if (row?.outputs.length) {
    change(owner)
    item.requirementId = row.id
    item.output = row.outputs[0].name
  }
}
function removeField(row: SkillRequirement, key: 'inputs' | 'outputs', index: number) {
  if (props.readonly) return
  change(row)
  row[key].splice(index, 1)
}
function addField(row: SkillRequirement, output: boolean) {
  if (props.readonly) return
  const values = output ? row.outputs : row.inputs
  if (values.length >= (output ? 24 : 12)) return
  change(row)
  let n = 1
  while (values.some((field) => field.name === 'field' + n)) n++
  if (output) row.outputs.push({ name: 'field' + n, meaning: '', unit: '' })
  else row.inputs.push({ name: 'field' + n, source: 'user' })
}
</script>

<template>
  <section class="p-stack requirements" aria-label="业务依赖">
    <div class="p-row p-between">
      <h2>业务依赖</h2>
      <span class="p-badge"
        >{{ model.confirmed ? '已核对' : '待确认' }} · 词表第 {{ model.vocabularyRevision }} 版</span
      >
    </div>
    <p v-if="matching" class="p-muted">请核对数据来源、时间和计量口径。文本任务可确认无需外部依赖。</p>
    <p v-else class="p-muted">
      说明每一步需要什么数据。助手在使用空间选择符合要求的系统，技能本身不授予操作权限。
    </p>
    <p v-if="!model.items.length">
      {{
        model.confirmed
          ? '已确认不依赖外部数据或操作。'
          : '尚未声明依赖。请核对说明和配套文件，再确认是否需要其他系统。'
      }}
    </p>
    <article v-for="(row, index) in model.items" :key="row.id" class="p-panel p-stack">
      <div class="p-between p-row">
        <strong>{{ row.id }} · {{ actions[row.action] }} · 第 {{ row.version }} 版</strong>
        <Btn v-if="!readonly" @click="remove(index)">移除此项</Btn>
      </div>
      <template v-if="readonly">
        <p>
          {{ row.required ? '必需' : '可选' }} · {{ row.object }} · 每行一个{{ row.grain }} ·
          {{ row.count }} 条 · {{ row.freshnessSeconds ? row.freshnessSeconds + ' 秒内' : '实时' }} ·
          {{ row.allowManual ? '允许手填' : '仅系统提供' }}
        </p>
        <p>
          输入
          {{ row.inputs.map(inputLabel).join('、') }}
        </p>
        <p>输出 {{ row.outputs.map((v) => v.name + '（' + v.meaning + '，' + v.unit + '）').join('、') }}</p>
        <p>
          范围 {{ row.scope === 'current' ? '使用空间' : row.scope }} ·
          {{
            row.requiredSource
              ? '限定 ' + row.requiredSource.installation + ' / ' + row.requiredSource.serviceId
              : '可替换来源'
          }}
        </p>
        <p v-if="row.forbidden.length">禁止 {{ row.forbidden.map((v) => actions[v]).join('、') }}</p>
      </template>
      <div v-else class="p-stack" @input="change(row)">
        <div class="p-form">
          <label class="p-field"
            >所需动作<BaseSelect :value="row.action" @update:value="action(row, $event)" :options="actions"
          /></label>
          <label class="p-field"
            >业务对象<TrimInput v-model="row.object" maxlength="96" placeholder="例如库存"
          /></label>
          <label class="p-field"
            >每行代表什么<TrimInput v-model="row.grain" maxlength="96" placeholder="例如门店与商品"
          /></label>
          <label class="p-field"
            >最多滞后几秒（0 表示实时）<BaseNumber v-model="row.freshnessSeconds" :min="0" :max="31536000"
          /></label>
          <label class="p-field"
            >至少需要多少条<BaseNumber v-model="row.count" :min="1" :max="1000000"
          /></label>
          <label class="p-field"
            >适用空间（current 表示使用空间）<TrimInput v-model="row.scope" maxlength="96"
          /></label>
        </div>
        <div class="p-row">
          <NCheckbox v-model:checked="row.required" @update:checked="change(row)">必需</NCheckbox>
          <NCheckbox v-model:checked="row.allowManual" @update:checked="change(row)"
            >允许经核实的手填数据</NCheckbox
          >
          <NCheckbox :checked="!!row.requiredSource" @update:checked="pin(row, $event)"
            >必须使用指定系统</NCheckbox
          >
        </div>
        <div v-if="row.requiredSource" class="p-form">
          <label class="p-field"
            >安装标识<TrimInput v-model="row.requiredSource.installation" maxlength="96"
          /></label>
          <label class="p-field"
            >服务标识<TrimInput v-model="row.requiredSource.serviceId" maxlength="48"
          /></label>
        </div>
        <div class="p-row">
          <strong>禁止操作</strong>
          <NCheckboxGroup v-model:value="row.forbidden" @update:value="change(row)" class="p-row"
            ><NCheckbox v-for="key in writes" :key="key" :value="key">{{
              actions[key]
            }}</NCheckbox></NCheckboxGroup
          >
        </div>
        <div class="p-row p-between">
          <strong>输入来源</strong
          ><Btn
            :why="row.inputs.length >= 12 && '最多 12 项，请先移除不需要的输入'"
            @click="addField(row, false)"
            >添加输入</Btn
          >
        </div>
        <div v-for="(item, i) in row.inputs" :key="i" class="p-form">
          <label class="p-field">参数名<TrimInput v-model="item.name" maxlength="48" /></label>
          <label class="p-field"
            >由谁提供<BaseSelect
              :value="item.source"
              @update:value="inputSource(row, i, $event)"
              :options="[
                { value: 'user', label: '用户提供' },
                { value: 'context', label: '当前上下文' },
                ...(upstream(row).length || item.source === 'requirement'
                  ? [{ value: 'requirement', label: '前置依赖输出' }]
                  : []),
              ]"
          /></label>
          <template v-if="item.source === 'requirement'">
            <label class="p-field"
              >前置依赖<BaseSelect
                :value="item.requirementId"
                @update:value="selectedInput(row, item, $event)"
                :options="
                  upstream(row).map((other) => ({
                    value: other.id,
                    label: other.id + ' · ' + actions[other.action],
                  }))
                "
            /></label>
            <label class="p-field"
              >使用字段<BaseSelect
                v-model:value="item.output"
                @update:value="change(row)"
                :options="
                  (model.items.find((v) => v.id === item.requirementId)?.outputs ?? []).map((field) => ({
                    value: field.name,
                    label: field.name,
                  }))
                "
            /></label>
          </template>
          <Btn @click="removeField(row, 'inputs', i)">移除输入</Btn>
        </div>
        <div class="p-row p-between">
          <strong>必要输出</strong
          ><Btn
            :why="row.outputs.length >= 24 && '最多 24 项，请先移除不需要的输出'"
            @click="addField(row, true)"
            >添加输出</Btn
          >
        </div>
        <div v-for="(item, i) in row.outputs" :key="i" class="p-form">
          <label class="p-field">字段名<TrimInput v-model="item.name" maxlength="48" /></label>
          <label class="p-field"
            >业务含义<TrimInput v-model="item.meaning" maxlength="96" placeholder="例如可用库存"
          /></label>
          <label class="p-field"
            >单位<TrimInput v-model="item.unit" maxlength="96" placeholder="例如件、箱或无单位"
          /></label>
          <Btn @click="removeField(row, 'outputs', i)">移除输出</Btn>
        </div>
      </div>
    </article>
    <p v-for="(issue, index) in issues" :key="index" class="p-error" role="alert">
      {{ issue.id }} · {{ issue.required ? '必需' : '可选' }}{{ issue.field ? ' · ' + issue.field : '' }} ·
      {{ messages[issue.code] }}
    </p>
    <div v-if="!readonly" class="p-row">
      <Btn :why="model.items.length >= 16 && '最多 16 项，请先移除不需要的依赖'" @click="add">添加依赖</Btn>
      <Btn v-if="!model.confirmed" :why="reason" @click="model.confirmed = true">
        {{ model.items.length ? '确认以上业务要求' : '已核对，无外部依赖' }}
      </Btn>
      <Btn v-else @click="change()">重新核对</Btn>
    </div>
    <p v-if="!model.confirmed && !matching" class="p-muted">依赖待确认时可暂存草稿，确认并保存后方可发布。</p>
  </section>
</template>

<style scoped>
.requirements {
  border-top: 1px solid var(--border);
  padding-top: 1rem;
}
.requirements article {
  min-width: 0;
}
.requirements .p-form {
  align-items: end;
}
.requirements p {
  overflow-wrap: anywhere;
}
</style>
