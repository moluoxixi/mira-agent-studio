<script setup lang="ts">
import { onMounted, ref, computed } from 'vue'
import {
  Layers3,
  ShieldCheck,
  CircleCheck,
  LoaderCircle,
  UsersRound,
  ChartNoAxesColumn,
  Hourglass,
  Search,
  RefreshCw,
  SlidersHorizontal,
  Plug,
  Copy,
} from '@lucide/vue'
import { state, team } from '../../../composables/useSession'
import { attempt, toast, ui, intoClipboard } from '../../../composables/useUi'
import { requestPlatform } from './api'
import { refresh } from '../../../composables/useWorkspace'
import { go } from '../../../router/navigation'
import { effectiveBudget, type IsolationRecord } from '@mira/domain/types'
import type { PlatformInfo, PlatformTeam } from '@mira/domain/web'
import Modal from '../../../components/Modal/index.vue'
import Empty from '../../../components/Empty/index.vue'
import RuntimeReviewPanel from './components/RuntimeReviewPanel/index.vue'
import { RecoveryPanel } from '../../management/recovery/ui'
const info = ref<PlatformInfo>()
const checking = ref(false)
const probe = ref<IsolationRecord>()
const checkedAt = ref('')
const failure = ref('')
async function selfcheck() {
  if (checking.value) return
  checking.value = true
  probe.value = undefined
  failure.value = ''
  try {
    probe.value = await requestPlatform<IsolationRecord>({ op: 'selfcheck' })
    checkedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  } catch (e) {
    failure.value = e instanceof Error ? e.message : '自检中断，请确认服务已启动后重试。'
  } finally {
    await load()
    checking.value = false
  }
}
const q = ref(''),
  selected = ref<PlatformTeam>(),
  ceiling = ref(0)
