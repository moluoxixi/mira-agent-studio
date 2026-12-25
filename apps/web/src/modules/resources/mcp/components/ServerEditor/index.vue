<script setup lang="ts">
import { ref, computed, watch, onScopeDispose } from 'vue'
import { Plus, Search, X, Boxes } from '@lucide/vue'
import type { McpServer, McpToolRef } from '@mira/contracts/mcp'
import { matchingTool, mayReuse, refReady } from '@mira/domain/mcp-servers'
import { team } from '../../../../../composables/useSession'
import { ui } from '../../../../../composables/useUi'
import Modal from '../../../../../components/Modal/index.vue'
import { serviceName } from '../../composables/useServices'
import { updateService } from '../../client'
import ToolBuilder from '../ToolBuilder/index.vue'

const props = defineProps<{ server?: McpServer }>()
const emit = defineEmits<{ close: []; done: [id: string] }>()
const original = props.server
const name = ref(original?.name || '')
const description = ref(original?.description || '')
const query = ref('')
const builder = ref(false)
const leaving = ref(false)
const selected = ref<McpToolRef[]>(
  (original?.tools || []).map(({ service, cap, definition }) => ({ service, cap, definition })),
)
const same = (x: McpToolRef, y: McpToolRef) =>
  x.service === y.service && x.cap === y.cap && x.definition === y.definition
