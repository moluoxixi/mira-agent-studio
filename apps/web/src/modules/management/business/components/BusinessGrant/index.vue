<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Action } from '@mira/domain/types'
import type { Capability, Service } from '@mira/contracts/mcp'
import type { BusinessRule } from '@mira/domain/business'
import type { OperationKind } from '@mira/contracts/operations'
import { team } from '../../../../../composables/useSession'
import { ui } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{
  previous?: BusinessRule
  tools: { id: string; name: string; service: Service; cap: Capability }[]
}>()
const emit = defineEmits<{ save: [x: Action]; close: [] }>()
const prior = props.previous
const key = ref(prior ? prior.service + '/' + prior.tool : '')
const valid = computed(() =>
  props.tools.filter((t) => t.service.enabled && t.service.allowed.includes(t.cap.id)),
)
const picked = computed(() => valid.value.find((t) => t.id === key.value))
const inputs = computed(() => Object.keys(picked.value?.cap.schema?.properties || {}))
const kind = ref<OperationKind>(prior?.kind || 'write')
const agents = ref([...(prior?.agents || [])]),
  people = ref([...(prior?.people || [])]),
  approvers = ref([...(prior?.approvers || [])])
const fields = ref([...(prior?.fields || [])]),
  results = ref(prior?.results.join('，') || '')
const chosen = computed(() => team.value.members.filter((m) => people.value.includes(m.id)))
const scopeField = ref(prior?.scopeField || ''),
  scopes = ref<Record<string, string>>(
    Object.fromEntries(Object.entries(prior?.scopes || {}).map(([k, v]) => [k, v.join('，')])),
  )
const amountField = ref(prior?.amountField || ''),
  quantityField = ref(prior?.quantityField || ''),
  receiptTool = ref(prior?.receiptTool || '')
const amount = ref(prior?.amountLimit),
  daily = ref(prior?.dailyAmount),
  qty = ref(prior?.quantityLimit),
  count = ref(prior?.dayLimit)
const till = ref(
  new Date(
    Math.max(Date.now() + 86400000, prior?.until || Date.now() + 30 * 86400000) -
      new Date().getTimezoneOffset() * 60000,
  )
    .toISOString()
    .slice(0, 16),
)
const note = ref(''),
  risk = ref(false),
  preview = ref(false)
const lookup = computed(() =>
  valid.value.filter(
    (t) =>
      t.service.id === picked.value?.service.id &&
      t.id !== key.value &&
      t.cap.readOnly &&
      Object.hasOwn(t.cap.schema?.properties || {}, 'operationId'),
  ),
)
const split = (s: string) => s.split(/[，,\s]+/).filter(Boolean)
const names = (ids: string[]) =>
  ids
    .map(
      (id) =>
        team.value.members.find((m) => m.id === id)?.name ||
        team.value.agents.find((a) => a.id === id)?.draft.name ||
        '已移除',
    )
    .join('、') || '无'
