<script setup lang="ts">
import { NCheckbox, NCheckboxGroup, NTable } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { onMounted, ref, computed } from 'vue'
import { RefreshCw, ShieldCheck } from '@lucide/vue'
import { ui } from '../../../../../composables/useUi.ts'
import {
  ruleWarning,
  toolWarning,
  write,
  type GatewayRight,
  type Opening,
  type Policy,
  type Rule,
} from '../../approval.ts'
import { warehouseActions } from '@mira/contracts/tool-policy'
import { toolLabels } from '../../../business/public.ts'
import OpeningFields from '../OpeningFields/index.vue'
import type { Query } from '../../client.ts'
const props = defineProps<{
  actor: string
  rights: readonly GatewayRight[]
  load: (input: Query) => Promise<Policy>
}>()
const channels = { external: '外部应用', internal: '工作台', reconcile: '受限核对' }
const policy = ref<Policy>(),
  draft = ref<Rule[]>([]),
  opening = ref<Opening[]>([]),
  editingTools = ref(false),
  notice = ref(''),
  error = ref(''),
  busy = ref(false),
  editing = ref(false)
function granted(right: GatewayRight) {
  return props.rights.includes(right) && !!policy.value?.management?.includes(right)
}
const toolsAdmin = computed(() => granted('tools.manage'))
const toolsReview = computed(() => granted('tools.review'))
const policyAdmin = computed(() => granted('policy.manage'))
const policyReview = computed(() => granted('policy.review'))
const canTools = computed(() => toolsAdmin.value || toolsReview.value)
const canPolicy = computed(() => policyAdmin.value || policyReview.value)
const modes: Record<string, string> = {
  portal: '门户代办',
  machine: '应用自身',
  user: '本人调用',
  delegated: '岗位代办',
  position: '岗位执行',
  reconcile: '原单核对',
}
const tools: Record<string, string> = {
  'stock.read': '库存查询',
  'stock.submit': '出库申请',
  'stock.receipt': '回执查询',
  'stock.cancel': '撤销申请',
}
const types: Record<string, string> = {
  oauth: 'OAuth 授权码',
  existing: '企业保管',
  machine: '客户端凭据',
  exchange: '令牌交换',
  enterprise: '企业专用',
}
const measureLabels: Record<string, string> = {
  decision: '授权决策',
  internal_check: '检查发件许可',
  internal_consume: '消费发件许可',
  warehouse_http: '仓储请求',
  external_introspection: '外部权限核验',
  downstream_introspection: '下游权限核验',
  remote_introspection: '受管工具核验',
  resolution: '领取授权',
  evidence_hit: '证据命中',
  capabilities_http: '授权能力查询',
  target_capabilities_http: '目标能力查询',
  refresh_http: '续签',
  code_http: '换取授权',
  exchange_http: '交换授权',
  machine_http: '应用授权',
}
const dirty = computed(() => editing.value || editingTools.value)
const mode = ref('')
const action = ref('')
const filtering = computed(() => !dirty.value && !policy.value?.pending && !policy.value?.pendingTools)
const actions: Record<string, string> = warehouseActions
function matches(identity: string, operation: string) {
  return (
    !filtering.value ||
    ((!mode.value || mode.value === identity) && (!action.value || action.value === operation))
  )
}
const visibleTools = computed(() => opening.value.filter((item) => matches(item.mode, actions[item.tool])))
const visibleRules = computed(() => draft.value.filter((item) => matches(item.mode, item.action)))
const protect = computed(() => (dirty.value ? '请先提交或放弃当前修改，再执行其他操作' : ''))
const wait = computed(() => (busy.value ? '正在核验授权策略，完成后可继续' : ''))
const outdated = computed(
  () =>
    policy.value?.packages.flatMap((pkg) => {
      const digests = new Set(
        policy
          .value!.rules.filter((rule) => rule.adapter === pkg.name && rule.digest !== pkg.digest)
          .map((rule) => rule.digest),
      )
      return Array.from(digests, (old) => ({ name: pkg.name, old, current: pkg.digest }))
    }) ?? [],
)
const incompatible = computed(() => {
  const current = policy.value
  if (!current?.pending) return ''
  const rules = current.pending.rules
  if (
    !Array.isArray(rules) ||
    rules.length !== current.rules.length ||
    rules.some(ruleWarning) ||
    current.rules.some(
      (row) =>
        rules.filter((candidate) => row.mode === candidate.mode && row.action === candidate.action).length !==
        1,
    )
  )
    return '待审策略与当前范围不符。请退回或撤回后，按生效版本重新核对并提交。'
  return ''
})
const approvalBlocked = computed(
  () =>
    wait.value ||
    incompatible.value ||
    (policy.value?.pending?.rules.some(
      (rule) =>
        !policy.value!.packages.some(
          (pkg) => pkg.name === rule.adapter && pkg.installed && pkg.digest === rule.digest,
        ),
    )
      ? '待审版本与已安装的包不符，请退回后按当前版本重新提交'
      : ''),
)
function editTools() {
  if (!toolsAdmin.value || !policy.value || busy.value || dirty.value || policy.value.pendingTools) return
  editingTools.value = true
  ui.dirty = true
}
function editPolicy() {
  if (!policyAdmin.value || !policy.value || busy.value || dirty.value || policy.value.pending) return
  for (const row of draft.value)
    row.digest = policy.value.packages.find((pkg) => pkg.name === row.adapter)!.digest
  editing.value = true
  ui.dirty = true
}

