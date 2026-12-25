<script setup lang="ts">
import { computed, ref } from 'vue'
import { state } from '../../../../../composables/useSession'
import { dateTime, dateInput } from '../../../../../utils/time'
import type { Action } from '@mira/domain/types'
import {
  audiences,
  eligible,
  enterprises,
  gatewayCaps,
  gatewayKinds,
  gatewayPeople,
  gatewayPurposes,
  gatewayServices,
  gatewayVersions,
  receivers,
  type GatewayCap,
  type GatewayPanel,
  type GatewayService,
  type GatewayView,
  type Principal,
  type Receiver,
} from '@mira/domain/gateway'
import Modal from '../../../../../components/Modal/index.vue'

const props = defineProps<{ view: GatewayView; panel: GatewayPanel; busy: boolean }>()
const emit = defineEmits<{ close: []; save: [action: Action] }>()
const s = props.view.space
const { mode, grant, app, scope, service } = props.panel
const names = {
  trial: '本机业务联测',
  configure: '配置服务空间',
  apply: grant ? '扩权或续期' : '申请接入',
  review: '审批接入范围',
  limit: '调整调用限额',
  publish: '发布新版',
}
const labels = {
  trial: '执行联测',
  configure: '保存配置',
  apply: '提交申请',
  review: '批准所选范围',
  limit: '保存限额',
  publish: '发布并通知',
}
const conf = ref({
  enterprise: s.enterprise,
  enabled: s.enabled,
  owner: s.owner || state.value.me.id,
  department: s.department,
  reviewers: [...s.reviewers],
  approvers: [...s.approvers],
})
const fields = ref({
  app: app?.id || '',
  name: '',
  transport: app?.transport || 'direct',
  audience: app?.audience || 'named',
  origin: s.enterprise === 'east' ? 'west' : 'east',
  principal: (grant?.principal || (app?.audience === 'partner' ? 'supplier' : 'wang')) as Principal,
  receiver: (grant?.receiver || 'self') as Receiver,
  service: (grant?.service || 'inventory') as GatewayService,
  binding: grant?.binding?.id || '',
})
const tools =
  props.view.previews
    .find((p) => p.id === grant?.id)
    ?.approved.filter((k) => gatewayCaps[k].kind === '工具') || []
