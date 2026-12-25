<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  ArrowRight,
  Boxes,
  ClipboardCheck,
  FileSearch,
  RefreshCw,
  SquareArrowOutUpRight,
  X,
  PackageOpen,
  Copy,
} from '@lucide/vue'
import { requestBusiness } from '../../api'
import { page, current, go } from '../../../../../router/navigation'
import { state } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { intoClipboard } from '../../../../../composables/useUi'
import Empty from '../../../../../components/Empty/index.vue'

const names = {
  'stock.read': '查询库存',
  'stock.submit': '申请出库',
  'stock.receipt': '查询回执',
  'stock.cancel': '撤销申请',
}
type Action = keyof typeof names
type Task = {
  id: string
  jobId?: string
  agentId?: string
  handoverPending?: boolean
  answer?: 'available' | 'closed' | 'awaiting_receipt'
  otherSession?: boolean
  revision: number
  state: string
  action: Action
  url?: string
  created: number
  args: { sku?: string; quantity?: number; original?: string; operationId?: string }
  operationId?: string
  result?: {
    warehouse?: string
    name?: string
    sku?: string
    available?: number
    bin?: string
    unit?: string
    status?: string
    application?: string
    receipt?: string
    before?: number
    after?: number
  }
}
const states: Record<string, string> = {
  draft: '待本人确认',
  waiting: '等待业务授权',
  ready: '已授权，待继续',
  sending: '正在核对',
  unknown: '结果待核对',
  failed: '未完成',
  finished: '已完成',
  cancelled: '已取消',
  expired: '授权已过期',
}
const outcomes: Record<string, string> = {
  pending: '等待企业审批',
  approved: '审批通过，待出库',
  done: '已出库',
  rejected: '企业已驳回',
  denied: '库存不足',
  cancelled: '申请已撤销',
  unknown: '待核对',
  unsent: '尚未提交',
}
const tasks = ref<Task[]>([]),
  busy = ref(false),
  loaded = ref(false),
  error = ref(''),
  focus = ref(''),
  filter = ref('')
const can = (a: Action) => state.value.authorization?.actions.includes(a)
const actions = (Object.keys(names) as Action[]).filter(can)
const action = ref<Action>(actions[0]),
  sku = ref(''),
  quantity = ref(1),
  reference = ref('')
const jobFilter = computed(() => (page.value === 'tasks' ? current.value.split('/')[1] : ''))
const home = computed(() => page.value === 'home')
const receipts = computed(() => page.value === 'business')
const wait = computed(() => (busy.value ? '正在核对最新状态，请等待当前操作完成' : ''))
type Availability = {
  state: 'ready' | 'target_unverified' | 'package_review_required' | 'offline'
  actions: Action[]
}
const availability = ref<Availability>()
let probe = 0
async function checkAvailability() {
  if (!actions.length || disposed) return
  const round = ++probe
  availability.value = undefined
  try {
    const status = await requestBusiness<Availability>({ op: 'availability' })
    if (!disposed && round === probe) availability.value = status
  } catch {
    if (!disposed && round === probe) availability.value = { state: 'offline', actions: [] }
  }
}
const connectionNotice = computed(() => {
  if (!actions.length) return ''
  switch (availability.value?.state) {
    case 'ready':
      return availability.value.actions.length
        ? ''
        : '当前仓储操作尚未启用，请联系接入管理员核对授权策略后刷新。'
    case 'target_unverified':
      return '仓储连接尚未确认。请接入管理员检查仓储的网关和工作台登记，连接恢复后刷新。'
    case 'package_review_required':
      return '凭据适配包已更新。请接入管理员复核并发布新版授权策略后刷新。'
    case 'offline':
      return '暂时无法核验网关。请在服务恢复后刷新。'
    default:
      return '正在核对仓储服务，完成后可继续。'
  }
})
function unavailable(kind: Action) {
  return (
    wait.value ||
    connectionNotice.value ||
    (availability.value?.actions.includes(kind)
      ? ''
      : '此操作当前未启用，请联系接入管理员核对授权策略后刷新。')
  )
}
const why = computed(
  () =>
    unavailable(action.value) ||
    (!actions.length
      ? '请联系管理员开通仓储操作'
      : action.value === 'stock.receipt' || action.value === 'stock.cancel'
        ? !/^[A-Za-z0-9_-]{1,96}$/.test(reference.value)
          ? '请填写原申请的完整操作编号'
          : ''
        : !/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(sku.value)
          ? '请输入 2 到 32 位商品编码，例如 MILK-01'
          : action.value === 'stock.submit' &&
              (!Number.isInteger(quantity.value) || quantity.value < 1 || quantity.value > 20)
            ? '请填写 1 到 20 之间的整数'
            : ''),
)
const pending = (t: Task) =>
  !t.otherSession && ['draft', 'waiting', 'ready', 'unknown', 'sending', 'expired'].includes(t.state)
