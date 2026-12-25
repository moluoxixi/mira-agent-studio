<script setup lang="ts">
import { computed, ref, watch, onMounted } from 'vue'
import { Copy, RefreshCw, ShieldCheck } from '@lucide/vue'
import type { McpServer } from '@mira/contracts/mcp'
import type {
  McpAccessPage,
  McpAccessAction,
  McpAccessView,
  McpAccessStatus,
} from '@mira/contracts/mcp-access'
import { team, state } from '../../../../../composables/useSession'
import { requestMcpAccess } from '../../api'
import { attempt, toast, intoClipboard } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { useLatest } from '../../../../../composables/useLatest'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ server: McpServer }>()
const emit = defineEmits<{ close: [] }>()
const page = ref<McpAccessPage>()
const failed = ref(false),
  loading = ref(false)
const client = ref(''),
  tools = ref<string[]>([]),
  reason = ref('')
const days = ref(7),
  limit = ref(100)
const send = useLatest(() => [team.value.id, state.value.me.id, props.server.id].join('/'))
const chosen = computed(() => page.value?.clients.find((c) => c.id === client.value))
watch(client, () => (tools.value = []))
const labels: Record<McpAccessStatus, string> = {
  pending: '待复核',
  approved: '已开放',
  rejected: '已驳回',
  revoked: '已收回',
  expired: '已到期',
  stale: '已失效',
}
const pending = computed(() => (loading.value ? '本次操作完成后可继续' : ''))
const outdated = computed(() => page.value?.version !== props.server.v)
const why = computed(() => {
  if (pending.value) return pending.value
  if (!chosen.value) return '请选择受信应用和执行身份'
  if (!tools.value.length) return '请勾选允许该应用使用的工具'
  if (!reason.value.trim()) return '请说明申请用途和业务范围'
  if (!Number.isInteger(days.value) || days.value < 1 || days.value > 90) return '有效期为 1 至 90 天'
  if (!Number.isInteger(limit.value) || limit.value < 1 || limit.value > 1000)
    return '每天限额为 1 至 1000 次'
  return ''
})
async function load(change: McpAccessAction = { op: 'list' }) {
  if (loading.value) return
  loading.value = true
  const current = send.begin()
  const data = await attempt(() =>
    requestMcpAccess<McpAccessPage>({ team: team.value.id, server: props.server.id, ...change }),
  )
  if (!current()) return
  loading.value = false
  if (!data) {
    failed.value = true
    page.value = undefined
    return
  }
  failed.value = false
  page.value = data
  if (change.op === 'request') {
    client.value = ''
    reason.value = ''
    toast('申请已提交，请由另一位有权限的成员复核')
  } else if (change.op !== 'list') toast('已更新外部应用授权')
}
onMounted(() => load())
function request() {
  if (why.value || outdated.value || page.value?.issue) return
  void load({
    op: 'request',
    version: props.server.v,
    client: client.value,
    tools: tools.value,
    days: days.value,
    limit: limit.value,
    reason: reason.value,
  })
}
function decide(g: McpAccessView, op: 'approve' | 'reject' | 'revoke') {
  const action = op === 'approve' ? '同意开放' : op === 'reject' ? '驳回申请' : '收回授权'
  if (
    !window.confirm(
      action +
        '？「' +
        g.application +
        '」 · ' +
        g.identity +
        ' → ' +
        g.recipient +
        ' · ' +
        g.tools.join('、') +
        ' · 每日 ' +
        g.limit +
        ' 次 · 截至 ' +
        dateTime(g.expires),
    )
  )
    return
  void load({ op, id: g.id, at: g.at })
}
</script>
<template>
  <Modal :title="server.name + ' · 外部应用'" :width="708" :exit="() => emit('close')">
    <div class="stack">
      <div class="row wrap">
        <ShieldCheck class="purple" /><strong class="grow">服务 v{{ server.v }} · 独立授权</strong>
        <Btn class="text-btn" :why="pending" @click="load()"><RefreshCw />刷新授权</Btn>
      </div>
      <p v-if="failed" role="alert" class="info warn">无法确认授权结果。请刷新核对，避免重复提交。</p>
      <p v-else-if="!page" role="status" class="hint">正在核对应用与工具范围…</p>
      <p v-else-if="outdated" class="info warn">服务已换版。请关闭并刷新服务列表后重试。</p>
      <template v-else>
        <div v-if="page.address" class="stack small">
          <strong>外部连接地址</strong>
          <div class="row">
            <code class="grow">{{ page.address }}</code><Btn
              class="ico"
              tip="复制 MCP 地址"
              @click="intoClipboard(page.address!)"
              ><Copy
            /></Btn>
          </div>
          <p class="hint">
            地址只标识服务版本。接入应用须通过受信身份服务取得此地址的短期授权，不能直接使用 Mira 登录信息。
          </p>
        </div>
        <p v-else class="info">未对外开放。内部 Agent 的绑定不会授予外部访问权。</p>
        <p v-if="page.issue" class="hint">{{ page.issue }}</p>
        <section v-for="g in page.grants" :key="g.id" class="grant stack small">
          <div class="row wrap">
            <strong class="grow">{{ g.application }} · v{{ g.version }}</strong
            ><span class="chip">{{ labels[g.status] }}</span>
          </div>
          <p>{{ g.identity }} → {{ g.recipient }} · {{ g.purpose }}</p>
          <p class="hint">{{ g.reason }}</p>
          <div v-if="g.status === 'approved'" class="row wrap">
            <small>授权编号</small><code>{{ g.id }}</code>
            <Btn class="ico" tip="复制授权编号" @click="intoClipboard(g.id)"><Copy /></Btn>
          </div>
          <div class="row wrap">
            <code v-for="t in g.tools" :key="t">{{ t }}</code>
          </div>
          <small
            >申请人 {{ g.requester }}{{ g.reviewer ? ' · 复核人 ' + g.reviewer : '' }} · 至
            {{ dateTime(g.expires) }} · 今日已用（UTC） {{ g.used }} / {{ g.limit }} 次（UTC）</small
          >
          <small>授权编号 {{ g.id }}</small>
          <div class="row wrap" v-if="g.canReview || g.canRevoke">
            <Btn
              v-if="g.canRevoke"
              class="text-btn danger-text"
              :why="pending"
              @click="decide(g, 'revoke')"
              >{{ g.status === 'pending' ? '撤回申请' : '收回授权' }}</Btn
            >
            <template v-if="g.canReview">
              <Btn class="secondary sm" :why="pending" @click="decide(g, 'reject')">驳回</Btn>
              <Btn class="primary sm" :why="pending" @click="decide(g, 'approve')">批准开放</Btn>
            </template>
          </div>
        </section>
        <div v-if="!page.issue && page.canRequest" class="stack">
          <h3>申请开放只读工具</h3>
          <label class="field"
            ><span>应用与执行身份</span
            ><select v-model="client">
              <option value="">请选择</option>
              <option v-for="a in page.clients" :key="a.id" :value="a.id">
                {{ a.name }} · {{ a.identity }} → {{ a.recipient }} · {{ a.purpose }}
              </option>
            </select>
          </label>
          <template v-if="chosen">
            <div class="stack small" role="group" aria-label="允许调用的只读工具">
              <label class="web-check" v-for="t in chosen.tools" :key="t"
                ><input type="checkbox" v-model="tools" :value="t" />{{ t }}</label
              >
            </div>
            <label class="field"
              ><span>业务范围与申请原因</span
              ><textarea
                v-model="reason"
                maxlength="200"
                rows="2"
                placeholder="写明谁在什么场景使用，返回哪些信息。请勿填写凭据。"
              />
            </label>
            <div class="form-cols">
              <label class="field"
                ><span>有效天数</span><input type="number" v-model.number="days" min="1" max="90"
              /></label>
              <label class="field"
                ><span>每天最多调用次数</span><input type="number" v-model.number="limit" min="1" max="1000"
              /></label>
            </div>
            <p class="hint">
              有效期从申请时开始。申请和复核由两个人完成，其中至少一人为团队管理员。仅允许清单中的场景和身份，服务更新后须重新申请。
            </p>
            <div class="row"><Btn class="primary" :why="why" @click="request">提交复核</Btn></div>
          </template>
        </div>
        <details class="info-path">
          <summary>调用与令牌</summary>
          <p class="hint">
            Mira
            对照应用、执行身份、工具范围和版本验证每次请求。受限接口由后端按本次工具与参数换取业务系统短期令牌。登记应用和身份映射由部署管理员维护。
          </p>
        </details>
      </template>
    </div>
  </Modal>
</template>
<style scoped>
.grant {
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 16px;
  overflow-wrap: anywhere;
}
.info-path {
  font-size: 13px;
}
code {
  background: var(--muted);
  border-radius: 6px;
  padding: 6px 10px;
  font-size: 13px;
  overflow-wrap: anywhere;
  white-space: normal;
}
</style>