const busy = computed(() => (ui.pending ? '正在处理，请稍候' : ''))
const waitForProbe = computed(() => (checking.value ? '正在自检，请等待工作区回收后重试' : busy.value))
const services = computed(() => {
  const data = info.value
  if (!data) return []
  const { storage, queue, telemetry } = data
  return [
    ['数据存储', storage ? 'PostgreSQL · 已连接' : 'SQLite · 本机保存'],
    ['文档与附件', storage?.objects ? 'S3 · 加密保存' : storage ? '随中心数据加密保存' : '随本机数据保存'],
    ['任务队列', queue ? (queue.online ? 'BullMQ · Redis 已连接' : 'BullMQ · 连接中断') : '本机持久队列'],
    ['密钥来源', data.bao ? 'OpenBao · 启动时已载入' : '部署环境或本机密钥'],
    ['企业登录', data.oidc && state.value.inviteOnly ? 'OIDC · 已配置' : '未启用'],
    ['个人授权', data.broker ? '已配置换票服务' : '未配置换票服务'],
    ['本机模型', data.local ? '已安装' : '未安装'],
    [
      '运行追踪',
      telemetry
        ? (telemetry.mode === 'otlp' ? 'OTLP' : 'Langfuse') +
          ' · ' +
          (telemetry.online === undefined
            ? '等待首次上报'
            : telemetry.online
              ? '已发送 ' + telemetry.sent + ' 条'
              : '上报失败')
        : '仅保留平台运行记录',
    ],
  ]
})
const why = computed(
  () =>
    busy.value ||
    (!Number.isInteger(ceiling.value) || ceiling.value < 0 || ceiling.value > 10000
      ? '请输入 0 到 10000 的整数'
      : ''),
)
const rows = computed(() =>
  (info.value?.teams || []).filter((t) =>
    (t.name + ' ' + t.id).toLowerCase().includes(q.value.trim().toLowerCase()),
  ),
)
async function load() {
  const next = await attempt(() => requestPlatform<PlatformInfo>({ op: 'list' }))
  if (next) info.value = next
}
onMounted(load)
function setLimit(t: PlatformTeam) {
  selected.value = t
  ceiling.value = t.ceiling
}
async function save() {
  const prev = selected.value
  if (!prev || why.value) return
  await attempt(async () => {
    await requestPlatform({ op: 'ceiling', team: prev.id, previous: prev.ceiling, ceiling: ceiling.value })
    selected.value = undefined
    await load()
    if (prev.id === team.value.id) await refresh()
    toast('已更新团队的每日上限')
  })
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>平台管理</h1>
      <p>按团队分配可用连接和每日额度。业务内容由团队自行管理。</p>
    </div>
    <div class="row wrap">
      <button class="secondary" @click="go('team')">当前团队</button
      ><Btn class="ico" tip="刷新概览" :why="waitForProbe" @click="load"><RefreshCw /></Btn>
    </div>
  </header>
  <div class="stack" v-if="info">
    <div class="web-metrics">
      <div class="web-card">
        <span><Layers3 />业务团队</span><b>{{ info.teams.length }}</b
        ><small>含空白团队</small>
      </div>
      <div class="web-card">
        <span><UsersRound />平台账号</span><b>{{ info.accounts }}</b
        ><small>{{ state.inviteOnly ? '邀请注册' : '本机体验模式' }}</small>
      </div>
      <div class="web-card">
        <span><ChartNoAxesColumn />今日模型调用</span><b>{{ info.teams.reduce((n, t) => n + t.today, 0) }}</b
        ><small>含试跑与协作</small>
      </div>
      <div class="web-card">
        <span><Hourglass />执行中的任务</span><b>{{ info.active }}</b
        ><small>另有 {{ info.pending }} 项等待中</small>
      </div>
    </div>
    <section class="web-card stack small" v-if="info.sandbox" aria-label="运行隔离">
      <div class="row wrap isolation-head">
        <span class="icon-sq"><ShieldCheck /></span>
        <div class="grow">
          <div class="row wrap">
            <h3>运行隔离</h3>
            <span class="pill" v-if="info.sandbox.mode === 'text'">本机文字模式</span>
            <span v-else class="pill" :class="{ good: info.sandbox.online }">
              {{ info.sandbox.mode === 'opensandbox' ? 'OpenSandbox' : 'Docker' }} ·
              {{ info.sandbox.online ? '服务在线' : '不可用' }}
            </span>
          </div>
          <p v-if="info.sandbox.mode !== 'text'" class="hint">
            <template v-if="info.sandbox.workers"
              >在线节点 {{ info.sandbox.workers.online }} / {{ info.sandbox.workers.total }} ·
            </template>
            已使用 {{ info.sandbox.active }} / {{ info.sandbox.limit }} 个工作区 · 每次运行独享，结束后回收
            <template v-if="info.sandbox.warm">
              <br />预热空闲 {{ info.sandbox.warm.idle }} / {{ info.sandbox.warm.max }} · 准备中
              {{ info.sandbox.warm.preparing }} · 已使用 {{ info.sandbox.warm.hits }} 次
              <span v-if="info.sandbox.warm.deferred"> · 资源紧张或服务异常，暂缓补充</span>
            </template>
          </p>
        </div>
        <Btn
          class="secondary sm"
          :why="
            checking
              ? '自检中，请等待工作区回收后重试'
              : busy || (info.sandbox.mode === 'text' ? '请先启用 OpenSandbox 或 Docker 并重启平台' : '')
          "
          @click="selfcheck"
        >
          <LoaderCircle v-if="checking" class="checking" /><ShieldCheck v-else />{{
            checking ? '检查中…' : '隔离自检'
          }}
        </Btn>
      </div>
      <p v-if="info.sandbox.cleanup" class="info warn">
        还有 {{ info.sandbox.cleanup }} 个工作区待核对。请确认 Docker 已启动，刷新概览后查看回收结果。
      </p>
      <div role="status" aria-live="polite">
        <p v-if="info.sandbox.mode === 'text'" class="info warn">
          未启用独立工作区。仅供单人本机体验，请勿用于团队部署。
        </p>
        <p v-else-if="checking" class="hint">
          正在创建临时工作区，检查网络、文件、资源限制和 DSH 通道。不会读取业务数据。
        </p>
        <p v-else-if="failure || info.sandbox.problem" class="info warn">
          {{ failure || info.sandbox.problem }}
        </p>
        <div v-else-if="probe" class="verified">
          <div class="row wrap">
            <CircleCheck /><strong>自检通过，工作区已回收</strong
            ><small>{{ checkedAt }} · {{ (Number(probe.ms) / 1000).toFixed(1) }} 秒</small>
          </div>
          <p>网络关闭 · 根目录只读 · 普通用户 · 1 核 · 512 MiB · 最多 64 个进程</p>
          <small>DSH 测试消息已核对 · 工作区 {{ probe.worker }}</small>
        </div>
        <p v-else class="role-note">
          自检会实际启动一个临时工作区，检查隔离策略、执行通道和回收结果。无需调用模型。
        </p>
      </div>
    </section>
    <RuntimeReviewPanel
      v-if="info.review"
      :review="info.review"
      :sandbox="info.sandbox"
      :queue="info.queue"
    />
    <RecoveryPanel :key="state.me.id + team.id" />
    <div class="row wrap">
      <h2 class="grow">团队资源</h2>
      <label class="search"><Search /><input placeholder="搜索团队名称或 ID" v-model="q" /></label>
    </div>
    <div class="web-list" v-if="rows.length">
      <div class="entry" v-for="t in rows" :key="t.id">
        <span class="icon-sq"><Layers3 /></span>
        <div class="grow">
          <div class="row wrap">
            <strong class="ellipsis">{{ t.name }}</strong><span v-if="t.id === team.id" class="pill accent"
              >当前</span
            >
          </div>
          <div class="row hint">
            <code>{{ t.id }}</code><Btn class="ico" tip="复制团队 ID" @click="intoClipboard(t.id)"
              ><Copy
            /></Btn>
          </div>
          <p class="hint">
            {{ t.members }} 位成员 · {{ t.live }} / {{ t.agents }} 个 Agent 已发布 ·
            {{ t.connections }} 个连接
          </p>
        </div>
        <div class="meter">
          <small>今日已调用模型 {{ t.today }} / {{ effectiveBudget(t) }} 次</small>
          <progress :max="effectiveBudget(t)" :value="t.today" />
          <small>{{ t.ceiling ? '平台上限 ' + t.ceiling + ' 次' : '沿用团队上限' }}</small>
        </div>
        <div class="row wrap">
          <button class="secondary sm" @click="setLimit(t)"><SlidersHorizontal />分配额度</button>
          <button class="secondary sm" @click="go('connections/' + t.id)"><Plug />连接管理</button>
        </div>
      </div>
    </div>
    <Empty v-else title="未找到团队" detail="请尝试不同的名称或团队 ID。" />
    <section class="web-card stack small">
      <div class="row wrap">
        <h3 class="grow">部署信息</h3>
        <a class="text-btn" href="/api/architecture/" target="_blank" rel="noopener">
          <Layers3 />技术设计与交互设计
        </a>
      </div>
      <dl class="deploy-info">
        <div v-for="[key, value] of services" :key="key">
          <dt>{{ key }}</dt>
          <dd>{{ value }}</dd>
        </div>
      </dl>
      <p v-if="info.queue && !info.queue.online" class="info warn">
        任务派发已暂停。检查 Redis 后刷新，队列恢复时会继续处理等待中的任务。
      </p>
      <p v-if="info.storage?.cleanup" class="info warn">有旧文件等待回收，请检查对象存储的删除权限。</p>
      <p v-if="info.telemetry?.dropped" class="info warn">
        本次启动以来有 {{ info.telemetry.dropped }} 条追踪未发送成功。请检查接收端，平台运行记录仍保留。
      </p>
      <p class="role-note">
        部署管理员可以在这里为不同团队登记连接。模型和 MCP
        能力由各团队自行启用和授权。平台概览不展示成员会话、提示词和业务文档。
      </p>
      <div class="row wrap hint">
        当前管理员 ID <code>{{ state.me.id }}</code><Btn
          class="ico"
          tip="复制管理员 ID"
          @click="intoClipboard(state.me.id)"
          ><Copy
        /></Btn>
      </div>
    </section>
  </div>
  <p v-else-if="busy" class="row web-card hint" role="status">
    <LoaderCircle class="checking" :size="17" />正在读取团队资源并检查隔离服务…
  </p>
  <p v-else class="info warn">平台概览加载失败，确认有管理员权限后请重试。</p>
  <Modal v-if="selected" title="分配团队额度" :exit="() => (selected = undefined)">
    <div class="stack">
      <p>为「{{ selected.name }}」设置平台上限。团队已自行设置每天 {{ selected.budget }} 次。</p>
      <label class="field"
        ><span>平台每日模型调用上限</span
        ><input type="number" v-model.number="ceiling" min="0" max="10000" /><small class="hint"
          >设为 0 时使用团队自设上限。两者同时设置时按较低值执行。</small
        ></label
      >
      <p class="info" v-if="!why">
        调整后，今天还可发起
        {{ Math.max(0, Math.min(ceiling || 10000, selected.budget) - selected.today) }}
        次模型调用。已开始的请求不受影响。
      </p>
    </div>
    <template #footer
      ><button class="secondary" @click="selected = undefined">取消</button
      ><Btn class="primary" :why="why" @click="save">保存额度</Btn></template
    >
  </Modal>
</template>
<style scoped>
.deploy-info {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 195px), 1fr));
  gap: 16px 18px;
  margin: 4px 0 8px;
}
.deploy-info dt {
  color: var(--soft);
  font-size: 12px;
}
.deploy-info dd {
  margin: 4px 0 0;
  font-weight: 500;
  font-size: 13px;
}
.verified {
  display: grid;
  gap: 5px;
  border-radius: 10px;
  padding: 13px 15px;
  color: #19614b;
  background: #eff9f5;
  font-size: 13px;
  line-height: 1.65;
}
.verified small {
  font-size: 12px;
  overflow-wrap: anywhere;
}
.verified svg {
  width: 17px;
  height: 17px;
}
.checking {
  animation: rotate 1s linear infinite;
}
@keyframes rotate {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .checking {
    animation: none;
  }
}
.meter {
  display: grid;
  gap: 7px;
  min-width: 155px;
}
.meter progress {
  width: 100%;
  height: 5px;
}
.web-list > .entry {
  gap: 18px;
}
@media (max-width: 1110px) {
  .web-list > .entry {
    flex-wrap: wrap;
  }
  .web-list > .entry > .grow {
    min-width: 180px;
  }
  .meter {
    flex: 1 1 100%;
    max-width: 220px;
  }
}
@media (max-width: 550px) {
  .isolation-head {
    align-items: flex-start;
  }
  .isolation-head > .grow {
    flex-basis: calc(100% - 56px);
  }
  .isolation-head > :last-child {
    margin-left: auto;
  }
  .meter {
    max-width: none;
  }
}
</style>