const invalid = computed(
  () =>
    wait.value ||
    draft.value.map(ruleWarning).find(Boolean) ||
    (JSON.stringify(policy.value?.rules) === JSON.stringify(draft.value) ? '修改至少一项策略后才能提交' : ''),
)
const invalidTools = computed(
  () =>
    wait.value ||
    opening.value.map(toolWarning).find(Boolean) ||
    (JSON.stringify(policy.value?.tools) === JSON.stringify(opening.value) ? '请先调整工具开放范围' : ''),
)
function eligible(item: Opening) {
  return policy.value?.eligible.find((x) => x.mode === item.mode && x.tool === item.tool)
}
function liveTool(item: Opening) {
  return policy.value!.tools.find((x) => x.mode === item.mode && x.tool === item.tool)!
}
function description(item: Opening) {
  return item.enabled ? '已开放 · ' + item.clients.join('、') : '未开放'
}
function restore() {
  editing.value = false
  editingTools.value = false
  ui.dirty = false
  const value = policy.value!
  draft.value = JSON.parse(
    JSON.stringify(incompatible.value ? value.rules : (value.pending?.rules ?? value.rules)),
  )
  opening.value = JSON.parse(JSON.stringify(value.pendingTools?.tools ?? value.tools))
}
async function request(op = 'status') {
  if (busy.value) return
  const isTool = op.endsWith('Tools')
  const pending = isTool ? policy.value?.pendingTools : policy.value?.pending
  if (op !== 'status') {
    const review = op.startsWith('approve') || op.startsWith('reject')
    if (review) {
      if (!(isTool ? toolsReview.value : policyReview.value) || !pending || pending.author === props.actor)
        return
    } else if (!(isTool ? toolsAdmin.value : policyAdmin.value)) return
    if (op.startsWith('withdraw') && pending?.author !== props.actor) return
    if (op === 'approve' && approvalBlocked.value) return
    if (op === 'propose' && (!editing.value || invalid.value)) return
    if (op === 'proposeTools' && (!editingTools.value || invalidTools.value)) return
  }
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const value = policy.value
    const body: Query =
      op === 'propose'
        ? { op, version: value?.version, rules: draft.value }
        : op === 'proposeTools'
          ? { op, version: value?.toolVersion, tools: opening.value }
          : ['status', 'probe'].includes(op)
            ? { op }
            : { op, version: pending?.version, digest: pending?.digest }
    policy.value = await props.load(body)
    restore()
    const messages: Record<string, string> = {
      propose: '已提交，等待另一位管理员复核。',
      approve: '复核已通过，新版已生效。',
      reject: '已退回，当前版本继续生效。',
      withdraw: '已撤回申请。',
    }
    notice.value = messages[op.replace('Tools', '')] ?? ''
  } catch (e) {
    const code = (e as { status?: number }).status
    if (code === 403 || code === 401 || op === 'status') {
      policy.value = undefined
      draft.value = []
      opening.value = []
      editingTools.value = editing.value = ui.dirty = false
    }
    error.value =
      code === 403
        ? '当前账号无法执行此操作，请核对管理权限和复核人。'
        : code === 409
          ? '版本、复核内容或目标能力已变化。请刷新并重新检查连接。'
          : code === 400
            ? '策略未通过检查。请核对适配包、身份模式和复用范围。'
            : e instanceof Error && /[一-鿿]/.test(e.message)
              ? e.message
              : '无法连接授权网关，请核对服务后刷新。'
  } finally {
    busy.value = false
  }
}
function original(r: Rule) {
  return policy.value!.rules.find((item) => item.mode === r.mode && item.action === r.action)!
}
function summary(r: Rule) {
  const issue = ruleWarning(r)
  if (issue) return issue
  return [
    ...(!r.enabled ? ['已停用'] : []),
    types[r.adapter],
    r.reuseMode === 'A' ? '按工具隔离' : '同系统相容范围',
    (write(r) ? r.writeReuseSeconds : r.readReuseSeconds)
      ? (write(r) ? r.writeReuseSeconds : r.readReuseSeconds) + ' 秒'
      : '逐次获取',
    ...(r.coalesceReads ? ['并发合并'] : []),
    ...(r.evidenceReuseSeconds ? ['低风险证明 ' + r.evidenceReuseSeconds + ' 秒'] : []),
    ...(r.refreshSeconds ? ['允许续签至同意后 ' + r.refreshSeconds + ' 秒'] : []),
  ].join(' · ')
}
function toggleRefresh(r: Rule) {
  if (r.refreshSeconds !== undefined) delete r.refreshSeconds
  else {
    r.refreshSeconds = 180
    r.coalesceReads = false
  }
}
function change(r: Rule) {
  if (r.adapter !== 'oauth') {
    delete r.refreshSeconds
  }
  if (write(r)) {
    r.writeReuse = false
    r.writeReuseSeconds = 0
  }
  r.digest = policy.value!.packages.find((a) => a.name === r.adapter)!.digest
}
onMounted(() => request())
</script>
<template>
  <header class="page-head web-header p-heading">
    <div>
      <h1>授权与工具</h1>
      <p>按应用身份和业务动作管理仓储访问。</p>
    </div>
    <Btn :why="wait || protect" @click="request()"><RefreshCw />刷新</Btn>
  </header>
  <p class="info warn" v-if="error" role="alert">{{ error }}</p>
  <p v-if="notice" class="p-success" role="status">{{ notice }}</p>
  <template v-if="policy">
    <section v-if="canPolicy" class="web-card p-panel">
      <div class="row wrap">
        <h2 class="row"><ShieldCheck class="purple" />仓储系统</h2>
        <Btn v-if="policyAdmin" :why="wait || protect" @click="request('probe')">检查连接</Btn>
      </div>
      <p
        v-if="policy.checks"
        role="status"
        class="info"
        :class="{ warn: !policy.checks.login || !policy.checks.mcp || !policy.checks.warehouse }"
      >
        登录发现{{ policy.checks.login ? '正常' : '失败' }} · MCP 授权发现{{
          policy.checks.mcp ? '正常' : '失败'
        }}
        · 仓储登记{{ policy.checks.warehouse ? '匹配' : '未确认，请检查服务和客户端登记' }}。未领取业务凭据。
      </p>
      <dl>
        <dt>身份服务</dt>
        <dd>{{ policy.issuer }}</dd>
        <dt>受保护资源</dt>
        <dd>{{ policy.resource }}</dd>
        <template v-if="policy.remoteStock"
          ><dt>受管库存工具</dt>
          <dd>{{ policy.remoteStock }} · 仅工作台本人查库存，经 OAuth 单独授权。</dd></template
        >
        <dt>受托客户端</dt>
        <dd>{{ policy.client }}</dd>
        <template v-if="policy.holderBound">
          <dt>业务令牌绑定</dt>
          <dd>DPoP · 网关逐次证明持有密钥，复用令牌时也会生成新证明。</dd>
        </template>
        <dt>已安装的适配包</dt>
        <dd>
          {{
            policy.packages
              .filter((p) => p.installed)
              .map((p) => types[p.name])
              .join('、')
          }}
        </dd>
      </dl>
      <details class="usage">
        <summary>近 24 小时调用统计</summary>
        <p v-if="!policy.usage.length">暂无投递记录。</p>
        <template v-else>
          <NTable>
            <thead>
              <tr>
                <th>入口</th>
                <th>已登记投递</th>
                <th>收到响应</th>
                <th>响应未确认</th>
                <th>缓存命中</th>
                <th>合并取票</th>
                <th v-if="policy.rotateReads">续签后投递</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in policy.usage" :key="row.channel">
                <th scope="row">{{ channels[row.channel] }}</th>
                <td>{{ row.sent }}</td>
                <td>{{ row.received }}</td>
                <td>{{ row.unconfirmed }}</td>
                <td>{{ row.cacheHits }}</td>
                <td>{{ row.merged }}</td>
                <td v-if="policy.rotateReads">{{ row.rotations }}</td>
              </tr>
            </tbody>
          </NTable>
          <small>投递在发送前登记。收到响应只说明网关取得了结果，出库以仓储正式回执为准。</small>
        </template>
      </details>
      <details class="usage">
        <summary>近 24 小时授权链路</summary>
        <p v-if="!policy.measurements.length">暂无授权记录。</p>
        <dl v-else>
          <template v-for="row in policy.measurements" :key="row.kind"
            ><dt>{{ measureLabels[row.kind] ?? row.kind }}</dt>
            <dd>{{ row.count }} 次</dd></template
          >
        </dl>
      </details>
    </section>
    <section v-if="canPolicy && policy.upgradeRequired" class="info warn" role="alert">
      <strong>适配包已更新，仓储调用已暂停</strong>
      <p>请核对已安装的包和原策略。由一人提交新版，另一人复核发布后恢复调用。原申请保留。</p>
      <details>
        <summary>核对适配包摘要</summary>
        <dl>
          <template v-for="item in outdated" :key="item.old + item.name">
            <dt>{{ types[item.name] }} · 原版</dt>
            <dd>
              <code>{{ item.old }}</code>
            </dd>
            <dt>{{ types[item.name] }} · 已安装</dt>
            <dd>
              <code>{{ item.current }}</code>
            </dd>
          </template>
        </dl>
      </details>
    </section>
    <div v-if="filtering && (canTools || canPolicy)" class="p-form">
      <label class="p-field"
        >应用身份<BaseSelect v-model:value="mode" :options="{ '': '全部身份', ...modes }"
      /></label>
      <label class="p-field"
        >业务动作<BaseSelect v-model:value="action" :options="{ '': '全部动作', ...tools }"
      /></label>
    </div>
    <section v-if="canTools" class="p-panel">
      <header class="page-head summary p-between">
        <div>
          <h2>工具开放 · 第 {{ policy.toolVersion }} 版</h2>
          <p v-if="policy.pendingTools">
            {{ policy.pendingTools.author }} 提交了第 {{ policy.pendingTools.version }} 版，等待独立复核。
          </p>
          <p v-else>只向已登记的应用开放。修改凭据复用策略不会自动开放工具。</p>
        </div>
        <template v-if="policy.pendingTools">
          <Btn
            v-if="toolsAdmin && actor === policy.pendingTools.author"
            :why="wait || protect"
            @click="request('withdrawTools')"
            >撤回工具申请</Btn
          >
          <div v-else-if="toolsReview && actor !== policy.pendingTools.author" class="row wrap">
            <Btn :why="wait || protect" @click="request('rejectTools')">退回工具申请</Btn>
            <Btn type="primary" :why="wait || protect" @click="request('approveTools')">复核并开放</Btn>
          </div>
        </template>
        <div v-else-if="editingTools" class="row wrap">
          <Btn :why="wait" @click="restore">放弃修改</Btn>
          <Btn type="primary" :why="invalidTools" @click="request('proposeTools')">提交工具复核</Btn>
        </div>
        <Btn v-else-if="toolsAdmin" :why="wait || protect" @click="editTools">调整工具开放</Btn>
      </header>
      <p v-if="!visibleTools.length" class="p-muted">没有符合条件的工具。</p>
      <div
        v-for="(item, index) in opening"
        v-show="visibleTools.includes(item)"
        :key="item.tool + item.mode"
        class="rule"
      >
        <div>
          <strong>{{ toolLabels[item.tool] ?? item.tool }} · v{{ item.version }}</strong>
          <p>{{ modes[item.mode] }}</p>
        </div>
        <template v-if="editingTools">
          <NCheckbox v-model:checked="item.enabled">启用</NCheckbox>
          <NCheckboxGroup v-model:value="item.clients" class="p-row"
            ><NCheckbox v-for="app in eligible(item)?.clients ?? []" :key="app" :value="app">{{
              app
            }}</NCheckbox></NCheckboxGroup
          >
        </template>
        <template v-else>
          <span>{{ description(liveTool(item)) }}</span>
          <strong
            v-if="policy.pendingTools && description(liveTool(item)) !== description(item)"
            class="purple"
            >改为 {{ description(item) }}</strong
          >
        </template>
        <OpeningFields
          v-model="opening[index]"
          :live="liveTool(item)"
          :registered="eligible(item)?.fields"
          :editing="editingTools"
        />
      </div>
    </section>
    <section v-if="canPolicy" class="p-panel">
      <header class="page-head summary p-between">
        <div>
          <h2>授权策略 · 第 {{ policy.version }} 版</h2>
          <p v-if="policy.pending">
            {{ policy.pending.author }} 提交了第 {{ policy.pending.version }} 版。复核通过后生效。
          </p>
          <p v-else>每次调用都重新核验权限。读取凭据最多复用 300 秒。</p>
        </div>
        <template v-if="policy.pending">
          <Btn
            v-if="policyAdmin && actor === policy.pending.author"
            :why="wait || protect"
            @click="request('withdraw')"
            >撤回复核</Btn
          >
          <div v-else-if="policyReview && actor !== policy.pending.author" class="row wrap">
            <Btn :why="wait || protect" @click="request('reject')">退回</Btn
            ><Btn type="primary" :why="approvalBlocked || protect" @click="request('approve')"
              >复核并发布</Btn
            >
          </div>
        </template>
        <template v-else-if="editing">
          <Btn :why="wait" @click="restore">放弃修改</Btn>
          <Btn type="primary" :why="invalid" @click="request('propose')">提交复核</Btn>
        </template>
        <Btn v-else-if="policyAdmin" :why="wait || protect" @click="editPolicy">{{
          policy.upgradeRequired ? '核对新版策略' : '修改策略'
        }}</Btn>
      </header>
      <p v-if="incompatible" role="alert" class="info warn">{{ incompatible }}下方仅展示生效版本。</p>
      <p v-if="!visibleRules.length" class="p-muted">没有符合条件的授权策略。</p>
      <div class="rules">
        <div class="rule" v-for="r in visibleRules" :key="r.action + r.mode">
          <div>
            <strong>{{ tools[r.action] }}</strong>
            <p>{{ modes[r.mode] }}</p>
          </div>
          <template v-if="editing">
            <NCheckbox v-model:checked="r.enabled">启用</NCheckbox>
            <span v-if="r.mode === 'position' || r.mode === 'delegated'">企业专用 · 逐次获取</span>
            <span v-else-if="r.adapter === 'machine'">{{ types[r.adapter] }}</span>
            <span v-else-if="policy.remoteStock && r.mode === 'user' && r.action === 'stock.read'"
              >OAuth 授权码 · 受管库存工具</span
            >
            <span v-else-if="policy.holderBound">OAuth 授权码 · DPoP</span>
            <BaseSelect
              v-else
              aria-label="凭据适配包"
              v-model:value="r.adapter"
              @update:value="change(r)"
              :options="
                policy.packages
                  .filter((a) => a.installed && a.name !== 'machine')
                  .map((a) => ({ value: a.name, label: types[a.name] }))
              "
            />
            <NCheckbox
              v-if="
                write(r) &&
                r.adapter === 'existing' &&
                policy.allowWriteReuse &&
                (policy.checks?.writeReuse || r.writeReuse)
              "
              v-model:checked="r.writeReuse"
              @update:checked="r.writeReuseSeconds = r.writeReuse ? 10 : 0"
              >逐笔验签后复用</NCheckbox
            >
            <label class="row"
              >复用范围
              <BaseSelect
                v-model:value="r.reuseMode"
                :options="[
                  { value: 'A', label: '按工具隔离' },
                  { value: 'C', label: '同系统相容范围' },
                ]"
              />
            </label>
            <label v-if="r.action === 'stock.read' && !['position', 'delegated'].includes(r.mode)" class="row"
              >低风险证明
              <BaseNumber class="seconds" :min="0" :max="300" v-model="r.evidenceReuseSeconds" />秒
            </label>
            <template
              v-if="
                policy.rotateReads &&
                r.action === 'stock.read' &&
                r.mode === 'portal' &&
                r.adapter === 'oauth'
              "
            >
              <NCheckbox :checked="r.refreshSeconds !== undefined" @update:checked="toggleRefresh(r)"
                >本人同意后按需续签</NCheckbox
              >
              <label v-if="r.refreshSeconds !== undefined" class="row"
                >期限 <BaseNumber class="seconds" :min="10" :max="300" v-model="r.refreshSeconds" />秒
              </label>
            </template>
            <span v-if="write(r) && !r.writeReuse">逐笔独占</span>
            <label v-else-if="write(r)" class="row"
              >写入复用 <BaseNumber class="seconds" :min="1" :max="300" v-model="r.writeReuseSeconds" />秒
            </label>
            <label v-else-if="r.mode !== 'position' && r.mode !== 'delegated'" class="row"
              >复用<BaseNumber class="seconds" :min="0" :max="300" v-model="r.readReuseSeconds" />秒</label
            >
            <NCheckbox
              v-if="
                r.refreshSeconds === undefined && !write(r) && r.mode !== 'position' && r.mode !== 'delegated'
              "
              v-model:checked="r.coalesceReads"
              >并发合并</NCheckbox
            >
          </template>
          <template v-else>
            <span>{{ summary(original(r)) }}</span>
            <strong v-if="policy.pending && summary(original(r)) !== summary(r)" class="purple"
              >改为 {{ summary(r) }}</strong
            >
            <strong v-else-if="policy.pending && original(r).digest !== r.digest" class="purple"
              >更新适配包</strong
            >
            <small v-else>{{
              write(r) ? (r.writeReuse ? '逐笔核对交易证明' : '逐笔独占') : '按授权范围读取'
            }}</small>
          </template>
        </div>
      </div>
    </section>
  </template>