const trial = ref({ name: tools[0], code: 'A01', price: 4200, receipt: '' })
const operation = mode === 'trial' ? crypto.randomUUID() : ''
const selected = ref<GatewayCap[]>(grant?.listed.slice() || [])
const expiry = ref(dateInput(Math.max(Date.now() + 30 * 86400000, grant?.expires || 0)))
const retire = ref(dateInput(Date.now() + 7 * 86400000))
const limits = ref({
  ...(scope === 'app' ? app?.limit : service ? s.limits[service] : props.view.enterpriseLimit)!,
})
const decisions = ref<Partial<Record<GatewayCap, string>>>(
  Object.fromEntries((grant?.requested || []).map((k) => [k, 'deny'])),
)
const listed = computed(() => grant?.requested.filter((k) => decisions.value[k] !== 'deny') || [])
const approved = computed(() => grant?.requested.filter((k) => decisions.value[k] === 'use') || [])
const bindings = computed(() => props.view.trusted?.filter((b) => !app || b.client === app.client) || [])
const binding = computed(() => bindings.value.find((b) => b.id === fields.value.binding))
const roles = computed(() =>
  Object.entries(gatewayPeople).filter(
    ([id]) =>
      id !== 'verified' && (fields.value.audience === 'partner' ? id === 'supplier' : id !== 'supplier'),
  ),
)
function switchScope() {
  fields.value.principal = fields.value.audience === 'partner' ? 'supplier' : 'wang'
  reset()
}
function reset() {
  if (fields.value.principal !== 'post') fields.value.receiver = 'self'
  selected.value = []
}
const available = computed(() =>
  props.view.trusted
    ? binding.value?.caps || []
    : eligible({ ...fields.value, version: s.current, binding: undefined }),
)
const why = computed(() => {
  if (props.busy) return '正在保存，请等待当前操作结束'
  if (mode === 'trial') {
    if (!tools.includes(trial.value.name)) return '请先为应用申请工具权限'
    if (
      trial.value.name === 'adjust_price' &&
      (!Number.isInteger(trial.value.price) || trial.value.price < 1 || trial.value.price > 10000)
    )
      return '请填写 1 至 10000 分的整数价格'
    if (trial.value.name === 'receipt_status' && !trial.value.receipt) return '请先选择本授权下的调价回执'
  }
  if (mode === 'configure') {
    if (!conf.value.department.trim() || !conf.value.owner) return '请填写业务部门并指定服务负责人'
    if (conf.value.enabled && !props.view.available) return '此环境禁用接入，请在隔离验收环境启用'
  }
  if (mode === 'apply') {
    const principal = fields.value.principal
    if (
      !props.view.trusted &&
      (s.paused.includes(principal) ||
        (principal === 'personal' && (s.paused.includes('post') || s.paused.includes('wang'))))
    )
      return '当前身份已停用，请更换身份或恢复申请资格'
    if (!app && !fields.value.name.trim()) return '请填写接入应用名称'
    if (props.view.trusted && !binding.value) return '请先选择已登记的企业授权'
    if (!selected.value.length || selected.value.some((k) => !available.value.includes(k)))
      return '请至少选择一项当前身份可用的能力'
    if (selected.value.includes('adjust_price') && !selected.value.includes('receipt_status'))
      return '申请调价前请一并勾选回执核对'
    if (!(Date.parse(expiry.value) > Date.now())) return '请设置将来的到期时间'
  }
  if (mode === 'review') {
    if (!listed.value.length) return '请选取可见或可使用的能力，不授予权限时请驳回'
    if (approved.value.includes('adjust_price') && !approved.value.includes('receipt_status'))
      return '需要同时批准回执核对，请将它设为可使用'
  }
  if (mode === 'limit' && Object.values(limits.value).some((n) => !Number.isInteger(n) || n <= 0))
    return '请填写大于零的整数限额'
  if (mode === 'publish' && !(Date.parse(retire.value) > Date.now())) return '请填写将来的兼容截止时间'
  return ''
})
function save() {
  switch (mode) {
    case 'trial': {
      const { name, code, receipt, price } = trial.value
      const args =
        name === 'adjust_price'
          ? { code, price, operation }
          : name === 'receipt_status'
            ? { receipt }
            : name === 'lookup_expense'
              ? {}
              : name === 'lookup_stock' && grant && grant.version >= 3
                ? { sku: code }
                : { code }
      return emit('save', { op: mode, id: grant?.id, name, args })
    }
    case 'configure':
      return emit('save', { op: mode, ...conf.value })
    case 'apply':
      return emit('save', {
        op: mode,
        ...fields.value,
        replaces: grant?.id,
        expires: Date.parse(expiry.value),
        requested: selected.value,
      })
    case 'review':
      return emit('save', {
        op: mode,
        id: grant?.id,
        approve: true,
        listed: listed.value,
        approved: approved.value,
      })
    case 'limit':
      return emit('save', { op: mode, scope, app: app?.id, service, limit: limits.value })
    case 'publish':
      return emit('save', { op: mode, retire: Date.parse(retire.value) })
  }
}
</script>
<template>
  <Modal :title="names[mode]" :width="580" :exit="() => emit('close')">
    <div class="stack gateway-form">
      <template v-if="mode === 'trial' && grant">
        <p class="info">
          {{ app?.name }} ·
          {{
            gatewayPeople[grant.principal].name
          }}。使用虚构订单，占用一次业务调用额度。页面只显示返回的字段名称和编号。
        </p>
        <label class="field"
          ><span>获批工具</span>
          <select v-model="trial.name">
            <option v-for="tool in tools" :value="tool" :key="tool">{{ gatewayCaps[tool].name }}</option>
          </select>
        </label>
        <label v-if="trial.name === 'receipt_status'" class="field"
          ><span>调价回执</span>
          <select v-model="trial.receipt">
            <option value="">选择本应用的回执</option>
            <option v-for="r in view.receipts.filter((r) => r.grant === grant?.id)" :key="r.id" :value="r.id">
              {{ r.id }}
            </option>
          </select>
        </label>
        <label v-else-if="trial.name !== 'lookup_expense'" class="field"
          ><span>商品编号</span
          ><select v-model="trial.code">
            <option>A01</option>
            <option>A02</option>
          </select></label
        >
        <template v-if="trial.name === 'adjust_price'">
          <label class="field"
            ><span>目标单价（分）</span><input type="number" v-model.number="trial.price" min="1" max="10000"
          /></label>
          <p class="info warn">提交后生成一条待审批回执，须由另一位有权人员批准后才会更新模拟订单。</p>
        </template>
      </template>
      <template v-else-if="mode === 'configure'">
        <p class="info" v-if="view.trusted">
          仅允许服务端登记的企业接入。身份、授权范围和接收人由企业逐次核验。
        </p>
        <p class="info" v-else>
          仅供本机联测，使用虚构门店和人员。保存后固定企业归属，另一家企业需使用独立团队。
        </p>
        <div class="pair">
          <label v-if="!s.owner && !view.trusted" class="field"
            ><span>所属企业</span>
            <select v-model="conf.enterprise">
              <option v-for="(title, id) in enterprises" :key="id" :value="id">{{ title }}</option>
            </select>
          </label>
          <div v-else class="field">
            <span>所属企业</span
            ><strong>{{ view.trusted ? s.enterprise : enterprises[s.enterprise] }}</strong>
          </div>
          <label class="field"
            ><span>业务部门</span><input v-model.trim="conf.department" maxlength="32"
          /></label>
        </div>
        <label class="field"
          ><span>服务负责人</span
          ><select v-model="conf.owner">
            <option v-for="m in view.members" :value="m.id" :key="m.id">{{ m.name }}</option>
          </select></label
        >
        <div class="field">
          <span>接入复核人</span>
          <p class="hint">管理员可以审批其他成员的申请。管理员申请时，需要另一位指定的发布人复核。</p>
          <div class="row wrap">
            <label class="row" v-for="m in view.members.filter((m) => m.role === 'publisher')" :key="m.id">
              <input type="checkbox" v-model="conf.reviewers" :value="m.id" />{{ m.name }}
            </label>
            <p class="muted" v-if="!view.members.some((m) => m.role === 'publisher')">
              请在团队中邀请发布人，或由编辑者申请、管理员审批。
            </p>
          </div>
        </div>
        <div class="field" v-if="!view.trusted">
          <span>调价审批人</span>
          <p class="hint">仅这些成员可查看待审商品及价格变更。不能审批自己负责的应用。</p>
          <div class="row wrap">
            <label v-for="m in view.members.filter((m) => m.id !== state.me.id)" :key="m.id" class="row">
              <input type="checkbox" v-model="conf.approvers" :value="m.id" />{{ m.name }}
            </label>
          </div>
        </div>
        <hr />
        <label class="row"
          ><input type="checkbox" v-model="conf.enabled" />{{
            view.trusted ? '启用受信服务接入' : '启用本机 MCP 联测'
          }}</label
        >
        <p class="hint">关闭后立即阻止新请求和在途交付。重新开启后需重新获取凭证。</p>
      </template>
      <template v-else-if="mode === 'apply'">
        <p class="info" v-if="app">
          {{ app.name }} · {{ audiences[app.audience] }}。{{
            grant ? '新申请获批后替换原授权，未选择的能力将收回。' : '为此应用登记另一项服务或身份。'
          }}
        </p>
        <label class="field" v-else
          ><span>应用名称</span><input v-model.trim="fields.name" placeholder="例如，采购看板" maxlength="32"
        /></label>
        <template v-if="view.trusted">
          <p v-if="grant">{{ grant.binding?.label }} · {{ grant.binding?.client }}</p>
          <label class="field" v-else
            ><span>已登记的企业授权</span>
            <select v-model="fields.binding" @change="reset">
              <option value="">选择企业应用与执行身份</option>
              <option v-for="b in bindings" :value="b.id" :key="b.id">
                {{ b.client }} · {{ b.label }} · {{ gatewayServices[b.service] }}
              </option>
            </select>
          </label>
          <p v-if="binding" class="hint">
            {{ gatewayPurposes[binding.purpose] }} · {{ audiences[binding.audience] }} ·
            {{ binding.transport === 'gateway' ? '企业网关' : '身份服务直连' }} · 仅返回企业实时授权的字段
          </p>
        </template>
        <template v-else>
          <div class="pair" v-if="!app">
            <label class="field"
              ><span>开放范围</span
              ><select v-model="fields.audience" @change="switchScope">
                <option v-for="(title, key) in audiences" :key="key" :value="key">{{ title }}</option>
              </select></label
            >
            <label class="field"
              ><span>授权来源</span
              ><select v-model="fields.transport">
                <option v-for="(title, key) in gatewayKinds" :key="key" :value="key">{{ title }}</option>
              </select></label
            >
          </div>
          <p class="hint" v-if="fields.audience === 'partner'">
            合作企业 · {{ enterprises[fields.origin] }}。该企业只能查询自己的供货状态。
          </p>
          <div v-if="!grant" class="pair">
            <label class="field"
              ><span>服务</span
              ><select v-model="fields.service" @change="reset">
                <option v-for="(name, key) in gatewayServices" :value="key" :key="key">{{ name }}</option>
              </select></label
            >
            <label class="field"
              ><span>联测执行身份</span
              ><select v-model="fields.principal" @change="reset">
                <option v-for="[id, actor] in roles" :value="id" :key="id">{{ actor.name }}</option>
              </select></label
            >
          </div>
          <p v-else>
            {{ gatewayServices[grant.service] }} · {{ gatewayPeople[grant.principal].name }} ·
            {{ receivers[grant.receiver] }}
          </p>
          <label v-if="fields.principal === 'post' && !grant" class="field"
            ><span>结果接收人</span
            ><select v-model="fields.receiver" @change="reset">
              <option v-for="(name, key) in receivers" :value="key" :key="key">{{ name }}</option>
            </select></label
          >
          <p class="hint">
            {{ gatewayPurposes[gatewayPeople[fields.principal].purpose] }} ·
            {{
              fields.principal === 'shared'
                ? '共享账号仅可读取公开制度。'
                : '可选项已按身份、服务和接收人筛选。'
            }}
          </p>
        </template>
        <div class="field">
          <span>申请能力 · v{{ s.current }}</span>
          <label class="option" v-for="id in available" :key="id">
            <input type="checkbox" :value="id" v-model="selected" />
            <span
              >{{ gatewayCaps[id].name }}<small>{{ gatewayCaps[id].desc }}</small></span
            >
            <span class="pill">{{ gatewayCaps[id].kind }}</span>
          </label>
          <p v-if="!available.length" class="muted">当前选择没有可申请的能力，请核对身份和服务。</p>
        </div>
        <label class="field"><span>到期时间</span><input type="datetime-local" v-model="expiry" /></label>
      </template>
      <template v-else-if="mode === 'review' && grant">
        <p class="info">
          {{ app?.name }} · {{ grant.binding?.label || gatewayPeople[grant.principal].name }} ·
          {{ gatewayServices[grant.service] }} v{{ grant.version }}<br />有效期至
          {{ dateTime(grant.expires) }}。只列目录时，调用及读取均被拒绝。
        </p>
        <p v-if="grant.replaces" class="info warn">
          这是变更申请。批准后替换原授权，未批准的旧权限会被收回。
        </p>
        <label v-for="cap in grant.requested" :key="cap" class="option">
          <span
            >{{ gatewayCaps[cap].name }}<small>{{ gatewayCaps[cap].desc }}</small></span
          >
          <select v-model="decisions[cap]" :aria-label="gatewayCaps[cap].name + '的审批结果'">
            <option value="deny">不开放</option>
            <option value="list">只列目录</option>
            <option value="use">可使用</option>
          </select>
        </label>
      </template>
      <template v-else-if="mode === 'limit'">
        <p class="info">
          {{ app?.name || (service ? gatewayServices[service] : '企业全部团队') }} ·
          独立计算业务调用次数，不占模型费用预算。超过任一限额时暂停接入。
        </p>
        <label class="field"
          ><span>最近 60 秒最多调用次数</span
          ><input type="number" v-model.number="limits.minute" min="1" max="10000"
        /></label>
        <label class="field"
          ><span>同时执行的请求数</span
          ><input type="number" v-model.number="limits.concurrent" min="1" max="100"
        /></label>
        <label class="field"
          ><span>最近 24 小时额度</span
          ><input type="number" v-model.number="limits.daily" min="1" max="1000000"
        /></label>
      </template>
      <template v-else-if="mode === 'publish'">
        <h3>v{{ s.versions.length + 1 }} · {{ gatewayVersions[s.versions.length]?.note }}</h3>
        <p>通知将显示在受影响应用的版本页。迁移后，定义有变化的能力须重新审批。</p>
        <div class="row wrap">
          <span
            class="pill"
            v-for="a in s.apps.filter((a) =>
              s.grants.some((g) => g.app === a.id && g.state === 'active' && g.expires > view.checkedAt),
            )"
            :key="a.id"
            >{{ a.name }}</span
          >
        </div>
        <label class="field"
          ><span>旧版兼容截止时间</span><input type="datetime-local" v-model="retire"
        /></label>
        <p class="hint">已设置的下线时间保持不变。到期后，仅保留仍获授权的回执查询。</p>
      </template>
    </div>
    <template #footer>
      <Btn
        v-if="mode === 'review'"
        class="secondary"
        :why="busy && '请等待当前操作完成'"
        @click="emit('save', { op: 'review', id: grant?.id, approve: false })"
        >驳回</Btn
      >
      <button class="secondary" @click="emit('close')">取消</button>
      <Btn class="primary" :why="why" @click="save">{{ labels[mode] }}</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.gateway-form {
  overflow-wrap: anywhere;
}
.gateway-form hr {
  margin: 0;
}
.option {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 10px 0;
  border-bottom: 1px solid var(--line);
}
.option > span:first-of-type {
  flex: 1;
  min-width: 0;
}
.option small {
  display: block;
  font-size: 12px;
  margin-top: 3px;
}
.option select {
  width: 120px;
  flex: none;
}
@media (max-width: 540px) {
  .pair {
    grid-template-columns: minmax(0, 1fr);
  }
  .option select {
    width: 102px;
  }
}
</style>
