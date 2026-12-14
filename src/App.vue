<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, watchEffect } from 'vue'
import {
  Bot,
  House,
  MessagesSquare,
  ListChecks,
  Compass,
  NotebookPen,
  BookOpenText,
  ClipboardCheck,
  ShieldCheck,
  Gauge,
  Boxes,
  Cable,
  Cpu,
  UsersRound,
  ChartNoAxesColumn,
  BookOpen,
  ChevronsUpDown,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  Check,
  Plus,
  UserRoundPlus,
  ContactRound,
  Layers3,
  UserRound,
  LogIn,
  ChevronRight,
  LoaderCircle,
} from '@lucide/vue'
import { roles, liveOf } from '../shared/types'
import {
  current,
  page,
  active,
  go,
  ui,
  state,
  team,
  init,
  show,
  switchTeam,
  data,
  edit,
  gate,
  admin,
} from './studio'
import ImpactDialog from './components/ImpactDialog.vue'
import ImpactNotices from './components/ImpactNotices.vue'
import InboxBadge from './components/InboxBadge.vue'
const Home = defineAsyncComponent(() => import('./pages/Home.vue'))
import Access from './pages/Access.vue'
import Popover from './components/Popover.vue'
import Note from './components/Note.vue'
import Empty from './components/Empty.vue'
import Agents from './pages/Agents.vue'
import Editor from './pages/Editor.vue'
import Library from './pages/Library.vue'
import Manage from './pages/Manage.vue'
import Records from './pages/Records.vue'
import Chat from './components/Chat.vue'
import Overlays from './components/Overlays.vue'
import Releases from './components/Releases.vue'
import Connect from './components/Connect.vue'
import Checks from './components/Checks.vue'
const Workroom = defineAsyncComponent(() => import('./pages/Workroom.vue'))
const Tasks = defineAsyncComponent(() => import('./pages/Tasks.vue'))
const Knowledge = defineAsyncComponent(() => import('./pages/Knowledge.vue'))
const Prompts = defineAsyncComponent(() => import('./pages/Prompts.vue'))
const Catalog = defineAsyncComponent(() => import('./pages/Catalog.vue'))
const Reviews = defineAsyncComponent(() => import('./pages/Reviews.vue'))
const Usage = defineAsyncComponent(() => import('./pages/Usage.vue'))
const Connections = defineAsyncComponent(() => import('./pages/Connections.vue'))
const Directory = defineAsyncComponent(() => import('./pages/Directory.vue'))
const Platform = defineAsyncComponent(() => import('./pages/Platform.vue'))
const Business = defineAsyncComponent(() => import('./pages/Business.vue'))
const Gateway = defineAsyncComponent(() => import('./pages/Gateway.vue'))
const Logs = defineAsyncComponent(() => import('./pages/Logs.vue'))
const Quality = defineAsyncComponent(() => import('./pages/Quality.vue'))
const Employees = defineAsyncComponent(() => import('./pages/Employees.vue'))
const SkillForm = defineAsyncComponent(() => import('./components/SkillForm.vue'))
const nav = computed(() => [
  {
    title: '工作空间',
    items: [
      { key: 'home', label: '工作首页', icon: House },
      { key: 'agents', label: 'Agent 中心', icon: Bot },
      { key: 'staff', label: '数字员工', icon: ContactRound },
      { key: 'chat', label: '对话工作台', icon: MessagesSquare },
      { key: 'tasks', label: '任务中心', icon: ListChecks },
      { key: 'catalog', label: '资源广场', icon: Compass },
      ...(!edit.value && team.value.services.some((s) => s.knowledgeAccess && s.knowledgeAccess !== 'none')
        ? [{ key: 'knowledge', label: '知识库', icon: BookOpenText }]
        : []),
    ],
  },
  ...(edit.value
    ? [
        {
          title: '资源',
          items: [
            { key: 'prompts', label: '角色提示词', icon: NotebookPen },
            { key: 'skills', label: 'Skills 中心', icon: Boxes },
            { key: 'mcp', label: 'MCP 服务', icon: Cable },
            { key: 'gateway', label: 'MCP 对外开放', icon: Layers3 },
            { key: 'knowledge', label: '知识库', icon: BookOpenText },
          ],
        },
      ]
    : []),
  {
    title: '管理',
    items: [
      ...(edit.value ? [{ key: 'reviews', label: '审核中心', icon: ClipboardCheck }] : []),
      { key: 'quality', label: '回答质量', icon: ClipboardCheck },
      { key: 'business', label: admin.value ? '业务权限与回执' : '业务回执', icon: ShieldCheck },
      { key: 'runs', label: '运行记录', icon: ChartNoAxesColumn },
      { key: 'logs', label: '日志中心', icon: ListChecks },
      { key: 'usage', label: '用量与预算', icon: Gauge },
      ...(edit.value ? [{ key: 'models', label: '模型与连接', icon: Cpu }] : []),
      { key: 'team', label: '团队与权限', icon: UsersRound },
    ],
  },
])
const navKey = computed(
  () =>
    (
      ({ directory: 'agents', changes: 'runs', connections: 'models', use: 'chat' }) as Record<string, string>
    )[page.value] || page.value,
)
const badge = computed(
  () =>
    (state.value.badge?.reviews || 0) +
    (state.value.badge?.tasks || 0) +
    (state.value.badge?.contributions || 0),
)
const editing = computed(
  () => page.value === 'edit' && edit.value && (active.value || current.value.split('/')[1] === 'new'),
)
function toggle() {
  ui.compact = !ui.compact
  localStorage.miraCompact = String(ui.compact)
}
watchEffect(() => {
  if (!data.value) {
    document.title = 'Mira Studio'
    return
  }
  const title =
    nav.value.flatMap((g) => g.items).find((i) => i.key === page.value)?.label ||
    (
      { directory: '协作目录', connections: '连接管理', changes: '变更日志', platform: '平台管理' } as Record<
        string,
        string
      >
    )[page.value] ||
    (editing.value ? '编辑 Agent' : active.value?.draft.name || '工作空间')
  document.title = title + ' · Mira Studio'
})
onMounted(init)
function returnHome() {
  go('home', true)
  init()
}
</script>
<template>
  <div v-if="ui.fatal" class="center-screen">
    <Empty title="工作空间暂时无法打开" :detail="ui.fatal"
      ><button class="primary" @click="returnHome">返回工作空间</button></Empty
    >
  </div>
  <Access v-else-if="gate" :key="gate" />
  <div v-else-if="!data" class="center-screen"><LoaderCircle class="spin" color="var(--purple)" /></div>
  <template v-else>
    <Editor v-if="editing" :key="team.id + ui.editorKey" />
    <div v-else class="app" :class="{ compact: ui.compact, mobileOpen: ui.mobile }">
      <div v-if="ui.mobile" class="shade" @click="ui.mobile = false" />
      <aside>
        <div class="brand-row">
          <button class="brand" aria-label="Mira Studio 首页" @click="go('home')">
            <img src="/mira.svg" alt="" /><span>Mira <b>Studio</b></span>
          </button>
          <Btn class="ico side-toggle" @click="toggle" :tip="ui.compact ? '展开侧边栏' : '收起侧边栏'"
            ><component :is="ui.compact ? PanelLeftOpen : PanelLeftClose"
          /></Btn>
        </div>
        <Popover :width="232" align="left">
          <template #trigger
            ><button class="team-switch" aria-label="切换团队" :title="team.name">
              <span class="team-icon"><Layers3 :size="17" /></span
              ><span class="ellipsis">{{ team.name }}</span
              ><ChevronsUpDown :size="15" /></button
          ></template>
          <div class="pop-label">切换团队</div>
          <button v-for="t in state.me.teams" :key="t.id" @click="switchTeam(t.id)">
            <Layers3 /><span class="ellipsis">{{ t.name }}</span
            ><Check class="push purple" v-if="t.id === team.id" />
          </button>
          <hr />
          <button @click="show('newTeam')"><Plus />创建团队</button
          ><button @click="show('join')"><UserRoundPlus />加入团队</button>
        </Popover>
        <nav>
          <section v-for="group in nav" :key="group.title">
            <h4>{{ group.title }}</h4>
            <button
              v-for="item in group.items"
              :key="item.key"
              :title="ui.compact ? item.label : ''"
              :aria-label="item.label"
              :class="{ current: navKey === item.key }"
              @click="go(item.key)"
            >
              <component :is="item.icon" /><span>{{ item.label }}</span
              ><InboxBadge v-if="item.key === 'home'" /><span
                v-if="item.key === 'staff' && state.badge?.staff"
                class="badge"
                >{{ state.badge.staff }}</span
              ><span v-if="item.key === 'reviews' && badge" class="badge">{{ badge }}</span>
            </button>
          </section>
        </nav>
        <div class="side-bottom">
          <ImpactNotices :key="team.id" />
          <button class="help-link" @click="show('guide')" title="使用指南">
            <BookOpen /><span>使用指南</span>
          </button>
          <hr />
          <Popover :width="205" align="left">
            <template #trigger
              ><button class="user" aria-label="账号设置">
                <span class="profile-art"><UserRound /></span>
                <div>
                  <strong class="ellipsis">{{ state.me.name }}</strong><small
                    >{{ roles[state.role] }}{{ state.me.login ? '' : ' · 未绑定账号' }}</small
                  >
                </div>
                <ChevronsUpDown :size="16" /></button
            ></template>
            <button @click="show('profile')"><UserRound />个人资料与登录设置</button>
            <button v-if="state.me.operator" @click="go('platform')"><Layers3 />平台管理</button>
            <button @click="show('login')"><LogIn />切换账号</button>
            <button v-if="state.me.login" @click="show('logout')">退出当前账号</button>
          </Popover>
        </div>
      </aside>
      <div class="canvas">
        <div class="mobilebar">
          <button class="ico" aria-label="展开菜单" @click="ui.mobile = true"><Menu /></button
          ><img src="/mira.svg" width="25" alt="" /><strong>Mira Studio</strong
          ><span class="push ellipsis">{{ team.name }}</span>
        </div>
        <main :key="[team.id, state.me.id, state.role, !!state.me.operator, current].join('/')">
          <Home v-if="page === 'home'" />
          <Agents v-else-if="page === 'agents'" />
          <Employees v-else-if="page === 'staff'" />
          <Workroom v-else-if="page === 'chat'" />
          <Tasks v-else-if="page === 'tasks'" />
          <Directory v-else-if="page === 'directory'" />
          <Knowledge v-else-if="page === 'knowledge'" />
          <Prompts v-else-if="edit && page === 'prompts'" />
          <Reviews v-else-if="edit && page === 'reviews'" />
          <Catalog v-else-if="page === 'catalog'" />
          <Gateway v-else-if="edit && page === 'gateway'" />
          <Logs v-else-if="page === 'logs'" />
          <Business v-else-if="page === 'business'" />
          <Quality v-else-if="page === 'quality'" />
          <Usage v-else-if="page === 'usage'" />
          <Platform v-else-if="state.me.operator && page === 'platform'" />
          <Connections
            v-else-if="state.me.operator && page === 'connections' && (admin || current.split('/')[1])"
          />
          <Library v-else-if="edit && ['skills', 'mcp'].includes(page)" />
          <Manage v-else-if="page === 'team' || (edit && page === 'models')" />
          <Records v-else-if="page === 'runs' || (edit && page === 'changes')" />
          <section class="standalone" v-else-if="page === 'use' && active?.live">
            <div class="line row">
              <button class="text-btn" @click="go('agents')">Agent 中心</button
              ><ChevronRight :size="16" /><span class="ellipsis">{{ liveOf(active)?.config.name }}</span>
            </div>
            <Chat :agent="active" mode="live" />
          </section>
          <Empty v-else title="页面不可用" detail="请确认你拥有访问权限，或检查 Agent 是否已下架。"
            ><button class="primary" @click="go('agents')">返回 Agent 中心</button></Empty
          >
        </main>
      </div>
    </div>
    <ImpactDialog />
    <template v-if="ui.dialog">
      <Releases v-if="['history', 'publish', 'rollback'].includes(ui.dialog)" :key="ui.dialog" />
      <SkillForm v-else-if="ui.dialog === 'skill'" />
      <Connect v-else-if="ui.dialog === 'connect'" :key="ui.payload?.id" />
      <Checks v-else-if="ui.dialog === 'checks'" />
      <Overlays v-else :key="ui.dialog" />
    </template>
  </template>
  <Note v-if="!ui.dialog && !ui.modalCount" />
</template>
