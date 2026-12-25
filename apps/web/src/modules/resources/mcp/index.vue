<script setup lang="ts">
import { computed, ref, shallowRef, onMounted } from 'vue'
import { Cable, Search, FileCode2, ChevronRight, Wrench, Plus } from '@lucide/vue'
import type { Capability, Service, Source, McpServer } from '@mira/contracts/mcp'
import type { ToolDraft } from '@mira/contracts/authoring'
import { admin } from '../../../permissions/access'
import { show, ui, toast } from '../../../composables/useUi'
import { team, state } from '../../../composables/useSession'
import { dateTime } from '../../../utils/time'
import ChoiceBar from '../../../components/ChoiceBar/index.vue'
import Empty from '../../../components/Empty/index.vue'
import ServerBrowser from './components/ServerBrowser/index.vue'
import ServerEditor from './components/ServerEditor/index.vue'
import ServerAccess from './components/ServerAccess/index.vue'
import ServiceCard from './components/ServiceCard/index.vue'
import ToolDetails from './components/ToolDetails/index.vue'
import ToolBuilder from './components/ToolBuilder/index.vue'
import { serviceName, sourceType, useServices } from './composables/useServices'
const { keyword, section, sections, mode, tools, services, drafts, usage, reset } = useServices()
const active = ref('')
const editor = shallowRef<{ server?: McpServer }>()
const outside = shallowRef<McpServer>()
function created(id: string) {
  editor.value = undefined
  active.value = id
  select('服务列表')
}
const choices = computed(() => ['服务列表', '工具库', '来源与授权', ...(admin.value ? ['工具草稿'] : [])])
const detail = shallowRef<{ s: Service; c: Capability }>()
const builder = shallowRef<{ service?: Service; draft?: ToolDraft; connection?: Source }>()
const source = ref('')
const items = computed(() => tools.value.filter((t) => !source.value || source.value === t.s.id))
const providers = computed(() =>
  team.value.services.filter((s) => s.capabilities.some((c) => c.kind === 'tool')),
)
// This hint is consumed once. A disabled or stale connector must not
// silently select the next service in the list.
onMounted(() => {
  const requested = ui.connectionHint
  ui.connectionHint = undefined
  if (!requested || !admin.value || requested.team !== team.value.id) return
  const connection = state.value.sources.find((s) => s.id === requested.id && s.type === 'http')
  if (!connection) return toast('此连接已变更或停用，请回到连接管理核对。', true)
  const service = team.value.services.find((s) => s.source === connection.id)
  if (!connection.operation) return show('connect', { source: connection.id, id: service?.id })
  if (service) {
    const cap = service.capabilities.find((c) => c.kind === 'tool')
    if (cap) detail.value = { s: service, c: cap }
    else show('connect', { id: service.id })
    return
  }
  builder.value = { connection }
})
function edit(s: Service) {
  detail.value = undefined
  builder.value = { service: s }
}
function select(name: string) {
  mode.value = name
  reset()
  source.value = ''
}
function buildDone(ready: boolean) {
  builder.value = undefined
  select(ready ? '工具库' : '工具草稿')
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>MCP 服务</h1>
      <p>把工具组成服务，再分配给 Agent 或开放给指定应用。</p>
    </div>
    <div class="row wrap" v-if="admin">
      <button class="secondary" @click="show('connect')"><Cable />接入已有 MCP</button>
      <button v-if="mode === '工具库' || mode === '工具草稿'" class="primary" @click="builder = {}">
        <Plus />创建工具
      </button>
      <button v-else class="primary" @click="editor = {}"><Plus />创建 MCP</button>
    </div>
  </header>
  <div class="stack tools-main">
    <ChoiceBar label="MCP 资源" :options="choices" :selected="mode" @select="select" />
    <ServerBrowser
      v-if="mode === '服务列表'"
      :active="active"
      @pick="active = $event"
      @edit="editor = { server: $event }"
      @create="editor = {}"
      @detail="detail = $event"
      @outside="outside = $event"
    />
    <div v-else class="row wrap filters">
      <label class="search grow"
        ><Search /><input
          type="search"
          v-model="keyword"
          :placeholder="mode === '工具库' ? '搜索名称、用途或来源' : '搜索' + mode"
          aria-label="搜索 MCP 资源"
      /></label>
      <template v-if="mode === '工具库'">
        <select class="auto" aria-label="工具来源" v-model="source">
          <option value="">全部来源</option>
          <option v-for="s in providers" :value="s.id" :key="s.id">{{ serviceName(s) }}</option>
        </select>
        <select class="auto" aria-label="筛选工具" v-model="section">
          <option v-for="item in sections" :key="item" :value="item">
            {{ item === '全部' ? '全部工具' : item }}
          </option>
        </select>
        <small>{{ items.length }} 个工具</small>
      </template>
    </div>
    <template v-if="mode === '工具库'">
      <section class="tool-grid" v-if="items.length" aria-label="可选 MCP 工具">
        <div class="tool-row headings" aria-hidden="true">
          <span>工具与用途</span><span>来源</span><span>操作类型</span><span>授权</span><span>引用</span
          ><span>详情</span>
        </div>
        <button
          class="tool-row tool"
          v-for="{ s, c, label, state, agents } in items"
          :key="s.id + '/' + c.id"
          :aria-label="'查看 ' + serviceName(s) + ' 的 ' + c.name"
          @click="detail = { s, c }"
        >
          <span class="summary"
            ><span class="tool-icon"><Wrench /></span
            ><span class="copy">
              <strong>{{ label?.label || c.name }}</strong>
              <small
                >{{ label ? c.name + ' · ' : '' }}{{ label?.purpose || c.desc || '待补充使用说明' }}</small
              >
            </span></span
          >
          <span class="provider"
            >{{ serviceName(s)
            }}<small>{{ sourceType(s) }}{{ s.api ? ' · v' + s.api.version : '' }}</small></span
          >
          <span class="effect" :class="{ mutating: !c.readOnly }">{{
            c.readOnly ? '只读' : '可能写入'
          }}</span>
          <span class="status" :class="{ on: state === '已授权' }">{{ state }}</span>
          <span class="binds">{{ agents.length }} 个 Agent</span>
          <ChevronRight class="more" />
        </button>
      </section>
      <Empty
        v-else
        title="没有匹配的工具"
        detail="可接入已有 MCP 服务，或用接口文档创建工具。纯资料和 Skill 扩展在「来源与授权」中管理。"
      >
        <button v-if="keyword || source || section !== '全部'" class="text-btn" @click="select(mode)">
          清除筛选
        </button>
        <button v-else class="text-btn" @click="select('来源与授权')">查看服务</button>
      </Empty>
      <p v-if="admin" class="hint">点击工具查看输入定义、AI 建议与测试参数。服务授权和业务审批分别生效。</p>
    </template>
    <template v-if="mode === '来源与授权'">
      <div class="agent-grid" v-if="services.length">
        <ServiceCard v-for="s in services" :key="s.id" :service="s" :usage="usage.get(s.id) || 0" />
      </div>
      <Empty v-else title="没有匹配的服务" detail="请核对搜索条件或登记新的 MCP 服务。" />
    </template>
    <template v-if="admin && mode === '工具草稿'">
      <div v-if="drafts.length" class="stack small">
        <button
          class="web-card row wrap saved"
          v-for="d in drafts"
          :key="d.id"
          @click="builder = { draft: d }"
        >
          <FileCode2 /><span class="grow"
            ><strong>{{ d.spec.name || '未命名工具' }}</strong
            ><small>{{ d.spec.method }} {{ d.spec.path || '待补充地址' }}</small></span
          >
          <span v-if="d.spec.questions.length" class="chip">{{ d.spec.questions.length }} 项待核对</span>
          <small>{{ dateTime(d.at) }}</small><ChevronRight />
        </button>
      </div>
      <Empty v-else title="尚无匹配的草稿" detail="接口资料还不完整时，可先保存草稿。Agent 无法调用草稿。" />
    </template>
  </div>
  <ServerEditor v-if="editor && admin" :server="editor.server" @done="created" @close="editor = undefined" />
  <ServerAccess v-if="outside" :server="outside" @close="outside = undefined" />
  <ToolDetails v-if="detail" :service="detail.s" :cap="detail.c" @close="detail = undefined" @edit="edit" />
  <ToolBuilder
    v-if="builder && admin"
    :draft="builder.draft"
    :service="builder.service"
    :connection="builder.connection"
    @close="builder = undefined"
    @done="buildDone"
  />
</template>
<style scoped>
.page-head {
  margin-bottom: 24px;
}
.tools-main {
  gap: 18px;
  min-width: 0;
}
.filters .search {
  min-width: min(235px, 100%);
  max-width: 460px;
  margin-right: auto;
}
.filters select {
  max-width: 100%;
  font-size: 13px;
  height: 38px;
  padding-block: 5px;
}
.tool-grid {
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
  background: white;
}
.tool-grid .tool-row {
  margin: 0;
  display: grid;
  grid-template-columns: minmax(170px, 2.15fr) minmax(110px, 1.2fr) 78px 75px 80px 30px;
  gap: 16px;
  align-items: center;
  padding: 18px;
  width: 100%;
  text-align: left;
  font-size: 13px;
  line-height: 1.55;
}
.tool-grid .headings {
  color: var(--soft);
  font-size: 12px;
  background: #f9f9fc;
  padding-block: 11px;
}
.tool {
  border-top: 1px solid var(--line);
  border-radius: 0;
}
.tool:hover {
  background: #faf9ff;
}
.summary {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.summary,
.provider,
.copy {
  min-width: 0;
  overflow-wrap: anywhere;
}
.copy strong,
.saved strong {
  font-size: 14px;
  color: var(--ink);
}
.copy small,
.provider small,
.saved small {
  display: block;
  margin-top: 3px;
  color: var(--soft);
  font-size: 12px;
}
.copy small {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.tool-icon {
  display: grid;
  place-items: center;
  background: var(--lav);
  color: var(--purple);
  width: 34px;
  height: 34px;
  border-radius: 10px;
  flex: none;
}
.tool-icon svg {
  width: 17px;
  height: 17px;
}
.effect,
.status {
  width: fit-content;
  border-radius: 6px;
  padding: 3px 8px;
  background: #f4f5f9;
  font-size: 12px;
  font-weight: 500;
  color: #526079;
}
.status.on {
  background: #ebf9f3;
  color: #067352;
}
.mutating {
  color: #85520d;
  background: #fff3dc;
}
.more,
.binds {
  color: var(--soft);
  font-size: 12px;
}
.saved {
  text-align: left;
  overflow-wrap: anywhere;
}
@media (max-width: 1050px) {
  .tool-grid .headings {
    display: none;
  }
  .tool-grid .tool {
    grid-template-columns: auto auto 1fr auto;
    gap: 10px;
    border-top: 0;
  }
  .tool + .tool {
    border-top: 1px solid var(--line);
  }
  .summary {
    grid-area: 1/1/2/4;
  }
  .provider {
    grid-area: 2/1/3/5;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .provider small {
    margin: 0;
  }
  .more {
    grid-area: 1/4;
  }
}
</style>
