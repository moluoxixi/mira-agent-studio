<script setup lang="ts">
import { computed, onMounted, watchEffect } from 'vue'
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
  Server,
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
import { roles, liveOf } from '@mira/domain/types'
import {
  current,
  api,
  attempt,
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
import ImpactDialog from '../features/governance/components/ImpactDialog.vue'
import ImpactNotices from '../features/governance/components/ImpactNotices.vue'
import InboxBadge from '../features/inbox/components/InboxBadge.vue'
import Access from '../features/identity/pages/Access.vue'
import Popover from '../shared/ui/Popover.vue'
import Note from '../shared/ui/Note.vue'
import Empty from '../shared/ui/Empty.vue'
import { lazyView } from '../shared/ui/lazy-view'
const Overlays = lazyView(() => import('./Overlays.vue'), 'dialog')
const Home = lazyView(() => import('../features/home/pages/Home.vue'))
const Agents = lazyView(() => import('../features/agents/pages/Agents.vue'))
const Editor = lazyView(() => import('../features/agents/pages/Editor.vue'))
const Services = lazyView(() => import('../features/mcp/pages/Services.vue'))
const Skills = lazyView(() => import('../features/skills/pages/Skills.vue'))
const Environments = lazyView(() => import('../features/platform/pages/Environments.vue'))
const Models = lazyView(() => import('../features/models/pages/Models.vue'))
const Team = lazyView(() => import('../features/teams/pages/Team.vue'))
const Records = lazyView(() => import('../features/logs/pages/Records.vue'))
const Chat = lazyView(() => import('../features/workroom/components/Chat.vue'))
const Releases = lazyView(() => import('../features/agents/components/Releases.vue'), 'dialog')
const Connect = lazyView(() => import('../features/mcp/components/Connect.vue'), 'dialog')
const Checks = lazyView(() => import('../features/agents/components/Checks.vue'), 'dialog')
const Workroom = lazyView(() => import('../features/workroom/pages/Workroom.vue'))
const Tasks = lazyView(() => import('../features/tasks/pages/Tasks.vue'))
const Knowledge = lazyView(() => import('../features/knowledge/pages/Knowledge.vue'))
const Prompts = lazyView(() => import('../features/catalog/pages/Prompts.vue'))
const Catalog = lazyView(() => import('../features/catalog/pages/Catalog.vue'))
const Reviews = lazyView(() => import('../features/quality/pages/Reviews.vue'))
const Usage = lazyView(() => import('../features/billing/pages/Usage.vue'))
const Connections = lazyView(() => import('../features/connections/pages/Connections.vue'))
const Directory = lazyView(() => import('../features/connections/pages/Directory.vue'))
const Platform = lazyView(() => import('../features/platform/pages/Platform.vue'))
const Business = lazyView(() => import('../features/operations/pages/Business.vue'))
const Gateway = lazyView(() => import('../features/gateway/pages/Gateway.vue'))
const Logs = lazyView(() => import('../features/logs/pages/Logs.vue'))
const Quality = lazyView(() => import('../features/quality/pages/Quality.vue'))
const Employees = lazyView(() => import('../features/staff/pages/Employees.vue'))
const SkillForm = lazyView(() => import('../features/skills/components/SkillForm.vue'), 'dialog')
const ExecutionApprovals = lazyView(() => import('../features/operations/pages/ExecutionApprovals.vue'))
const RuntimeCatalog = lazyView(() => import('../features/platform/pages/RuntimeCatalog.vue'))
const AuthorizedBusiness = lazyView(() => import('../features/operations/pages/AuthorizedBusiness.vue'))
const PolicyAdmin = lazyView(() => import('../features/gateway/pages/PolicyAdmin.vue'))
const PlatformChat = lazyView(() => import('../features/workroom/pages/PlatformChat.vue'))
const access = computed(() => data.value?.authorization)
const canRead = computed(() => !!access.value?.actions.includes('platform.read'))
async function signOut() {
  await attempt(async () => {
    await api('logout')
    localStorage.removeItem('miraTeam')
    data.value = undefined
    go('home', true)
    await init()
  })
}
const nav = computed(() =>
  access.value
    ? [
        {
          title: '工作空间',
          items: [
            { key: 'home', label: '工作首页', icon: House },
            ...(canRead.value ? [{ key: 'chat', label: '对话工作台', icon: MessagesSquare }] : []),
            { key: 'tasks', label: '任务中心', icon: ListChecks },
            ...(access.value.approve ? [{ key: 'reviews', label: '执行审批', icon: ClipboardCheck }] : []),
            { key: 'business', label: '业务回执', icon: ShieldCheck },
            ...(canRead.value ? [{ key: 'knowledge', label: '知识库', icon: BookOpenText }] : []),
          ],
        },
        ...(access.value.admin || access.value.configure
          ? [
              {
                title: '管理',
                items: [
                  ...(access.value.configure
                    ? [
                        { key: 'agents', label: 'Agent 中心', icon: Bot },
                        { key: 'environments', label: '运行环境', icon: Server },
                      ]
                    : []),
                  ...(access.value.admin ? [{ key: 'gateway', label: 'MCP 授权', icon: Cable }] : []),
                ],
              },
            ]
          : []),
      ]
    : [
        {
          title: '工作空间',
          items: [
            { key: 'home', label: '工作首页', icon: House },
            { key: 'agents', label: 'Agent 中心', icon: Bot },
            { key: 'staff', label: '数字员工', icon: ContactRound },
            { key: 'chat', label: '对话工作台', icon: MessagesSquare },
            { key: 'tasks', label: '任务中心', icon: ListChecks },
            { key: 'catalog', label: '资源广场', icon: Compass },
            ...(!edit.value &&
            (state.value.enterprise?.enabled ||
              team.value.services.some((s) => s.knowledgeAccess && s.knowledgeAccess !== 'none'))
              ? [{ key: 'knowledge', label: '知识库', icon: BookOpenText }]
              : []),
          ],
        },
        ...(edit.value
          ? [
              {
                title: '资源',
                items: [
                  { key: 'prompts', label: 'Soul 角色库', icon: NotebookPen },
                  { key: 'skills', label: 'Skills 中心', icon: Boxes },
                  { key: 'mcp', label: 'MCP 服务', icon: Cable },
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
            ...(edit.value && state.value.gatewayLab
              ? [{ key: 'gateway', label: 'MCP 网关联测', icon: Layers3 }]
              : []),
            { key: 'runs', label: '运行记录', icon: ChartNoAxesColumn },
            { key: 'logs', label: '日志中心', icon: ListChecks },
            { key: 'usage', label: '用量与预算', icon: Gauge },
            ...(edit.value ? [{ key: 'environments', label: '运行环境', icon: Server }] : []),
            ...(edit.value ? [{ key: 'models', label: '模型与连接', icon: Cpu }] : []),
            { key: 'team', label: '团队与权限', icon: UsersRound },
          ],
        },
      ],
)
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
  () =>
    !access.value &&
    page.value === 'edit' &&
    edit.value &&
    (active.value || current.value.split('/')[1] === 'new'),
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
      <aside class="studio-sidebar">
        <div class="brand-row">
          <button class="brand" aria-label="Mira Studio 首页" @click="go('home')">
            <img src="/mira.svg" alt="" /><span>Mira <b>Studio</b></span>
          </button>
          <Btn class="ico side-toggle" @click="toggle" :tip="ui.compact ? '展开侧边栏' : '收起侧边栏'"
            ><component :is="ui.compact ? PanelLeftOpen : PanelLeftClose"
          /></Btn>
        </div>
        <div
          v-if="state.enterprise?.enabled && !ui.compact"
          class="enterprise-name ellipsis"
          :title="state.enterprise.label"
        >
          {{ state.enterprise.label }}
        </div>
        <div v-if="access" class="team-switch">
          <span class="team-icon"><Layers3 :size="17" /></span><span class="ellipsis">{{ team.name }}</span>
        </div>
        <Popover v-else :width="232" align="left">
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
        <nav class="studio-nav">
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
              ><InboxBadge v-if="!access && item.key === 'home'" /><span
                v-if="item.key === 'staff' && state.badge?.staff"
                class="badge"
                >{{ state.badge.staff }}</span
              ><span v-if="item.key === 'reviews' && badge" class="badge">{{ badge }}</span>
            </button>
          </section>
        </nav>
        <div class="side-bottom">
          <ImpactNotices v-if="!access" :key="team.id" />
          <button v-if="!access" class="help-link" @click="show('guide')" title="使用指南">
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
            <button v-if="!access" @click="show('profile')"><UserRound />个人资料与登录设置</button>
            <button v-if="state.me.operator" @click="go('platform')"><Layers3 />平台管理</button>
            <button v-if="!access" @click="show('login')"><LogIn />切换账号</button>
            <button v-if="access" @click="signOut">退出当前工作台</button
            ><button v-else-if="state.me.login" @click="show('logout')">退出当前账号</button>
          </Popover>
        </div>
      </aside>
      <div class="canvas">
        <div class="mobilebar">
          <button class="ico" aria-label="展开菜单" @click="ui.mobile = true"><Menu /></button
          ><img src="/mira.svg" width="25" alt="" /><strong>Mira Studio</strong
          ><span class="push ellipsis">{{ team.name }}</span>
        </div>
        <main
          :key="
            [
              team.id,
              state.me.id,
              state.role,
              !!state.me.operator,
              state.enterprise?.enabled ? state.enterprise.scope : '',
              current,
            ].join('/')
          "
        >
          <template v-if="access">
            <Knowledge v-if="canRead && page === 'knowledge'" />
            <ExecutionApprovals v-else-if="access.approve && page === 'reviews'" />
            <RuntimeCatalog v-else-if="access.configure && ['agents', 'environments'].includes(page)" />
            <PolicyAdmin v-else-if="access.admin && page === 'gateway'" />
            <PlatformChat v-else-if="canRead && page === 'chat'" />
            <AuthorizedBusiness v-else-if="['home', 'tasks', 'business'].includes(page)" />
            <Empty v-else title="页面不可用" detail="请核对应用和业务空间权限。"
              ><button class="primary" @click="go('home')">返回首页</button></Empty
            >
          </template>
          <Home v-else-if="page === 'home'" />
          <Agents v-else-if="page === 'agents'" />
          <Employees v-else-if="page === 'staff'" />
          <Workroom v-else-if="page === 'chat'" />
          <Tasks v-else-if="page === 'tasks'" />
          <Directory v-else-if="page === 'directory'" />
          <Knowledge v-else-if="page === 'knowledge'" />
          <Prompts v-else-if="edit && page === 'prompts'" />
          <Reviews v-else-if="edit && page === 'reviews'" />
          <Catalog v-else-if="page === 'catalog'" />
          <Gateway v-else-if="edit && state.gatewayLab && page === 'gateway'" />
          <Logs v-else-if="page === 'logs'" />
          <Business v-else-if="page === 'business'" />
          <Quality v-else-if="page === 'quality'" />
          <Usage v-else-if="page === 'usage'" />
          <Platform v-else-if="state.me.operator && page === 'platform'" />
          <Connections
            v-else-if="state.me.operator && page === 'connections' && (admin || current.split('/')[1])"
          />
          <Services v-else-if="edit && page === 'mcp'" />
          <Skills v-else-if="edit && page === 'skills'" />
          <Environments v-else-if="edit && page === 'environments'" />
          <Models v-else-if="edit && page === 'models'" />
          <Team v-else-if="page === 'team'" />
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
    <ImpactDialog v-if="!access" />
    <template v-if="ui.dialog">
      <Releases v-if="['history', 'publish', 'rollback'].includes(ui.dialog)" :key="ui.dialog" />
      <SkillForm v-else-if="ui.dialog === 'skill'" />
      <Connect v-else-if="ui.dialog === 'connect'" :key="ui.payload?.id" />
      <Checks v-else-if="ui.dialog === 'checks'" />
      <Overlays v-else :key="ui.dialog" />
    </template>
  </template>
  <Note v-if="!ui.dialog && !ui.modalCount && (!data || !editing)" />
</template>

<style scoped>
.enterprise-name {
  flex: none;
  line-height: 18px;
  margin: 0 12px 6px;
  font-size: 12px;
  color: var(--soft);
}
</style>
