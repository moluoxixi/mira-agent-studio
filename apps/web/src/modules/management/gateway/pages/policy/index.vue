<script setup lang="ts">
import { onMounted, ref, computed } from 'vue'
import { RefreshCw, ShieldCheck } from '@lucide/vue'
import { requestGatewayAdmin } from '../../api'
import { state } from '../../../../../composables/useSession'
import { toast } from '../../../../../composables/useUi'
type Rule = {
  mode: string
  action: string
  adapter: string
  cache: number
  merge: boolean
  digest: string
  enabled: boolean
  writeReuse: boolean
  readGroup?: string
  refreshSeconds?: number
}
type Usage = {
  channel: 'external' | 'internal' | 'reconcile'
  sent: number
  received: number
  unconfirmed: number
  cacheHits: number
  merged: number
  rotations: number
}
const channels = { external: '外部应用', internal: '工作台', reconcile: '受限核对' }
type Policy = {
  usage: Usage[]
  checks?: { login: boolean; mcp: boolean; warehouse: boolean; writeReuse: boolean }
  allowWriteReuse: boolean
  upgradeRequired: boolean
  remoteStock?: string
  holderBound?: boolean
  rotateReads: boolean
  rules: Rule[]
  version: number
  issuer: string
  resource: string
  client: string
  pending: null | { digest: string; version: number; rules: Rule[]; author: string }
  packages: { name: string; digest: string; installed: boolean }[]
}
const policy = ref<Policy>(),
  draft = ref<Rule[]>([]),
  error = ref(''),
  busy = ref(false),
  editing = ref(false)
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
const write = (r: Rule) => ['stock.submit', 'stock.cancel'].includes(r.action)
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
const approvalBlocked = computed(
  () =>
    wait.value ||
    (policy.value?.pending?.rules.some(
      (rule) =>
        !policy.value!.packages.some(
          (pkg) => pkg.name === rule.adapter && pkg.installed && pkg.digest === rule.digest,
        ),
    )
      ? '待审版本与已安装的包不符，请退回后按当前版本重新提交'
      : ''),
)
function editPolicy() {
  if (!policy.value || busy.value || policy.value.pending) return
  for (const row of draft.value)
    row.digest = policy.value.packages.find((pkg) => pkg.name === row.adapter)!.digest
  editing.value = true
}
const invalid = computed(
  () =>
    wait.value ||
    (draft.value.some(
      (r) =>
        r.refreshSeconds !== undefined &&
        (!Number.isInteger(r.refreshSeconds) || r.refreshSeconds < 10 || r.refreshSeconds > 300),
    )
      ? '续签期限须为 10 到 300 之间的整数秒'
      : '') ||
    (draft.value.some((r) => !Number.isInteger(r.cache) || r.cache < (r.writeReuse ? 1 : 0) || r.cache > 300)
      ? '复用时间须为 0 到 300 之间的整数秒，写入复用至少 1 秒'
      : JSON.stringify(policy.value?.rules) === JSON.stringify(draft.value)
        ? '修改至少一项策略后才能提交'
        : ''),
)
async function request(op = 'status') {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const current = policy.value
    const body =
      op === 'propose'
        ? { op, version: current?.version, rules: draft.value }
        : ['approve', 'reject', 'withdraw'].includes(op)
          ? { op, version: current?.pending?.version, digest: current?.pending?.digest }
          : { op }
    policy.value = await requestGatewayAdmin<Policy>(body)
    editing.value = false
    draft.value = JSON.parse(JSON.stringify(policy.value.pending?.rules ?? policy.value.rules))
    const notice: Record<string, string> = {
      propose: '已提交，请另一位接入管理员复核',
      approve: '新版本已发布',
      reject: '已退回，当前策略不变',
      withdraw: '已撤回，当前策略不变',
    }
    if (notice[op]) toast(notice[op])
  } catch (e) {
    const code = (e as { status?: number }).status
    error.value =
      code === 403
        ? '当前账号无法执行此操作，请核对管理权限和复核人。'
        : code === 409
          ? '策略或目标能力已变化。请刷新并重新试连，再核对待审内容。'
          : code === 400
            ? '策略未通过检查。请核对适配包、身份模式和复用范围。'
            : '无法连接授权网关。请检查服务后刷新。'
  } finally {
    busy.value = false
  }
}
function original(r: Rule) {
  return policy.value!.rules.find((item) => item.mode === r.mode && item.action === r.action)!
}
function summary(r: Rule) {
  return [
    ...(!r.enabled ? ['已停用'] : []),
    types[r.adapter],
    ...(r.readGroup ? ['库存查询与可用量查询 v1 共享'] : []),
    r.cache ? r.cache + ' 秒' : '逐次获取',
    ...(r.merge ? ['并发合并'] : []),
    ...(r.refreshSeconds ? ['允许续签至同意后 ' + r.refreshSeconds + ' 秒'] : []),
  ].join(' · ')
}
function toggleRefresh(r: Rule) {
  if (r.refreshSeconds !== undefined) delete r.refreshSeconds
  else {
    r.refreshSeconds = 180
    r.merge = false
  }
}
function change(r: Rule) {
  if (r.adapter !== 'oauth') {
    delete r.readGroup
    delete r.refreshSeconds
  }
  if (write(r)) {
    r.writeReuse = false
    r.cache = 0
  }
  r.digest = policy.value!.packages.find((a) => a.name === r.adapter)!.digest
}
onMounted(() => request())
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>MCP 授权</h1>
      <p>按应用身份和业务动作管理仓储访问。</p>
    </div>
    <Btn class="secondary" :why="wait" @click="request()"><RefreshCw />刷新</Btn>
  </header>
  <p class="info warn" v-if="error" role="alert">{{ error }}</p>
  <template v-if="policy">
    <section class="web-card">
      <div class="row wrap">
        <h2 class="row"><ShieldCheck class="purple" />仓储系统</h2>
        <Btn
          class="secondary push"
          :why="wait || (editing ? '请先提交或放弃修改，再试连当前配置' : '')"
          @click="request('probe')"
          >检查连接</Btn
        >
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
          <table>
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
          </table>
          <small>投递在发送前登记。收到响应只说明网关取得了结果，出库以仓储正式回执为准。</small>
        </template>
      </details>
    </section>
    <section v-if="policy.upgradeRequired" class="info warn" role="alert">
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
    <header class="page-head summary">
      <div>
        <h2>授权策略 · 第 {{ policy.version }} 版</h2>
        <p v-if="policy.pending">
          {{ policy.pending.author }} 提交了第 {{ policy.pending.version }} 版。复核通过后生效。
        </p>
        <p v-else>每次调用都重新核验权限。读取凭据最多复用 300 秒。</p>
      </div>
      <template v-if="policy.pending">
        <Btn
          v-if="state.me.id === policy.pending.author"
          class="secondary"
          :why="wait"
          @click="request('withdraw')"
          >撤回复核</Btn
        >
        <div v-else class="row wrap">
          <Btn class="secondary" :why="wait" @click="request('reject')">退回</Btn
          ><Btn class="primary" :why="approvalBlocked" @click="request('approve')">复核并发布</Btn>
        </div>
      </template>
      <template v-else-if="editing">
        <button class="text-btn" @click="request()">放弃修改</button>
        <Btn class="primary" :why="invalid" @click="request('propose')">提交复核</Btn>
      </template>
      <Btn v-else class="secondary" :why="wait" @click="editPolicy">{{
        policy.upgradeRequired ? '核对新版策略' : '修改策略'
      }}</Btn>
    </header>
    <div class="rules">
      <div class="rule" v-for="r in draft" :key="r.action + r.mode">
        <div>
          <strong>{{ tools[r.action] }}</strong>
          <p>{{ modes[r.mode] }}</p>
        </div>
        <template v-if="editing">
          <label class="row"><input type="checkbox" v-model="r.enabled" />启用</label>
          <span v-if="r.mode === 'position' || r.mode === 'delegated'">企业专用 · 逐次获取</span>
          <span v-else-if="r.adapter === 'machine'">{{ types[r.adapter] }}</span>
          <span v-else-if="policy.remoteStock && r.mode === 'user' && r.action === 'stock.read'"
            >OAuth 授权码 · 受管库存工具</span
          >
          <span v-else-if="policy.holderBound">OAuth 授权码 · DPoP</span>
          <select v-else aria-label="凭据适配包" v-model="r.adapter" @change="change(r)">
            <option
              v-for="a in policy.packages.filter((a) => a.installed && a.name !== 'machine')"
              :key="a.name"
              :value="a.name"
            >
              {{ types[a.name] }}
            </option>
          </select>
          <label
            v-if="write(r) && r.adapter === 'existing' && (policy.checks?.writeReuse || r.writeReuse)"
            class="row"
          >
            <input
              type="checkbox"
              v-model="r.writeReuse"
              @change="r.cache = r.writeReuse ? 10 : 0"
            />逐笔验签后复用
          </label>
          <label class="row" v-if="r.action === 'stock.read' && r.mode === 'portal' && r.adapter === 'oauth'">
            <input
              type="checkbox"
              :checked="!!r.readGroup"
              @change="r.readGroup = r.readGroup ? undefined : 'stock_lookup@1+stock_availability@1'"
            />
            开放可用量查询，与库存查询共享读授权
          </label>
          <template
            v-if="
              policy.rotateReads && r.action === 'stock.read' && r.mode === 'portal' && r.adapter === 'oauth'
            "
          >
            <label class="row">
              <input type="checkbox" :checked="r.refreshSeconds !== undefined" @change="toggleRefresh(r)" />
              本人同意后按需续签
            </label>
            <label v-if="r.refreshSeconds !== undefined" class="row"
              >期限
              <input class="seconds" type="number" min="10" max="300" v-model.number="r.refreshSeconds" />秒
            </label>
          </template>
          <span v-if="write(r) && !r.writeReuse">逐笔独占</span>
          <label v-else-if="r.mode !== 'position' && r.mode !== 'delegated'" class="row"
            >复用<input class="seconds" type="number" min="0" max="300" v-model.number="r.cache" />秒</label
          >
          <label
            v-if="
              r.refreshSeconds === undefined && !write(r) && r.mode !== 'position' && r.mode !== 'delegated'
            "
            class="row"
            ><input type="checkbox" v-model="r.merge" />并发合并</label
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
  </template>
</template>
<style scoped>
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
.usage table {
  border-collapse: collapse;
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
  margin: 30px 0 15px;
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
.rule select {
  width: auto;
}
.seconds {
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
