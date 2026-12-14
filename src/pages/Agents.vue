<script setup lang="ts">
import { ref, computed } from 'vue'
import {
  Search,
  Network,
  MessagesSquare,
  Plus,
  LayoutGrid,
  List,
  ArrowDownWideNarrow,
  MoreHorizontal,
  Check,
  SquarePen,
  Copy,
  History,
  Send,
  Link2,
  CircleSlash,
  Trash2,
  Play,
  UserRoundCheck,
  Boxes,
  Cable,
  X,
  Clock3,
  ChevronDown,
  Bot,
} from '@lucide/vue'
import { liveOf, statusOf, formatVersion, same, type Agent } from '../../shared/types'
import {
  team,
  edit,
  admin,
  publish,
  ui,
  state,
  act,
  ago,
  dateTime,
  show,
  go,
  modelName,
  confirmAction,
  duplicate,
  intoClipboard,
  publishedLink,
  close,
} from '../studio'
import { openChat, canUseAgent } from '../web'
import { needsReview } from '../skillAccess'
import Popover from '../components/Popover.vue'
import Avatar from '../components/Avatar.vue'
import Empty from '../components/Empty.vue'
const keyword = ref(''),
  tab = ref('全部'),
  sort = ref('最近更新')
const tabs = computed(() =>
  edit.value
    ? [
        '全部',
        '已发布',
        '草稿',
        ...(team.value.agents.some((a) => statusOf(a) === '已下架') ? ['已下架'] : []),
      ]
    : ['全部'],
)
const count = (t: string) => team.value.agents.filter((a) => t === '全部' || statusOf(a) === t).length
const agents = computed(() => {
  const list = team.value.agents.filter(
    (a) =>
      (tab.value === '全部' || statusOf(a) === tab.value) &&
      (a.draft.name + ' ' + a.draft.description).toLowerCase().includes(keyword.value.trim().toLowerCase()),
  )
  return list.sort((a, b) =>
    sort.value === '按名称排序'
      ? a.draft.name.localeCompare(b.draft.name, 'zh-CN')
      : sort.value === '最近创建'
        ? b.created - a.created
        : b.updated - a.updated,
  )
})
function trial(a: Agent) {
  if (canUseAgent(a) && team.value.approveTasks) return openChat(a.id)
  show('trial', { id: a.id, mode: canUseAgent(a) ? 'live' : 'draft' })
}
function open(a: Agent) {
  if (edit.value) go('edit/' + a.id)
  else openChat(a.id)
}
function toggleLayout(layout: string) {
  ui.layout = layout
  localStorage.miraLayout = layout
}
function remove(a: Agent) {
  const offline = !!a.live
  confirmAction(
    offline ? '下架 Agent？' : '删除草稿？',
    offline
      ? '下架后将停止提供服务，已发布的版本仍会保留。'
      : '将删除「' + a.draft.name + '」的未发布草稿，删除后无法恢复。',
    async () => {
      if (
        await act(
          { op: offline ? 'agent.offline' : 'agent.delete', id: a.id, rev: a.rev },
          offline ? '已下架' : '已删除草稿',
        )
      ) {
        if (!count(tab.value)) tab.value = '全部'
        close()
      }
    },
    offline ? '确认下架' : '删除',
    true,
  )
}
function createAgent() {
  ui.copy = null
  go('edit/new')
}
function clearFilters() {
  keyword.value = ''
  tab.value = '全部'
}
</script>
<template>
  <header class="page-head">
    <div>
      <h1>Agent 中心</h1>
      <p>{{ edit ? '创建、配置和发布团队的 AI 助手' : '使用团队为你发布的 AI 助手' }}</p>
    </div>
    <div class="row wrap agent-actions">
      <button class="secondary" @click="go('directory')"><Network />协作目录</button
      ><button class="primary" @click="createAgent" v-if="edit"><Plus />创建 Agent</button>
    </div>
  </header>
  <div class="tool-row">
    <div class="tabs" role="tablist">
      <button
        v-for="t in tabs"
        :key="t"
        role="tab"
        :aria-selected="tab === t"
        @click="tab = t"
        :class="{ active: tab === t }"
      >
        {{ t }}<span>{{ count(t) }}</span>
      </button>
    </div>
    <div class="row filters">
      <label class="search"
        ><Search /><input v-model="keyword" placeholder="搜索 Agent" aria-label="搜索 Agent" /><button
          class="ico"
          v-if="keyword"
          @click="keyword = ''"
          aria-label="清除搜索"
        >
          <X /></button
      ></label>
      <Popover>
        <template #trigger
          ><button class="secondary sort-btn" aria-label="排序方式">
            <ArrowDownWideNarrow /><span>{{ sort }}</span
            ><ChevronDown class="down" /></button
        ></template>
        <button v-for="s in ['最近更新', '最近创建', '按名称排序']" @click="sort = s">
          {{ s }}<Check class="push purple" v-if="sort === s" />
        </button>
      </Popover>
      <div class="switcher">
        <Btn
          v-for="m in ['grid', 'list']"
          :class="{ selected: ui.layout === m }"
          @click="toggleLayout(m)"
          :tip="m === 'grid' ? '卡片视图' : '列表视图'"
          ><component :is="m === 'grid' ? LayoutGrid : List"
        /></Btn>
      </div>
    </div>
  </div>
  <section
    :class="ui.layout === 'grid' ? 'agent-grid' : 'agent-list'"
    v-if="agents.length"
    aria-label="Agent 列表"
  >
    <article v-for="a in agents" :key="a.id" class="agent-card" @click="open(a)">
      <div class="agent-card-heading">
        <Avatar :icon="a.draft.icon" :size="52" />
        <div class="name-block">
          <h3>
            <button :title="a.draft.name" class="ellipsis" @click.stop="open(a)">{{ a.draft.name }}</button>
          </h3>
          <div class="card-state">
            <span class="state-dot" :class="{ live: !!a.live, off: !a.live && !!a.releases.length }">{{
              statusOf(a)
            }}</span>
            <template v-if="a.live"
              ><i />{{ formatVersion(a.live)
              }}<span class="draft-note" v-if="edit && !same(liveOf(a)?.config, a.draft)"
                >有改动</span
              ></template
            >
          </div>
        </div>
      </div>
      <div v-if="edit" class="card-menu" @click.stop>
        <Popover>
          <template #trigger
            ><button class="ico" :aria-label="a.draft.name + ' 更多操作'"><MoreHorizontal /></button
          ></template>
          <button @click="open(a)"><SquarePen />编辑配置</button>
          <button @click="duplicate(a)"><Copy />创建副本</button>
          <button v-if="canUseAgent(a)" @click="openChat(a.id)"><MessagesSquare />打开对话</button>
          <button @click="show('publish', { id: a.id })">
            <Send />{{ needsReview(a.draft) ? '提交审核' : '发布版本' }}
          </button>
          <button @click="show('history', { id: a.id })"><History />版本记录</button>
          <button v-if="a.live" @click="intoClipboard(publishedLink(a))"><Link2 />复制使用链接</button>
          <button v-if="admin" @click="show('transfer', { id: a.id })"><UserRoundCheck />移交负责人</button>
          <template v-if="(a.live && publish) || (!a.releases.length && (a.owner === state.me.id || admin))">
            <hr />
            <button class="danger-text" @click="remove(a)">
              <component :is="a.live ? CircleSlash : Trash2" />{{ a.live ? '下架' : '删除草稿' }}
            </button>
          </template>
        </Popover>
      </div>
      <p class="agent-desc" :title="a.draft.description">{{ a.draft.description || '暂无描述' }}</p>
      <div class="chips">
        <span class="chip model-chip"
          ><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
            <path
              d="m12 1 4 6 7 .3-3.4 6.2 3.2 6.3-7-.1L12 24l-4-5-7-.1 3.5-6L1 6.6l7 .2L12 1Zm-.1 5.1L10 9.4H5.7l2.1 3.5-2.2 3.5H10l2 3.4 2-3.1h4l-1.8-3.3 2-3.5h-4.1L12 6.1Z"
            /></svg
          >{{ modelName(a.draft.model) }}</span
        >
        <span class="chip" v-if="a.draft.skills.length"
          ><Boxes />{{ a.draft.skills.length }} {{ a.draft.skills.length > 1 ? 'Skills' : 'Skill' }}</span
        >
        <span class="chip" v-if="a.draft.services.length"><Cable />{{ a.draft.services.length }} MCP</span>
      </div>
      <div class="agent-foot">
        <span class="time" :title="dateTime(a.updated)"><Clock3 />{{ ago(a.updated) }}更新</span>
        <div class="row foot-ops">
          <Btn v-if="edit && canUseAgent(a)" class="ico" tip="在工作台对话" @click.stop="openChat(a.id)"
            ><MessagesSquare :size="15"
          /></Btn>
          <button
            v-if="edit"
            class="play"
            @click.stop="trial(a)"
            :aria-label="(canUseAgent(a) ? '试用' : '试跑') + a.draft.name"
          >
            <Play :size="14" />{{ canUseAgent(a) ? '试用' : '试跑' }}
          </button>
          <button v-else class="play" @click.stop="openChat(a.id)"><MessagesSquare :size="14" />对话</button>
        </div>
      </div>
    </article>
  </section>
  <Empty
    v-else-if="keyword || tab !== '全部'"
    title="没有符合条件的 Agent"
    detail="换个关键词或筛选条件再试试。"
    ><button class="secondary" @click="clearFilters">清除筛选</button></Empty
  >
  <Empty
    v-else
    :title="edit ? '创建团队的第一个 Agent' : '暂无可用 Agent'"
    :detail="edit ? '先写下角色提示词，Skills 和 MCP 可以稍后再加。' : '请联系团队发布人向你开放使用权限。'"
    ><button v-if="edit" class="primary" @click="go('edit/new')"><Plus />创建 Agent</button></Empty
  >
  <p class="sample-note" v-if="team.agents.some((a) => a.sample) && edit">
    <Bot :size="15" />初始助手为可编辑的示例，试跑使用实际模型。<button
      class="text-btn"
      @click="show('guide')"
    >
      查看指南
    </button>
  </p>
</template>