const list = computed(() => {
  const orders = new Set(
    tasks.value.filter((t) => t.action === 'stock.submit' && t.operationId).map((t) => t.operationId),
  )
  let rows = tasks.value.filter(
    (t) =>
      !receipts.value ||
      ((t.operationId || t.args.operationId || t.args.original) &&
        !(t.action === 'stock.receipt' && t.state === 'finished' && orders.has(t.operationId))),
  )
  if (jobFilter.value) rows = rows.filter((t) => t.jobId === jobFilter.value)
  const q = filter.value.trim().toLowerCase()
  if (q)
    rows = rows.filter((t) =>
      [t.operationId, t.args.sku, t.result?.application, t.result?.receipt, t.result?.name].some((s) =>
        s?.toLowerCase().includes(q),
      ),
    )
  if (home.value) rows = rows.slice(0, 6)
  return rows
})
const active = computed(() => tasks.value.filter(pending).length)
function status(t: Task) {
  if (t.handoverPending) return '已授权，等待环境释放'
  if (t.result?.status) return outcomes[t.result.status] ?? states[t.state]
  return states[t.state]
}
const waiting = (t: Task) => !t.otherSession && (t.state === 'waiting' || t.state === 'ready')
let disposed = false,
  preparing: { body: string; id: string } | undefined