const checked = (item: McpToolRef) => selected.value.some((t) => same(t, item))
const options = computed(() =>
  team.value.services.flatMap((s) =>
    s.capabilities
      .filter((c) => mayReuse(s, c) && !!c.definition)
      .map((c) => {
        const item = { service: s.id, cap: c.id, definition: c.definition! }
        const label = s.labels?.[c.id]
        const version = s.api?.version ?? (c.revision || 0) + 1
        const used =
          team.value.mcpServers
            ?.filter((g) => g.id !== original?.id && g.tools.some((t) => same(item, t)))
            .map((g) => g.name) || []
        return { s, c, item, label, version, used }
      }),
  ),
)
const visible = computed(() =>
  options.value.filter(
    ({ s, c, label }) =>
      !query.value.trim() ||
      [s.name, serviceName(s), c.name, c.desc, label?.label, label?.purpose]
        .join(' ')
        .toLowerCase()
        .includes(query.value.trim().toLowerCase()),
  ),
)
const digest = computed(() => JSON.stringify([name.value.trim(), description.value.trim(), selected.value]))
const initial = digest.value
const dirty = computed(() => digest.value !== initial)
watch(dirty, (value) => (ui.mcpDirty = value), { flush: 'sync' })
onScopeDispose(() => (ui.mcpDirty = false))
const missing = computed(() => selected.value.filter((t) => !matchingTool(team.value.services, t)))
const unavailable = computed(() => selected.value.filter((t) => !refReady(team.value.services, t)).length)
function oldName(item: McpToolRef) {
  const tool = original?.tools.find((t) => same(item, t))
  return tool ? tool.name + ' v' + tool.v : '已移除的工具'
}
function toggle(item: McpToolRef) {
  if (checked(item)) selected.value = selected.value.filter((t) => !same(t, item))
  else selected.value.push(item)
}
const why = computed(() => {
  if (ui.pending) return '请等待本次操作完成'
  if (!name.value.trim()) return '请填写 MCP 名称'
  if (!selected.value.length) return '请至少选择一个工具'
  if (selected.value.length > 64) return '一个服务最多选择 64 个工具，请减少选择'
  if (missing.value.length) return '请移除失效的工具并核对新版本'
  const names = selected.value.map((t) => matchingTool(team.value.services, t)?.cap.name)
  if (new Set(names).size !== names.length) return '同一 MCP 内工具标识不能重复，请检查已选工具'
  if (original && !dirty.value) return '修改服务名称、说明或所选工具后即可保存'
  return ''
})
function exit() {
  if (ui.pending) return
  if (dirty.value) leaving.value = true
  else emit('close')
}
async function save() {
  if (why.value) return
  const id = await updateService(
    {
      op: 'service.compose',
      id: original?.id,
      at: original?.at,
      name: name.value.trim(),
      description: description.value.trim(),
      tools: selected.value,
    },
    original ? '已更新服务，已有 Agent 不会自动增加工具' : 'MCP 已创建，尚未绑定 Agent 或开放给外部应用',
  )
  if (id) emit('done', id)
}
function created(ready: boolean, id?: string) {
  builder.value = false
  if (!ready || !id) return
  const option = options.value.find((o) => o.s.id === id)
  if (option && !checked(option.item)) selected.value.push(option.item)
  query.value = ''
}
</script>
<template>
  <Modal :title="original ? '编辑 MCP 服务' : '创建 MCP'" :width="770" :exit="exit">
    <div class="stack">
      <div class="stack small">
        <label class="field"
          ><span>服务名称<i class="req">*</i></span
          ><input v-model="name" maxlength="48" placeholder="例如，门店运营"
        /></label>
        <label class="field"
          ><span>服务说明</span
          ><input v-model="description" maxlength="180" placeholder="说明哪些场景适合使用这组工具"
        /></label>
      </div>
      <div class="row wrap">
        <h3>选择工具</h3>
        <small class="grow">已选 {{ selected.length }} 个</small>
        <button class="text-btn" @click="builder = true"><Plus />创建工具</button>
      </div>
      <p class="hint">
        一项工具对应一个业务接口，可被多个服务引用。接入的第三方 MCP 保留原服务，不拆出工具转供。
      </p>
      <div v-if="missing.length" class="stack small info warn">
        <strong>以下版本已失效，请移除后在下方勾选新版本</strong>
        <div v-for="item in missing" :key="item.definition" class="row">
          <span class="grow">{{ oldName(item) }}</span><Btn
            class="ico"
            :tip="'移除 ' + oldName(item)"
            @click="toggle(item)"
            ><X
          /></Btn>
        </div>
      </div>
      <label class="search"
        ><Search /><input v-model="query" aria-label="搜索工具库" placeholder="搜索名称、用途或接口来源"
      /></label>
      <div v-if="visible.length" class="list" role="group" aria-label="选择服务工具">
        <label
          v-for="{ s, c, item, label, version, used } in visible"
          :key="s.id + '/' + c.id"
          class="entry row"
          :class="{ active: checked(item) }"
        >
          <input
            type="checkbox"
            :aria-label="'选择 ' + c.name"
            :checked="checked(item)"
            @change="toggle(item)"
          />
          <div class="grow">
            <strong>{{ label?.label || c.name }}</strong><small>
              · {{ label ? c.name + ' · ' : '' }}v{{ version }}</small
            >
            <p class="hint">{{ label?.purpose || c.desc }}</p>
            <small
              >{{ s.type === 'sample' ? '本地示例' : serviceName(s)
              }}{{ used.length ? ' · 同时用于 ' + used.join('、') : '' }}</small
            >
          </div>
          <span v-if="!refReady(team.services, item)" class="chip">待授权</span>
          <span class="chip" :class="{ 'danger-text': !c.readOnly }">{{
            c.readOnly ? '只读' : '可能写入'
          }}</span>
        </label>
      </div>
      <div class="empty" v-else>
        <Boxes />
        <p>{{ query ? '没有匹配的工具，请调整关键词。' : '先从一个业务接口创建工具，再加入此服务。' }}</p>
      </div>
      <p v-if="unavailable && !missing.length" class="info">
        {{ unavailable }} 个工具尚未启用或授权。可先创建服务，授权后才能绑定。
      </p>
      <p class="info warn" v-if="original && dirty">
        保存将发布 v{{ original.v + 1 }}。原版外部地址和授权会失效，内部 Agent
        不会自动获得新增工具。移除工具前需解除绑定。
      </p>
    </div>
    <template #footer
      ><button class="secondary" @click="exit">取消</button
      ><Btn class="primary" :why="why" @click="save">{{
        original ? '保存新版本' : '创建 MCP'
      }}</Btn></template
    >
  </Modal>
  <ToolBuilder v-if="builder" @close="builder = false" @done="created" />
  <Modal v-if="leaving" title="放弃服务修改？" :exit="() => (leaving = false)"
    ><p>服务配置还没有保存。单独创建的工具仍会留在工具库。</p>
    <template #footer
      ><button class="secondary" @click="leaving = false">继续编辑</button
      ><button class="primary" @click="emit('close')">放弃修改</button></template
    >
  </Modal>
</template>
<style scoped>
.search {
  width: 100%;
  max-width: none;
}
.list {
  border: 1px solid var(--line);
  border-radius: 11px;
  max-height: min(43dvh, 445px);
  overflow: auto;
}
.entry {
  cursor: pointer;
  padding: 14px 16px;
  gap: 14px;
}
.entry + .entry {
  border-top: 1px solid var(--line);
}
.entry.active {
  background: #f6f4ff;
}
.entry:hover {
  background: var(--muted);
}
.entry .grow {
  min-width: 0;
  overflow-wrap: anywhere;
}
.entry .chip {
  flex: none;
}
.entry input {
  flex: none;
}
.empty {
  padding: 20px;
  text-align: center;
  color: var(--soft);
}
</style>