</template>
<style scoped>
summary {
  cursor: pointer;
}
.rule details {
  margin-left: auto;
  min-width: 0;
}
.rule details small {
  display: block;
  margin-top: 6px;
}
.summary p {
  color: var(--soft);
  font-size: 13px;
  margin-top: 4px;
}
dl {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  gap: 9px;
  margin: 20px 0 0;
}
.usage {
  margin-top: 16px;
  overflow-x: auto;
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
.usage summary {
  cursor: pointer;
  font-weight: 500;
}
.usage .n-table {
  margin: 12px 0;
  width: 100%;
  font-variant-numeric: tabular-nums;
}
.usage th,
.usage td {
  white-space: nowrap;
  text-align: right;
  font-size: 13px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
}
.usage th:first-child {
  text-align: left;
  padding-left: 0;
}
dt,
small,
.rule p {
  color: var(--soft);
  font-size: 13px;
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.summary {
  margin: 0 0 15px;
  flex-wrap: wrap;
}
.rule {
  padding: 14px 4px;
  border-top: 1px solid var(--line);
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
}
.rule > div {
  min-width: 155px;
}
.rule small {
  margin-left: auto;
}
.rule :deep(.n-select) {
  width: 175px;
}
.rule .seconds {
  width: 78px;
}
@media (max-width: 640px) {
  .rule {
    gap: 10px;
  }
  .rule > div {
    width: 100%;
  }
  .rule small {
    margin: 0;
  }
  dl {
    grid-template-columns: 1fr;
  }
}
</style>
