<script setup lang="ts">
import { selectedMcp, removeChoice } from '@mira/domain/mcp-bindings'
import { computed, ref, watch } from 'vue'
import { Plus, Boxes, Cable, X, Network } from '@lucide/vue'
import { liveOf, last, skillVersion } from '@mira/domain/types'
import type { AgentConfig, AgentDirectory, Link } from '@mira/contracts/agents'

import { active } from '../../../../../../../router/navigation'
import { team } from '../../../../../../../composables/useSession'
import { show, toast } from '../../../../../../../composables/useUi'
import { clone } from '../../../../../../../utils/clone'
import {
  canBind,
  canSkill,
  postOnly,
  scopeLabel,
  skillTargets,
} from '../../../../../../resources/skills/public'
import Avatar from '../../../../../../../components/Avatar/index.vue'
import Modal from '../../../../../../../components/Modal/index.vue'
import { online } from '../../../../permission'
import LibraryBinding from '../LibraryBinding/index.vue'
import ToolPicker from '../ToolPicker/index.vue'

import BindingSection from '../BindingSection/index.vue'
const { config, issue } = defineProps<{ config: AgentConfig; issue?: string }>()
const titles = { skills: '添加技能', mcp: '选择 MCP 服务与工具', peers: '选择协作 Agent' }
const choice = ref<keyof typeof titles | ''>('')
const filter = ref('')
watch(choice, () => (filter.value = ''))
function matches(...values: (string | undefined)[]) {
  const key = filter.value.trim().toLowerCase()
  return !key || values.some((v) => v?.toLowerCase().includes(key))
}
function setLookup(link: Link, event: Event) {
  if ((event.target as HTMLInputElement).checked) link.requireLookup = true
  else delete link.requireLookup
}
const mode = computed(() => config.execution || 'answer')
const skills = computed(() =>
  config.skills.map((link) => ({ link, s: team.value.skills.find((s) => s.id === link.id) })),
)
const availableSkills = computed(() =>
  team.value.skills
    .filter((s) => canBind(s, active.value?.id))
    .map((s) => {
      const bound = config.skills.find((link) => link.id === s.id)
      return { s, bound, v: bound?.v ?? last(s.versions).v }
    }),
)
const services = computed(() => selectedMcp(team.value, config))
const pendingMcp = ref<AgentConfig>()
function chooseMcp() {
  pendingMcp.value = clone(config)
  choice.value = 'mcp'
}
function confirm() {
  if (choice.value === 'mcp' && pendingMcp.value) config.services = pendingMcp.value.services
  choice.value = ''
}
function toggleSkill(id: string, v: number) {
  const index = config.skills.findIndex((s) => s.id === id)
  if (index !== -1) config.skills.splice(index, 1)
  else config.skills.push({ id, v })
}
function removeService(group: (typeof services.value)[number]) {
  for (const item of group.items) removeChoice(config, item.source, item.cap)
}
function addSkill() {
  choice.value = ''
  show('skill', {
    agentId: active.value?.id,
    after: (id: string) => {
      const option = availableSkills.value.find(({ s }) => s.id === id)
      if (option && !option.bound) toggleSkill(id, option.v)
    },
  })
}
const peers = computed<AgentDirectory[]>(() => [
  ...online.value
    .filter((a) => a.id !== active.value?.id)
    .map((a) => {
      const r = liveOf(a)!
      return {
        id: a.id,
        name: r.config.name,
        description: r.config.description,
        external: false,
        v: r.v,
        icon: r.config.icon,
        skills: [],
      }
    }),
  ...(team.value.directory || []),
])
const collaborators = computed(() => {
  const byId = new Map(peers.value.map((p) => [p.id, p]))
  return (config.links || []).map((link) => ({ link, peer: byId.get(link.id) }))
})
const matchingSkills = computed(() =>
  availableSkills.value.filter(({ s, v }) =>
    matches(s.name, s.slug, canSkill(s, 'read') ? skillVersion(s, v)?.description : undefined),
  ),
)
const matchingPeers = computed(() => peers.value.filter((p) => matches(p.name, p.description)))
function togglePeer(item: AgentDirectory, event: Event) {
  config.links ??= []
  const index = config.links.findIndex((l) => l.id === item.id)
  if (index >= 0) config.links.splice(index, 1)
  else {
    if (config.links.length >= 2) {
      const checkbox = event.currentTarget as HTMLInputElement
      checkbox.checked = false
      toast('已选两位协作者，请先取消一位再添加', true)
      return
    }
    config.links.push({
      id: item.id,
      v: item.v,
      brief: '根据你的职责处理当前问题，给出可以核实的结论和依据。',
    })
  }
}
</script>
<template>
  <BindingSection
    title="Skills"
    action="添加技能"
    empty="复用团队的工作方法、写作规范和任务模板。"
    :has-items="!!skills.length"
    @pick="choice = 'skills'"
  >
    <template #icon><Boxes class="purple" :size="19" /></template>
    <div v-for="{ link, s } in skills" :key="link.id" class="bound row">
      <div class="grow">
        {{ s?.name || '无权访问' }} <small v-if="!s?.enabled" class="danger-text">不可用</small>
        <p class="hint" v-if="s?.scope === 'restricted'">{{ skillTargets(s) }}</p>
        <p class="hint" v-if="s && canSkill(s, 'read')">{{ skillVersion(s, link.v)?.description }}</p>
        <p class="hint" v-if="s && !canSkill(s, 'bind')">无绑定权，无法切换版本或试跑</p>
      </div>
      <select
        :aria-label="'选择技能版本 ' + s.name"
        v-if="s && canBind(s, active?.id)"
        v-model.number="link.v"
      >
        <option v-for="v of s.versions" :key="v.v" :value="v.v">
          v{{ v.v }}{{ last(s.versions) === v ? ' 最新' : '' }}
        </option>
      </select>
      <small v-else>v{{ link.v }}</small>
      <Btn class="ico" tip="移除技能" @click="toggleSkill(link.id, link.v)"><X /></Btn>
    </div>
    <p v-if="skills.some(({ s }) => s?.employeeIds?.length)" class="hint">{{ postOnly }}</p>
    <p v-if="issue" class="info warn">{{ issue }}</p>
  </BindingSection>
  <LibraryBinding :config="config" />
  <BindingSection
    title="MCP 服务"
    action="选择 MCP"
    :hint="config.requireLookup ? '与知识库至少选一项' : ''"
    :empty="
      config.requireLookup
        ? '可选择只读工具作为本轮查询依据。写入操作和静态资源不能替代查询。'
        : '按需读取资料或调用外部操作。没有服务也能试跑。'
    "
    :has-items="!!services.length"
    @pick="chooseMcp"
  >
    <template #icon><Cable class="purple" :size="19" /></template>
    <div class="bound row" v-for="group of services" :key="group.id">
      <div class="grow">
        {{ group.name }} <small>· {{ group.items.length }} 项</small>
        <p class="hint">{{ group.items.map((i) => i.label).join('、') }}</p>
        <p v-for="item in group.items.filter((i) => i.issue)" :key="item.cap" class="hint danger-text">
          {{ item.label }} · {{ item.issue }}
        </p>
      </div>
      <button class="text-btn" @click="chooseMcp">配置</button>
      <Btn class="ico" tip="移除服务" @click="removeService(group)"><X /></Btn>
    </div>
  </BindingSection>
  <BindingSection
    title="协作 Agent"
    action="选择协作者"
    empty="可让已发布的助手先处理子任务，再由当前 Agent 汇总。"
    :has-items="!!collaborators.length"
    @pick="choice = 'peers'"
  >
    <template #icon><Network class="purple" :size="19" /></template>
    <div class="bound stack small" v-for="({ link: l, peer }, i) of collaborators" :key="l.id">
      <div class="row">
        <Avatar :icon="peer?.icon" :size="28" /><strong class="grow ellipsis">{{
          peer?.name || '协作助手已不可用'
        }}</strong>
        <small v-if="peer?.external">外部 A2A</small><small v-else>v{{ l.v }}</small>
        <button class="text-btn" v-if="peer && peer?.v !== l.v" @click="l.v = peer.v">更新绑定</button>
        <Btn class="ico" tip="移除协作者" @click="config.links?.splice(i, 1)"><X /></Btn>
      </div>
      <label class="field"
        ><span>分工说明</span><textarea v-model="l.brief" maxlength="320" rows="2" />
      </label>
      <template v-if="peer && !peer.external">
        <label class="row">
          <input type="checkbox" :checked="!!l.requireLookup" @change="setLookup(l, $event)" />
          要求该协作者独立查询后再给意见
        </label>
        <p v-if="l.requireLookup" class="hint">
          协作者须命中知识库，或在允许分步办理时自行调用只读工具。只有手动工具的协作者无法独立查询。{{
            mode === 'flow' ? '缺少结果会中止本次办理。' : '缺少结果时将跳过这份意见。'
          }}
        </p>
      </template>
      <label v-if="mode === 'flow'" class="row">
        <input type="checkbox" v-model="l.review" />正式办理时，须另一人确认这份协作意见后继续
      </label>
    </div>
    <p v-if="config.links?.length" class="hint">
      {{
        mode === 'auto' ? '按需转交必要输入与分工。' : '按顺序转交本轮问题和分工说明。'
      }}附件和手动工具结果不会随问题转交。协作者须自行查询，使用的知识库和 MCP 操作要同时获双方授权。
    </p>
  </BindingSection>
  <Modal
    v-if="choice"
    :width="choice === 'mcp' ? 760 : 610"
    :title="titles[choice]"
    :exit="() => (choice = '')"
  >
    <div v-if="choice === 'peers'" class="stack small">
      <p class="info">
        选择至多两个已发布的助手。{{
          mode === 'auto' ? '按需发送子任务内容' : '会发送本轮原始问题'
        }}，请确认接收方可以处理这些内容。
      </p>
      <input
        type="search"
        v-model="filter"
        aria-label="搜索协作 Agent"
        placeholder="按名称或用途搜索协作者"
      />
      <p class="hint" v-if="peers.length && !matchingPeers.length">没有匹配的协作者，请调整搜索词。</p>
      <label
        class="pick-item"
        v-for="p of matchingPeers"
        :key="p.id"
        :class="{ on: config.links?.some((l) => l.id === p.id) }"
      >
        <input
          type="checkbox"
          :checked="config.links?.some((l) => l.id === p.id)"
          @change="togglePeer(p, $event)"
        />
        <Avatar :icon="p.icon" :size="32" />
        <div class="grow">
          <strong>{{ p.name }}</strong>
          <p class="hint">{{ p.description || '无说明' }}</p>
        </div>
        <small>{{ p.external ? '外部 A2A' : 'v' + p.v }}</small>
      </label>
      <p v-if="!peers.length" class="hint">
        暂时没有其他可用助手。可先发布团队 Agent，或在模型与连接中登记 A2A 服务。
      </p>
    </div>
    <div class="stack small" v-if="choice === 'skills'">
      <p class="muted">仅列出你可为此 Agent 绑定的技能。新绑定使用最新版，之后需手动切换版本。</p>
      <p v-if="!active" class="hint">请先保存草稿，再添加指定此 Agent 的专属技能。</p>
      <p v-if="!availableSkills.length" class="info">暂无可选技能，可联系负责人授权或创建技能。</p>
      <input
        type="search"
        v-if="availableSkills.length"
        v-model="filter"
        aria-label="搜索可绑定的 Skill"
        placeholder="按名称、标识或用途搜索"
      />
      <p class="hint" v-if="availableSkills.length && !matchingSkills.length">
        没有匹配的技能，请调整搜索词。
      </p>
      <template v-for="{ s, bound, v } in matchingSkills" :key="s.id">
        <label class="pick-item" :class="{ on: bound }">
          <input type="checkbox" :checked="!!bound" @change="toggleSkill(s.id, v)" />
          <div class="grow">
            <strong>{{ s.name }}</strong>
            <p class="hint">{{ scopeLabel(s) }} · v{{ v }}</p>
            <p v-if="s.scope === 'restricted'" class="hint">{{ skillTargets(s) }}</p>
            <p v-if="canSkill(s, 'read')" class="hint">{{ skillVersion(s, v)?.description }}</p>
            <p v-else class="hint">已获绑定权，正文和附件不可见</p>
          </div>
        </label>
      </template>
      <button class="text-btn add-inline" @click="addSkill"><Plus />创建并添加 Skill</button>
    </div>
    <ToolPicker v-if="choice === 'mcp' && pendingMcp" :config="pendingMcp" />
    <template #footer
      ><button class="secondary" v-if="choice === 'mcp'" @click="choice = ''">取消</button
      ><button class="primary" @click="confirm">完成</button></template
    >
  </Modal>
</template>
<style scoped>
.bound {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 11px 12px;
  overflow-wrap: anywhere;
}
.bound select {
  width: auto;
  max-width: 100px;
  font-size: 12px;
  padding-block: 0;
  padding-left: 8px;
  height: 31px;
}
.add-inline {
  padding: 12px 0;
}
</style>