function prepare(action: Action, args: Record<string, unknown>) {
  const body = JSON.stringify({ action, args })
  if (preparing?.body !== body) preparing = { body, id: crypto.randomUUID() }
  const id = preparing.id
  void update(async () => {
    const task = await requestBusiness<Task>({ op: 'prepare', id, action, args })
    preparing = undefined
    return task
  })
}
async function update(work?: () => Promise<Task>, background = false) {
  if (busy.value || disposed) return
  if (!background) busy.value = true
  error.value = ''
  try {
    if (work) {
      const changed = await work()
      focus.value = changed.id
    }
    const { items } = await requestBusiness<{ items: Task[] }>({ op: 'list' })
    if (!disposed) {
      tasks.value = items
      loaded.value = true
    }
  } catch (e) {
    const { status, code } = e as { status?: number; code?: string }
    tasks.value = []
    error.value =
      status === 503 && code === 'TARGET_AUTHORIZATION_UNAVAILABLE'
        ? '目标业务授权暂不可用。请联系接入管理员检查登记和服务状态。已提交的申请请先查单。'
        : status === 409
          ? '任务状态已变化。请刷新后核对原任务。'
          : status === 401 || status === 403
            ? '无法核实当前权限，请重新登录或联系管理员。'
            : '未能确认处理结果。请刷新原任务并核对回执，避免重复申请。'
  } finally {
    if (!background) busy.value = false
  }
}
function create() {
  if (why.value) return
  const args =
    action.value === 'stock.receipt'
      ? { operationId: reference.value }
      : action.value === 'stock.cancel'
        ? { original: reference.value }
        : { sku: sku.value, ...(action.value === 'stock.submit' ? { quantity: quantity.value } : {}) }
  prepare(action.value, args)
}
function command(t: Task, op: string) {
  void update(() =>
    requestBusiness<Task>({ op, id: t.id, ...(op === 'status' ? {} : { revision: t.revision }) }),
  )
}
function follow(t: Task, kind: 'stock.receipt' | 'stock.cancel') {
  prepare(kind, kind === 'stock.receipt' ? { operationId: t.operationId } : { original: t.operationId })
}
async function sync() {
  if (busy.value || document.hidden) return
  const waitingTasks = tasks.value.filter(waiting)
  if (!waitingTasks.length) return
  await update(async () => {
    const [first, ...rest] = waitingTasks
    const ask = (t: Task) => requestBusiness<Task>({ op: 'status', id: t.id })
    for (const t of rest.slice(0, 9)) await ask(t)
    return ask(first)
  })
}
function refresh() {
  void checkAvailability()
  void update().then(sync)
}
onMounted(() => {
  refresh()
  window.addEventListener('focus', sync)
})
onUnmounted(() => {
  disposed = true
  window.removeEventListener('focus', sync)
})
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>{{ home ? '工作首页' : receipts ? '业务回执' : '任务中心' }}</h1>
      <p>
        {{
          home
            ? state.me.name + '，你好。'
            : receipts
              ? '以仓库正式回执为准。'
              : '仅展示你在当前业务空间发起的任务。'
        }}
        {{ active ? active + ' 项操作待处理。' : '' }}
      </p>
    </div>
    <Btn class="secondary" :why="wait" @click="refresh"><RefreshCw />刷新</Btn>
  </header>
  <p v-if="connectionNotice" role="status" class="info" :class="{ warn: !!availability }">
    {{ connectionNotice }}
  </p>
  <section v-if="home && actions.length" class="stock-form">
    <div class="row">
      <Boxes class="purple" />
      <h2>仓储业务</h2>
    </div>
    <form @submit.prevent="create">
      <label class="field"
        ><span>操作</span
        ><select v-model="action">
          <option v-for="a in actions" :key="a" :value="a">{{ names[a] }}</option>
        </select></label
      >
      <label v-if="action === 'stock.receipt' || action === 'stock.cancel'" class="field grow"
        ><span>原申请的操作编号</span
        ><input autocomplete="off" v-model.trim="reference" placeholder="从业务回执复制" maxlength="96"
      /></label>
      <label v-else class="field grow"
        ><span>商品编码</span
        ><input
          autocomplete="off"
          v-model.trim="sku"
          @input="sku = ($event.target as HTMLInputElement).value.trim().toUpperCase()"
          maxlength="32"
          placeholder="例如 MILK-01"
      /></label>
      <label v-if="action === 'stock.submit'" class="field qty"
        ><span>数量</span><input type="number" min="1" max="20" v-model.number="quantity"
      /></label>
      <Btn type="submit" class="primary" :why="why">核对操作<ArrowRight /></Btn>
    </form>
    <p>
      {{
        action === 'stock.submit'
          ? '确认后提交给企业审批。仓库执行出库后才会扣减库存。'
          : action === 'stock.cancel'
            ? '仅可撤销尚未审批的申请。'
            : '按你在仓储系统中的权限查询。'
      }}
    </p>
  </section>
  <div class="ledger-head">
    <h2>{{ home ? '最近任务' : receipts ? '申请与回执' : '我的任务' }}</h2>
    <button v-if="home" class="text-btn" @click="go('tasks')">查看全部<ArrowRight /></button>
    <input
      v-else
      type="search"
      v-model="filter"
      aria-label="筛选任务"
      placeholder="商品编码、操作编号或回执号"
    />
  </div>
  <div class="row wrap" v-if="jobFilter">
    <span>当前只显示这轮对话发起的操作</span
    ><button class="text-btn" @click="go('tasks')">查看全部任务</button>
  </div>
  <p class="info warn" v-if="error" role="alert">{{ error }}</p>
  <p v-if="!loaded && !error" role="status">正在读取任务…</p>
  <Empty
    v-else-if="!error && !list.length"
    :title="filter ? '未找到匹配的记录' : receipts ? '暂无业务回执' : '暂无任务'"
    :detail="
      filter
        ? '换一个编号或清空筛选条件。'
        : actions.length
          ? '在工作首页发起操作，进度会显示在这里。'
          : '请联系管理员核对业务权限。'
    "
  >
    <button class="secondary" v-if="!home && !filter" @click="go('home')">前往工作首页</button>
  </Empty>
  <div class="ledger" aria-live="polite">
    <article v-for="t in list" :key="t.id" :class="{ recent: t.id === focus, review: pending(t) }">
      <div class="marker">
        <component
          :is="
            t.action === 'stock.read'
              ? Boxes
              : t.action === 'stock.submit'
                ? PackageOpen
                : t.action === 'stock.receipt'
                  ? FileSearch
                  : ClipboardCheck
          "
        />
      </div>
      <div class="record">
        <div class="line">
          <strong
            >{{ names[t.action]
            }}<template v-if="t.args.sku || t.result?.sku"> · {{ t.args.sku || t.result?.sku }}</template
            ><template v-if="t.args.quantity"> × {{ t.args.quantity }}</template></strong
          >
          <span class="state" :class="{ success: t.result?.status === 'done', pending: pending(t) }">{{
            status(t)
          }}</span>
        </div>
        <p class="stamp">
          {{ dateTime(t.created) }}<template v-if="t.agentId"> · 由 Agent {{ t.agentId }} 发起</template>
        </p>
        <p v-if="t.result?.available != null" class="balance">
          {{ t.result.warehouse }} · {{ t.result.name }} · {{ t.result.bin
          }}<strong>可用 {{ t.result.available }} {{ t.result.unit }}</strong>
        </p>
        <p v-if="t.operationId || t.args.operationId || t.args.original" class="ref">
          操作编号 {{ t.operationId || t.args.operationId || t.args.original }}
          <Btn class="ico" v-if="t.operationId" tip="复制操作编号" @click="intoClipboard(t.operationId)"
            ><Copy
          /></Btn>
        </p>
        <p v-if="t.result?.application" class="ref">企业申请号 {{ t.result.application }}</p>
        <p v-if="t.result?.receipt" class="ref">
          回执号 {{ t.result.receipt }} · 库存 {{ t.result.before }} → {{ t.result.after }}
        </p>
        <p v-if="t.otherSession">请在发起操作的登录会话中继续。授权过期后可在这里重新确认。</p>
        <p v-else-if="t.state === 'expired'">未发送业务请求。请核对原操作，重新确认后再办理。</p>
        <p v-else-if="t.handoverPending">
          等待参与的 Agent 保存进度并释放运行环境。交接完成后请刷新，再继续原任务。
        </p>
        <p v-else-if="t.state === 'waiting'">
          在授权页核对应用和操作范围。完成后回来检查授权，再继续原任务。
        </p>
        <p v-if="t.answer === 'available'">已保存出库回执。办结只更新原对话的任务进度，不会再次出库。</p>
        <p v-else-if="t.answer === 'closed'">原对话已按回执办结。</p>
        <p v-else-if="t.answer === 'awaiting_receipt'">尚未取得可办结的出库回执，请核对原单状态。</p>
        <p v-if="t.state === 'unknown'">提交结果尚未确认。请按原号核对，避免重复申请。</p>
        <p v-if="t.state === 'draft' && t.action === 'stock.submit'">
          将提交出库申请，企业审批通过后仍须仓库执行。
        </p>
        <div
          class="row wrap commands"
          v-if="pending(t) || (t.action === 'stock.submit' && t.operationId && t.state === 'finished')"
        >
          <Btn
            v-if="t.state === 'expired'"
            class="primary"
            :why="unavailable(t.action)"
            @click="command(t, 'renew')"
            >重新确认{{ names[t.action] }}</Btn
          >
          <Btn
            v-if="t.state === 'draft'"
            class="primary"
            :why="unavailable(t.action)"
            @click="command(t, 'confirm')"
            >确认{{ names[t.action] }}</Btn
          >
          <a
            v-if="t.state === 'waiting' && t.url && !t.handoverPending"
            :href="t.url"
            target="_blank"
            rel="noreferrer noopener"
            class="authorize"
            >前往授权<SquareArrowOutUpRight :size="15"
          /></a>
          <Btn v-if="t.state === 'waiting'" :why="wait" class="secondary" @click="command(t, 'status')">{{
            t.handoverPending ? '检查交接进度' : '检查授权'
          }}</Btn>
          <Btn
            v-if="t.state === 'ready'"
            :why="unavailable(t.action)"
            class="primary"
            @click="command(t, 'continue')"
            >继续{{ names[t.action] }}</Btn
          >
          <Btn
            v-if="waiting(t) || t.state === 'draft'"
            class="text-btn"
            :why="wait"
            @click="command(t, 'cancel')"
            ><X />取消本次操作</Btn
          >
          <Btn v-if="t.state === 'unknown'" class="secondary" :why="wait" @click="command(t, 'recover')"
            >核对原单</Btn
          >
          <Btn v-if="t.answer === 'available'" class="primary" :why="wait" @click="command(t, 'complete')"
            >按回执办结</Btn
          >
          <template v-if="t.action === 'stock.submit' && t.operationId && t.state === 'finished'">
            <Btn
              class="secondary"
              v-if="can('stock.receipt') && !t.result?.receipt"
              :why="unavailable('stock.receipt')"
              @click="follow(t, 'stock.receipt')"
              >查询回执</Btn
            >
            <Btn
              class="text-btn"
              v-if="t.result?.status === 'pending' && can('stock.cancel')"
              :why="unavailable('stock.cancel')"
              @click="follow(t, 'stock.cancel')"
              >撤销申请</Btn
            >
          </template>
        </div>
      </div>
    </article>
  </div>
