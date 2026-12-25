<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Boxes,
  Cable,
  Search,
  Wrench,
  ChevronRight,
  Bot,
  Globe2,
  LockKeyhole,
  PencilLine,
  Power,
  Network,
} from '@lucide/vue'
import { serverCatalog, type McpChoice } from '@mira/domain/mcp-bindings'
import type { McpServer } from '@mira/contracts/mcp'
import { refReady } from '@mira/domain/mcp-servers'
import { team } from '../../../../../composables/useSession'
import { admin } from '../../../../../permissions/access'
import { ui, show } from '../../../../../composables/useUi'
import Modal from '../../../../../components/Modal/index.vue'
import Empty from '../../../../../components/Empty/index.vue'
import { updateService } from '../../client'
import { serviceName, toolStatus } from '../../composables/useServices'
import { serverUsage } from '../../composables/serverUsage'
import ServerAgents from '../ServerAgents/index.vue'

const props = defineProps<{ active: string }>()
const emit = defineEmits<{
  pick: [id: string]
  edit: [server: McpServer]
  detail: [option: McpChoice]
  outside: [server: McpServer]
  create: []
}>()
const query = ref('')
const dialog = ref<'' | 'agents' | 'availability' | 'path'>('')
const list = computed(() => serverCatalog(team.value))
const services = computed(() =>
  list.value.filter((s) => {
    const text = [
      s.name,
      s.description,
      ...s.tools.flatMap(({ s, c }) => [c.name, c.desc, s.labels?.[c.id]?.label]),
      ...s.missing.map((t) => t.name),
    ]
    return text.join(' ').toLowerCase().includes(query.value.trim().toLowerCase())
  }),
)
const entry = computed(() => services.value.find((s) => s.id === props.active) || services.value[0])
const server = computed(() => entry.value?.server)
const usage = computed(() => (entry.value ? serverUsage(entry.value, team.value.agents) : []))
const openCount = computed(
  () => entry.value?.tools.filter(({ s, c }) => s.enabled && s.allowed.includes(c.id)).length || 0,
)
const blocked = computed(() =>
  ui.pending
    ? '请等待本次操作完成'
    : server.value &&
        !server.value.enabled &&
        !server.value.tools.every((t) => refReady(team.value.services, t))
      ? '请先核对工具版本，并在工具库启用来源和授权'
      : '',
)
async function toggle() {
  const s = server.value
  if (!s || blocked.value) return
  if (
    await updateService(
      { op: 'service.availability', id: s.id, at: s.at, enabled: !s.enabled },
      s.enabled ? '已停用 MCP 服务' : '已启用 MCP 服务',
    )
  )
    dialog.value = ''
}
function version(item: McpChoice) {
  return item.server?.tools.find((t) => t.service === item.s.id && t.cap === item.c.id)?.v
}
</script>
<template>
  <div class="browser">
    <aside class="directory">
      <label class="search"
        ><Search /><input
          type="search"
          aria-label="搜索 MCP 服务"
          v-model="query"
          placeholder="搜索服务或工具"
      /></label>
      <nav class="directory-list" aria-label="服务列表">
        <button
          v-for="s in services"
          :key="s.id"
          class="service"
          :aria-pressed="entry?.id === s.id"
          :aria-label="s.name"
          @click="emit('pick', s.id)"
        >
          <span class="symbol" :class="{ native: s.native }"><Boxes v-if="s.server" /><Cable v-else /></span>
          <span class="grow">
            <strong>{{ s.name }}</strong>
            <small
              >{{ s.server ? '团队创建' : s.native?.type === 'sample' ? '本地示例' : '已接入' }} ·
              {{ s.tools.length + s.missing.length }} 个工具</small
            >
          </span>
          <small v-if="!s.enabled">停用</small>
          <small v-else-if="s.missing.length" class="danger-text">待核对</small>
          <ChevronRight v-else :size="15" />
        </button>
      </nav>
      <div v-if="!services.length && query" class="none">
        <p>没有匹配的服务</p>
        <button class="text-btn" @click="query = ''">清空搜索</button>
      </div>
    </aside>
    <article v-if="entry" :key="entry.id" class="service-detail">
      <header class="row wrap">
        <div class="grow identity">
          <div class="row wrap">
            <h2>{{ entry.name }}</h2>
            <span v-if="server" class="chip">v{{ server.v }}</span>
            <span class="state-dot" :class="{ live: entry.enabled && openCount > 0 }">{{
              !entry.enabled ? '已停用' : entry.missing.length ? '待核对' : openCount ? '已启用' : '待授权'
            }}</span>
          </div>
          <p class="hint">{{ entry.description || '暂无服务说明' }}</p>
        </div>
        <div class="row" v-if="admin && server">
          <Btn
            class="ico"
            :tip="server.enabled ? '停用服务' : '启用服务'"
            :why="blocked"
            @click="dialog = 'availability'"
            ><Power
          /></Btn>
          <button class="secondary sm" @click="emit('edit', server)"><PencilLine />编辑服务</button>
        </div>
        <button class="secondary sm" v-else-if="entry.native" @click="show('connect', { id: entry.id })">
          <Cable />{{ admin ? '来源与授权' : '查看来源' }}
        </button>
      </header>
      <section>
        <div class="section-title row wrap">
          <h3>服务内的工具</h3>
          <span class="chip">{{ entry.tools.length + entry.missing.length }}</span><small class="push"
            >已授权 {{ openCount }} 个</small
          >
        </div>
        <div class="tools">
          <button
            v-for="item of entry.tools"
            :key="item.s.id + '/' + item.c.id"
            class="tool row"
            @click="emit('detail', item)"
          >
            <span class="symbol"><Wrench /></span>
            <span class="grow"
              ><strong>{{ item.s.labels?.[item.c.id]?.label || item.c.name }}</strong>
              <small v-if="version(item)" class="version"> v{{ version(item) }}</small>
              <small class="desc">{{
                item.s.labels?.[item.c.id]?.purpose || item.c.desc || serviceName(item.s)
              }}</small>
            </span>
            <small v-if="!item.s.enabled || !item.s.allowed.includes(item.c.id)" class="danger-text">{{
              toolStatus(item.s, item.c)
            }}</small>
            <span class="chip" :class="{ 'danger-text': !item.c.readOnly }">{{
              item.c.readOnly ? '只读' : '可能写入'
            }}</span><ChevronRight :size="16" />
          </button>
          <div v-for="old of entry.missing" :key="old.service + old.cap" class="row tool">
            <span class="grow">{{ old.name }} v{{ old.v }}</span
            ><small class="danger-text">来源已变化，请编辑服务重新选择</small>
          </div>
          <p class="none" v-if="!entry.tools.length && !entry.missing.length">
            上游没有返回工具，请在来源中刷新并核对授权。
          </p>
        </div>
      </section>
      <section>
        <div class="section-title"><h3>使用范围</h3></div>
        <div class="access">
          <button class="row" @click="dialog = 'agents'">
            <Bot /><span class="grow"
              ><strong>内部 Agent</strong>
              <small>{{
                usage.length
                  ? usage.length +
                    ' 个 Agent · ' +
                    usage
                      .slice(0, 2)
                      .map((u) => u.agent.draft.name)
                      .join('、') +
                    (usage.length > 2 ? '…' : '')
                  : '尚未绑定 Agent'
              }}</small></span
            >
            <span class="link">{{ usage.length ? '管理绑定' : '绑定 Agent' }}<ChevronRight /></span>
          </button>
          <button v-if="server" class="row" @click="emit('outside', server)">
            <Globe2 /><span class="grow"
              ><strong>外部应用</strong><small>按应用、身份和工具单独授权</small></span
            >
            <span class="link">查看授权<ChevronRight /></span>
          </button>
          <div v-else class="row">
            <LockKeyhole /><span class="grow"
              ><strong>外部应用</strong
              ><small>{{
                entry.native?.type === 'sample'
                  ? '本地示例仅供内部试用。'
                  : '接入的服务仅限内部使用，不自动转供。'
              }}</small></span
            >
          </div>
        </div>
      </section>
      <button class="text-btn route" @click="dialog = 'path'"><Network />查看调用路径</button>
    </article>
    <Empty
      v-else
      :title="query ? '未找到匹配的服务' : '尚未添加 MCP'"
      :detail="query ? '换个服务名或工具名试试。' : '接入已有 MCP，或从工具库中选择工具创建服务。'"
    >
      <button v-if="admin && !query" class="primary" @click="emit('create')">创建 MCP</button>
    </Empty>
  </div>
  <ServerAgents v-if="entry && dialog === 'agents'" :entry="entry" @close="dialog = ''" />
  <Modal
    v-if="server && dialog === 'availability'"
    :title="server.enabled ? '确认停用服务？' : '重新启用服务？'"
    :exit="() => (dialog = '')"
  >
    <div class="stack">
      <p>{{ server.name }} · v{{ server.v }} · {{ usage.length }} 个 Agent</p>
      <p>
        {{
          server.enabled
            ? '已绑定的 Agent 和外部调用将无法使用此服务，其他服务引用的同一工具仍可用。'
            : '内部绑定按现有权限恢复，外部应用需要重新申请。'
        }}
      </p>
    </div>
    <template #footer
      ><button class="secondary" @click="dialog = ''">取消</button
      ><Btn class="primary" :why="blocked" @click="toggle">{{
        server.enabled ? '确认停用' : '确认启用'
      }}</Btn></template
    >
  </Modal>
  <Modal
    v-if="entry && dialog === 'path'"
    :title="entry.name + ' · 调用路径'"
    :exit="() => (dialog = '')"
    :width="620"
  >
    <div class="stack path">
      <h3>内部调用</h3>
      <p class="info">
        使用者 → Agent → 运行环境 → 授权工具 →
        {{ entry.native?.type === 'sample' ? '本地示例数据' : entry.native ? '上游 MCP' : '对应的业务接口' }}
      </p>
      <p>只允许调用 Agent 选定且仍获授权的工具。外部操作还需符合运行环境和团队策略。</p>
      <template v-if="server">
        <h3>外部调用</h3>
        <p class="info">登记应用 → Mira 网关 → 校验身份与服务版本 → 换取短期业务令牌 → 只读接口</p>
        <p>外部申请独立复核。示例、未授权接口及写入工具不能开放。</p>
      </template>
      <p class="hint">调用受限接口时，令牌由后端按本次身份申请。模型、前端和工具定义都不保存令牌。</p>
    </div>
  </Modal>
</template>
<style scoped src="./style.css"></style>
