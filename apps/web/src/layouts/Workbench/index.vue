<script setup lang="ts">
import { computed } from 'vue'
import {
  BookOpen,
  ChevronsUpDown,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  Check,
  Plus,
  UserRoundPlus,
  Layers3,
  UserRound,
  LogIn,
} from '@lucide/vue'
import { roles } from '@mira/domain/types'
import { ui, show } from '../../composables/useUi'
import { state, data, team } from '../../composables/useSession'
import { switchTeam } from '../../composables/useWorkspace'
import { go, current } from '../../router/navigation'
import type { Navigation } from '../../router/routes'
import { signOut } from '../../modules/settings/access/public'
import { ImpactNotices } from '../../modules/management/governance/ui'
import { InboxBadge } from '../../modules/workbench/inbox/ui'
import Popover from '../../components/Popover/index.vue'

defineProps<{ nav: Navigation; navKey: string }>()
const access = computed(() => data.value?.authorization)
const badge = computed(
  () =>
    (state.value.badge?.reviews || 0) +
    (state.value.badge?.tasks || 0) +
    (state.value.badge?.contributions || 0),
)
function toggle() {
  ui.compact = !ui.compact
  localStorage.miraCompact = String(ui.compact)
}
</script>
<template>
  <div class="app" :class="{ compact: ui.compact, mobileOpen: ui.mobile }">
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
            <span class="team-icon"><Layers3 :size="17" /></span><span class="ellipsis">{{ team.name }}</span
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
        <slot />
      </main>
    </div>
  </div>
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