</template>
<style scoped>
.stock-form {
  border: 1px solid var(--line);
  border-radius: 16px;
  padding: 22px 24px;
  margin-bottom: 34px;
  background: linear-gradient(110deg, #f7f6ff, white 65%);
}
.stock-form form,
.ledger-head,
.balance,
.record .line {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
}
.stock-form form {
  margin: 20px 0 12px;
  align-items: flex-end;
}
.stock-form .field {
  min-width: 150px;
  flex: 1;
}
.stock-form .grow {
  flex: 2;
}
.stock-form .qty {
  min-width: 90px;
  flex: 0 1 108px;
}
.stock-form input,
.stock-form select {
  height: 40px;
  background: white;
  width: 100%;
}
.stock-form p,
.stamp {
  font-size: 13px;
  color: var(--soft);
}
.stock-form .primary {
  height: 40px;
}
.ledger-head {
  justify-content: space-between;
  margin: 0 0 12px;
}
.ledger-head input {
  max-width: 300px;
}
.ledger {
  border-top: 1px solid var(--line);
}
article {
  padding: 20px 14px;
  border-bottom: 1px solid var(--line);
  display: flex;
  gap: 14px;
  align-items: flex-start;
}
article.recent {
  background: #fafaff;
}
.marker {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  background: var(--muted);
  border-radius: 10px;
  color: var(--text);
  flex: none;
}
.review .marker {
  background: var(--lav);
  color: var(--purple);
}
.record {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.record p {
  margin-top: 6px;
  font-size: 13px;
}
.record .line {
  justify-content: space-between;
}
.ref {
  font-variant-numeric: tabular-nums;
  color: var(--text);
}
.state {
  font-size: 12px;
  color: var(--text);
  border-radius: 6px;
  padding: 3px 9px;
  background: var(--muted);
}
.state.pending {
  background: var(--lav);
  color: var(--dark);
}
.state.success {
  background: #e2f8ef;
  color: #09684c;
}
.balance strong {
  font-size: 17px;
  color: #09684c;
}
.commands {
  margin-top: 12px;
}
.authorize {
  padding: 8px 14px;
  color: white;
  border-radius: 9px;
  background: var(--purple);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
@media (max-width: 640px) {
  .stock-form {
    padding: 16px;
  }
  .stock-form .field {
    min-width: 100%;
  }
  article {
    padding: 15px 2px;
    gap: 8px;
  }
  .marker {
    display: none;
  }
  .stock-form form {
    gap: 8px;
  }
}
</style>