const levels = { query: '只读查询', write: '新增或修改', critical: '付款、批量删除等高影响操作' }
watch(key, () => {
  if (prior) return
  kind.value = picked.value?.cap.readOnly ? 'query' : 'write'
  fields.value = []
  scopeField.value = quantityField.value = amountField.value = receiptTool.value = ''
  results.value = picked.value?.service.type === 'sample' ? 'code，product' : ''
  risk.value = false
})
const blocked = computed(() => {
  if (ui.pending) return '正在保存，请稍候'
  if (!picked.value) return '请先启用并选择工具'
  if (!agents.value.length || !people.value.length || !approvers.value.length)
    return '请分别选择助手、执行人和审批人'
  if (people.value.some((id) => !approvers.value.some((a) => a !== id)))
    return '请另选一位和执行人不同的审批人'
  if (!split(results.value).length) return '请指定结果中允许交付的字段'
  if (scopeField.value && chosen.value.some((m) => !split(scopes.value[m.id] || '').length))
    return '请为每个执行人填写数据范围'
  if (amountField.value && (!amount.value || !daily.value)) return '请填写单笔和每日金额上限'
  if (quantityField.value && !qty.value) return '请填写单笔数量上限'
  if (
    kind.value === 'critical' &&
    (!count.value || !risk.value || (!amountField.value && !quantityField.value))
  )
    return '请设置每日次数、金额或数量上限并确认高影响授权'
  if (!(Date.parse(till.value) > Date.now())) return '请填写未来的到期时间'
  return note.value.trim() ? '' : '请填写授权原因'
})
function save() {
  if (!picked.value || blocked.value) return
  if (!preview.value) {
    preview.value = true
    return
  }
  emit('save', {
    op: 'rule',
    service: picked.value.service.id,
    tool: picked.value.cap.id,
    kind: kind.value,
    enabled: true,
    agents: agents.value,
    people: people.value,
    approvers: approvers.value,
    fields: fields.value,
    results: split(results.value),
    scopeField: scopeField.value,
    scopes: Object.fromEntries(chosen.value.map((m) => [m.id, split(scopes.value[m.id] || '')])),
    amountField: amountField.value,
    amountLimit: amount.value,
    dailyAmount: daily.value,
    quantityField: quantityField.value,
    quantityLimit: qty.value,
    dayLimit: count.value || undefined,
    receiptTool: receiptTool.value,
    until: Date.parse(till.value),
    reason: note.value,
    confirmRisk: risk.value,
  })
}
const summary = computed(() => [
  ['操作', prior && levels[prior.kind], levels[kind.value]],
  ['助手', prior && names(prior.agents), names(agents.value)],
  ['执行身份', prior && names(prior.people), names(people.value)],
  ['审批人', prior && names(prior.approvers), names(approvers.value)],
  ['可提交', prior?.fields.join('、'), fields.value.join('、') || '无'],
  ['可交付', prior?.results.join('、'), split(results.value).join('、')],
  [
    '数据范围',
    prior?.scopeField &&
      Object.entries(prior.scopes || {})
        .map(([id, v]) => names([id]) + ' ' + v.join('、'))
        .join(' / '),
    scopeField.value
      ? chosen.value.map((m) => m.name + ' ' + scopes.value[m.id]).join(' / ')
      : '以业务系统为准',
  ],
  [
    '金额上限',
    prior?.amountField && prior.amountLimit + ' / ' + prior.dailyAmount,
    amountField.value ? amount.value + ' / ' + daily.value : '未指定',
  ],
  ['单笔数量', prior?.quantityLimit, quantityField.value ? qty.value : '未指定'],
  ['每日次数', prior?.dayLimit, count.value || '未指定'],
  ['到期', prior && dateTime(prior.until), dateTime(Date.parse(till.value))],
])
</script>
<template>
  <Modal
    :title="preview ? '确认授权变更' : prior ? '修改操作授权' : '添加操作授权'"
    :width="680"
    :exit="() => emit('close')"
  >
    <div class="stack" v-if="!preview">
      <label v-if="!prior" class="field"
        >业务工具<select v-model="key">
          <option value="">请选择已获准的工具</option>
          <option v-for="t in valid" :value="t.id">{{ t.name }}</option>
        </select></label
      >
      <p v-else class="info">{{ picked?.name || '原工具已停用，请先恢复并重新授权' }}</p>
      <template v-if="picked">
        <label class="field"
          >操作类型<select v-model="kind">
            <option v-if="picked.cap.readOnly" value="query">只读查询</option>
            <option value="write">新增或修改</option>
            <option value="critical">付款、批量删除等高影响操作</option>
          </select></label
        >
        <fieldset>
          <legend>可用助手</legend>
          <div class="choices">
            <label v-for="a in team.agents"
              ><input type="checkbox" v-model="agents" :value="a.id" />{{ a.draft.name }}</label
            >
          </div>
          <p class="hint">还需要在助手中绑定这个工具。</p>
        </fieldset>
        <fieldset>
          <legend>允许的执行身份</legend>
          <div class="choices">
            <label v-for="m in team.members.filter((m) => !m.digital || m.staffVisible)"
              ><input type="checkbox" v-model="people" :value="m.id" />{{ m.name
              }}{{ m.digital ? ' · ' + m.staffCode : '' }}</label
            >
          </div>
          <p class="hint">个人委托需要同时选中委托人和数字员工，只使用双方共有的权限。</p>
        </fieldset>
        <fieldset>
          <legend>独立审批人</legend>
          <div class="choices">
            <label v-for="m in team.members.filter((m) => !m.digital)"
              ><input type="checkbox" v-model="approvers" :value="m.id" />{{ m.name }}</label
            >
          </div>
          <p v-if="team.members.filter((m) => !m.digital).length < 2" class="hint">
            请先在团队与权限中邀请另一位成员，发起人不能自批。
          </p>
        </fieldset>
        <fieldset v-if="inputs.length">
          <legend>允许提交的字段</legend>
          <div class="choices">
            <label v-for="k in inputs"><input type="checkbox" v-model="fields" :value="k" />{{ k }}</label>
          </div>
        </fieldset>
        <label class="field"
          >允许交付的结果字段<input v-model="results" placeholder="按业务方约定填写，如 receipt，status"
        /></label>
        <label class="field"
          >按字段限制数据范围<select v-model="scopeField">
            <option value="">由业务系统核对范围</option>
            <option v-for="k in fields">{{ k }}</option>
          </select></label
        >
        <template v-if="scopeField"
          ><label v-for="m in chosen" class="field"
            >{{ m.name }} 可办理的 {{ scopeField
            }}<input v-model="scopes[m.id]" placeholder="多个值用逗号分隔" /></label
        ></template>
        <label class="field"
          >金额字段<select v-model="amountField">
            <option value="">不涉及金额</option>
            <option v-for="k in fields">{{ k }}</option>
          </select></label
        >
        <div v-if="amountField" class="pair">
          <label class="field">单笔上限（元）<input type="number" min="0.01" v-model.number="amount" /></label
          ><label class="field"
            >每日上限（元）<input type="number" min="0.01" v-model.number="daily"
          /></label>
        </div>
        <div class="pair">
          <label class="field"
            >数量字段<select v-model="quantityField">
              <option value="">不涉及数量</option>
              <option v-for="k in fields">{{ k }}</option>
            </select></label
          >
          <label class="field" v-if="quantityField"
            >单笔数量上限<input type="number" min="1" v-model.number="qty"
          /></label>
        </div>
        <label class="field"
          >每日操作次数<input type="number" min="1" v-model.number="count" placeholder="选填，高影响操作必填"
        /></label>
        <label class="field" v-if="lookup.length"
          >按操作编号查单<select v-model="receiptTool">
            <option value="">交由人工核对</option>
            <option v-for="o in lookup" :value="o.cap.id">{{ o.name }}</option>
          </select></label
        >
        <label class="field">授权到期时间<input type="datetime-local" v-model="till" /></label>
        <label class="field"
          >授权原因<input v-model="note" maxlength="180" placeholder="请勿填写业务正文或凭据"
        /></label>
        <label v-if="kind === 'critical'" class="info warn"
          ><input type="checkbox" v-model="risk" /> 我已核实高影响操作的范围和限额，同意单独开启</label
        >
      </template>
    </div>
    <div v-else class="stack">
      <h3>{{ picked?.name }}</h3>
      <div class="compare">
        <b>核对项目</b><b>变更前</b><b>本次授权</b>
        <template v-for="r in summary"
          ><span>{{ r[0] }}</span
          ><span>{{ r[1] || '—' }}</span
          ><strong>{{ r[2] }}</strong></template
        >
      </div>
      <p class="info">获准后仍需独立审批，业务系统会核对最终权限。历史批准不会自动转为新授权。</p>
    </div>
    <template #footer
      ><button class="secondary" @click="preview ? (preview = false) : emit('close')">
        {{ preview ? '上一步' : '取消' }}</button
      ><Btn class="primary" :why="blocked" @click="save">{{
        preview ? '确认授权' : '核对变更'
      }}</Btn></template
    >
  </Modal>
</template>
<style scoped>
fieldset {
  border: 1px solid var(--line);
  border-radius: 12px;
  min-width: 0;
  padding: 10px 15px 14px;
}
legend {
  font-weight: 600;
  padding: 0 4px;
}
.choices {
  display: flex;
  gap: 10px 18px;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
}
.hint {
  margin-top: 8px;
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.compare {
  display: grid;
  grid-template-columns: 1fr 1.4fr 1.4fr;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.compare > * {
  padding: 10px 6px;
  border-bottom: 1px solid var(--line);
}
.compare strong {
  color: var(--dark);
}
@media (max-width: 520px) {
  .pair {
    grid-template-columns: 1fr;
  }
  .compare {
    font-size: 13px;
  }
}
</style>
