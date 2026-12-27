<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { CirclePlus, RefreshCw, ShieldCheck, Plug, ArrowRight } from '@lucide/vue'
import { can, principal } from '../../../../../utils/request/platform.ts'
import { ui } from '../../../../../composables/useUi.ts'
import { go, leave } from '../../../../../router/navigation.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { listConnections, changeConnection, inspectConnection, type Impact } from '../../client.ts'
import { matchingGrant, purposes, type ConnectionCatalog, type Connection, type Grant } from '../../grants.ts'

const { busy, run, error, success } = useOperation()
const wait = computed(() => (busy.value ? '正在核对连接，完成后可继续' : ''))
const data = ref<ConnectionCatalog>({ items: [], grants: [], targets: [] })
const selected = ref<Connection>()
const task = ref<'register' | 'grant' | 'rotate' | 'disable' | 'revoke' | 'inspect'>()
const impact = ref<Impact[]>()
const id = ref(''),
  target = ref(''),
  purpose = ref('probe'),
  agent = ref(''),
  expiry = ref('')
const space = computed(() => principal.value?.space ?? '')
const titles = {
  register: '登记连接',
  rotate: '轮换连接',
  grant: '授权当前空间',
  disable: '停用整个连接',
  revoke: '撤回授权',
  inspect: '查看影响',
}
const kinds: Record<string, string> = {
  local: '本地模型',
  openai: 'OpenAI 兼容',
  a2a: '助手协作',
  ragflow: 'RAGFlow',
  fastgpt: 'FastGPT',
  dify: 'Dify',
}
const rows = computed(() => data.value.items)
const grants = computed(() =>
  data.value.grants.filter((g) => g.id === selected.value?.id && g.version === selected.value?.version),
)
const grantKey = computed(() => ({
  id: selected.value?.id ?? '',
  version: selected.value?.version ?? 0,
  purpose: purpose.value,
  target: space.value,
  agentId: agent.value.trim(),
}))
const prior = computed(() => matchingGrant(data.value.grants, grantKey.value))
const invalid = computed(() => {
  if (wait.value) return wait.value
  if (
    task.value === 'register' &&
    (!/^[a-zA-Z0-9_-]{1,96}$/.test(id.value) || rows.value.some((r) => r.id === id.value))
  )
    return '请为新连接填写未占用的编号，可用字母、数字、短横线和下划线'
  if ((task.value === 'register' || task.value === 'rotate') && !target.value)
    return '请先选择部署时已登记的目标'
  if (task.value === 'grant' && !(Date.parse(expiry.value) > Date.now())) return '请选择未来的授权到期时间'
  if (task.value === 'revoke' && prior.value?.state !== 'active') return '授权已经变化，请刷新后重试'
  return ''
})
function cancel() {
  ui.dirty = false
  task.value = undefined
  impact.value = undefined
}
function pick(row?: Connection) {
  if (!leave()) return false
  cancel()
  selected.value = row
  return true
}
async function list() {
  const loaded = await listConnections()
  data.value = loaded
  const key = selected.value?.id ?? id.value
  selected.value =
    loaded.items.find((r) => r.id === key && r.version === selected.value?.version) ??
    loaded.items.find((r) => r.id === key) ??
    loaded.items[0]
}
function refresh() {
  if (leave()) {
    cancel()
    return run(list)
  }
}
function begin(next: NonNullable<typeof task.value>, grant?: Grant) {
  if (!leave() || busy.value) return
  cancel()
  task.value = next
  id.value = next === 'register' ? '' : (selected.value?.id ?? '')
  target.value = ''
  purpose.value =
    grant?.purpose ??
    (selected.value?.kind === 'a2a'
      ? 'a2a'
      : ['local', 'openai'].includes(selected.value?.kind ?? '')
        ? 'probe'
        : 'knowledge')
  agent.value = grant?.agentId ?? ''
  expiry.value = ''
  if (['inspect', 'disable', 'rotate'].includes(next) && can('connections.impact')) {
    const key = id.value
    void run(async () => {
      const result = await inspectConnection(key)
      if (task.value === next && id.value === key) impact.value = result
    })
  }
}
function apply() {
  const op = task.value
  if (!op || op === 'inspect' || invalid.value) return
  const input =
    op === 'grant' || op === 'revoke'
      ? {
          ...grantKey.value,
          expectedRevision: prior.value?.revision ?? 0,
          ...(op === 'grant' ? { expiresMs: Date.parse(expiry.value) } : {}),
        }
      : {
          id: id.value,
          expectedRevision: op === 'register' ? 0 : selected.value!.revision,
          ...(op === 'disable' ? {} : { ref: target.value }),
        }
  void run(
    async () => {
      const result = await changeConnection(op, input)
      cancel()
      if (op === 'rotate' || op === 'register') selected.value = undefined
      await list()
      if (op === 'rotate' || op === 'register')
        selected.value = rows.value.find((r) => r.id === result.id && r.version === result.revision)
    },
    op === 'rotate' ? '已创建新版本，既有模型仍使用原连接版本。' : titles[op] + '已完成。',
  )
}
onMounted(() => run(list))
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>系统连接</h1>
        <p>按版本维护服务连接，为工作空间和助手分别授权。</p>
      </div>
      <div class="p-row">
        <Btn class="secondary" :why="wait" @click="refresh"><RefreshCw />刷新</Btn>
        <Btn
          class="primary"
          v-if="can('connections.register')"
          :why="wait || (!data.targets.length && '暂无已安装目标，请由部署管理员登记后刷新')"
          @click="begin('register')"
          ><CirclePlus />登记连接</Btn
        >
      </div>
    </header>
    <p role="alert" class="p-error" v-if="error">{{ error }}</p>
    <p role="status" class="p-success" v-if="success">{{ success }}</p>
    <div class="layout">
      <section class="p-panel p-stack">
        <h2>连接版本</h2>
        <p v-if="!rows.length && !error" class="p-muted">
          {{ busy ? '读取连接中…' : '暂无连接。请先登记已安装的服务目标。' }}
        </p>
        <Btn
          v-for="row in rows"
          :key="row.id + '-' + row.version"
          class="choice"
          :why="wait"
          :aria-pressed="selected?.id === row.id && selected?.version === row.version"
          @click="pick(row)"
        >
          <span
            ><strong>{{ row.id }}</strong
            ><small>{{ kinds[row.kind] ?? row.kind }} · 第 {{ row.version }} 版</small></span
          >
          <small>{{
            row.state !== 'active' ? '已停用' : row.version === row.revision ? '当前' : '历史'
          }}</small>
        </Btn>
        <Btn v-if="can('models.list')" class="secondary" @click="go('models')">管理模型<ArrowRight /></Btn>
      </section>
      <div class="p-stack">
        <section v-if="selected && task !== 'register'" class="p-panel p-stack">
          <div class="p-between">
            <h2 class="p-row">
              <Plug />{{ selected.id }}<span class="p-badge">第 {{ selected.version }} 版</span>
            </h2>
            <div class="p-row">
              <Btn v-if="can('connections.impact')" class="secondary" :why="wait" @click="begin('inspect')"
                >查看影响</Btn
              >
              <template v-if="selected.state === 'active' && selected.version === selected.revision">
                <Btn
                  v-if="can('connections.rotate')"
                  class="secondary"
                  :why="wait || (!data.targets.length && '请先登记可用的服务目标')"
                  @click="begin('rotate')"
                  >轮换</Btn
                >
                <Btn v-if="can('connections.disable')" class="danger" :why="wait" @click="begin('disable')"
                  >停用</Btn
                >
              </template>
            </div>
          </div>
          <p class="p-muted">
            {{ kinds[selected.kind] ?? selected.kind }} · 登记于
            {{ new Date(selected.createdMs).toLocaleString('zh-CN') }}
          </p>
          <div class="p-between">
            <strong class="p-row"><ShieldCheck />授权范围</strong>
            <Btn
              v-if="can('connections.grant') && selected.state === 'active'"
              class="secondary"
              :why="wait || (!space && '切换到业务空间后才能授权')"
              @click="begin('grant')"
              >新增授权</Btn
            >
          </div>
          <p v-if="!grants.length" class="p-muted">该版本暂无授权。使用前请为目标空间开通对应的用途。</p>
          <div v-for="g in grants" :key="[g.agentId, g.target, g.purpose].join(':')" class="grant p-between">
            <div>
              <strong>{{ g.target }} · {{ purposes[g.purpose] ?? g.purpose }}</strong>
              <p class="p-muted">
                {{ g.agentId ? '指定助手 ' + g.agentId : '空间范围' }} ·
                {{
                  g.state === 'active'
                    ? (g.expiresMs > Date.now() ? '有效至 ' : '已到期 ') +
                      new Date(g.expiresMs).toLocaleString('zh-CN')
                    : '已撤回'
                }}
              </p>
            </div>
            <div v-if="g.target === space" class="p-row">
              <Btn
                v-if="can('connections.grant') && selected.state === 'active'"
                class="secondary"
                :why="wait"
                @click="begin('grant', g)"
                >更新</Btn
              >
              <Btn
                v-if="can('connections.revoke') && g.state === 'active'"
                class="danger"
                :why="wait"
                @click="begin('revoke', g)"
                >撤回</Btn
              >
            </div>
          </div>
        </section>
        <section v-if="task" class="p-panel p-stack" @input="ui.dirty = true">
          <h2>{{ titles[task] }}</h2>
          <template v-if="task === 'register' || task === 'rotate'">
            <label v-if="task === 'register'" class="p-field"
              >连接编号<input v-model.trim="id" maxlength="96" placeholder="例如 inference"
            /></label>
            <label class="p-field"
              >已安装目标<select v-model="target">
                <option value="">选择服务目标</option>
                <option v-for="t in data.targets" :key="t.ref" :value="t.ref">
                  {{ t.ref }} · {{ kinds[t.kind] ?? t.kind }}
                </option>
              </select></label
            >
            <p class="p-muted">
              平台只使用已登记的服务地址和凭据。轮换会新增连接版本，既有模型与授权仍绑定原版本。
            </p>
          </template>
          <template v-else-if="task === 'grant'">
            <p class="p-muted">授权空间 {{ space }} · {{ selected?.id }} 第 {{ selected?.version }} 版</p>
            <div class="p-form">
              <label class="p-field"
                >用途<select v-model="purpose">
                  <option v-for="(title, key) in purposes" :key="key" :value="key">{{ title }}</option>
                </select></label
              >
              <label class="p-field"
                >指定助手（可选）<input v-model="agent" maxlength="96" placeholder="留空为当前空间"
              /></label>
              <label class="p-field">到期时间<input type="datetime-local" v-model="expiry" /></label>
            </div>
            <p v-if="prior" class="p-muted">同一范围已登记，将按第 {{ prior.revision }} 版更新。</p>
          </template>
          <p v-else-if="task === 'disable'" class="p-error">
            停用将影响此连接的所有版本，并清除引用它的默认模型。确认停用后需要重新登记连接。
          </p>
          <p v-else-if="task === 'revoke'">
            确认撤回 {{ space }} 的{{ purposes[purpose] }}授权{{
              agent ? '（助手 ' + agent + '）' : ''
            }}？后续调用将重新核对权限。
          </p>
          <div v-if="impact" class="p-stack">
            <strong>关联模型 · {{ impact.length }}</strong>
            <p v-if="!impact.length" class="p-muted">未发现关联模型。</p>
            <p v-for="row in impact" :key="row.id + row.version">
              {{ row.id }} 第 {{ row.version }} 版 · 使用连接第 {{ row.connectionRevision }} 版
            </p>
          </div>
          <div class="p-actions">
            <Btn class="secondary" :why="wait" @click="cancel">{{
              task === 'inspect' ? '关闭' : '取消'
            }}</Btn>
            <Btn
              v-if="task !== 'inspect'"
              :class="['disable', 'revoke'].includes(task) ? 'danger' : 'primary'"
              :why="invalid"
              @click="apply"
              >确认{{ titles[task] }}</Btn
            >
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
<style scoped>
.layout {
  display: grid;
  grid-template-columns: minmax(216px, 29%) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
.choice {
  display: flex;
  width: 100%;
  text-align: left;
  white-space: normal;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 12px;
  border-radius: 9px;
  background: #f8f9fc;
}
.choice[aria-pressed='true'] {
  background: var(--lav);
  color: var(--accent);
}
.choice small {
  display: block;
  color: var(--soft);
  margin-top: 5px;
}
.grant {
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
.grant p {
  margin-top: 6px;
}
@media (max-width: 950px) {
  .layout {
    grid-template-columns: 1fr;
  }
}
</style>
