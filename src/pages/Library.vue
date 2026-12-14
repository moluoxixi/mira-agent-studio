<script setup lang="ts">
import { computed, ref } from 'vue'
import { Plus, Search, Boxes, Cable, ChevronRight, Power } from '@lucide/vue'
import { last, type Skill } from '../../shared/types'
import { page, team, state, act, close, admin, confirmAction, show, member } from '../studio'
import { canSkill, scopeLabel, skillBindings, skillTargets } from '../skillAccess'
import Empty from '../components/Empty.vue'
const isSkill = page.value === 'skills'
const section = ref('全部')
const sections = isSkill
  ? ['全部', '团队共享', '专属', '个人', '我的技能', '已停用']
  : ['全部', '已启用', '已停用']
const keyword = ref('')
const matches = (...s: string[]) => s.join(' ').toLowerCase().includes(keyword.value.trim().toLowerCase())
const skills = computed(() =>
  team.value.skills.filter(
    (s) =>
      matches(
        s.name,
        s.slug,
        member(s.owner),
        skillTargets(s),
        canSkill(s, 'read') ? last(s.versions).description : '',
      ) &&
      (section.value === '全部' ||
        (section.value === '已停用' && !s.enabled) ||
        (section.value === '团队共享' && s.scope === 'team') ||
        (section.value === '专属' && s.scope === 'restricted') ||
        (section.value === '个人' && s.scope === 'personal') ||
        (section.value === '我的技能' && s.owner === state.value.me.id)),
  ),
)
const services = computed(() =>
  team.value.services.filter(
    (s) =>
      matches(s.name, s.description) &&
      (section.value === '全部' || section.value === (s.enabled ? '已启用' : '已停用')),
  ),
)
const used = (key: 'skills' | 'services', id: string) =>
  team.value.agents.filter(
    (a) =>
      a.draft[key].some((b) => b.id === id) ||
      a.releases.find((r) => r.v === a.live)?.config[key].some((b) => b.id === id),
  ).length
function toggle(s: Skill) {
  const verb = s.enabled ? '停用' : '启用'
  const bound = skillBindings(s.id)
  confirmAction(
    verb + ' ' + s.name + '？',
    (s.enabled
      ? '所有版本将立即停用，已发布的 Agent 也无法继续使用。重新启用后按当前授权恢复。'
      : '所有版本将按当前授权恢复使用，已绑定的版本不变。') +
      (bound.length
        ? bound.length + ' 个 Agent 已绑定，涉及' + bound.join('、') + '。'
        : '当前没有草稿或在线版本绑定此技能。'),
    async () => {
      if (await act({ op: 'skill.toggle', id: s.id, v: last(s.versions).v }, '已' + verb)) close()
    },
    verb,
    s.enabled,
  )
}
</script>
<template>
  <header class="page-head">
    <div>
      <h1>{{ isSkill ? 'Skills 中心' : 'MCP 服务' }}</h1>
      <p>
        {{ isSkill ? '沉淀工作方法与业务规范，按版本复用技能' : '管理助手可以读取的资料与可调用的外部操作' }}
      </p>
    </div>
    <button v-if="isSkill || admin" class="primary" @click="show(isSkill ? 'skill' : 'connect')">
      <Plus />{{ isSkill ? '创建 Skill' : '接入服务' }}
    </button>
  </header>
  <div class="tool-row">
    <div class="tabs" :class="{ 'skill-tabs': isSkill }">
      <button v-for="t in sections" :class="{ active: section === t }" @click="section = t">{{ t }}</button>
    </div>
    <label class="search"
      ><Search /><input v-model="keyword" :placeholder="isSkill ? '搜索技能' : '搜索服务'"
    /></label>
  </div>
  <section v-if="isSkill && skills.length" class="agent-grid">
    <div class="resource-card" v-for="s in skills" :key="s.id">
      <div class="row">
        <span class="tile"><Boxes /></span>
        <div class="grow">
          <h3 class="ellipsis">{{ s.name }}</h3>
          <small>v{{ last(s.versions).v }} · {{ scopeLabel(s) }}</small>
        </div>
        <Btn
          v-if="canSkill(s, 'grant')"
          class="ico"
          :class="!s.enabled ? 'success' : ''"
          :tip="s.enabled ? '停用技能' : '启用技能'"
          @click="toggle(s)"
          ><Power
        /></Btn>
      </div>
      <div class="stack small">
        <small>负责人 · {{ s.owner ? member(s.owner) : '已离开团队' }}</small>
        <p class="hint" v-if="s.scope === 'restricted'">{{ skillTargets(s) }}</p>
        <p class="desc" v-if="canSkill(s, 'read')">{{ last(s.versions).description }}</p>
        <p class="hint" v-else>无阅读权限，仅可查看版本信息</p>
      </div>
      <div class="row wrap">
        <span v-if="!s.enabled" class="chip danger-text">已停用</span
        ><small>{{ used('skills', s.id) }} 个 Agent 已绑定</small>
        <div class="push row">
          <button class="text-btn" @click="show('skill', { id: s.id, read: true })">查看版本</button
          ><button
            class="text-btn"
            v-if="canSkill(s, 'edit') || canSkill(s, 'grant')"
            @click="show('skill', { id: s.id })"
          >
            {{ canSkill(s, 'edit') ? '编辑' : '管理授权' }}
          </button>
        </div>
      </div>
    </div>
  </section>
  <section v-else-if="!isSkill && services.length" class="agent-grid">
    <article v-for="s in services" class="resource-card">
      <div class="row">
        <span class="tile mint"><Cable /></span>
        <div class="grow">
          <h3 class="ellipsis">{{ s.name }}</h3>
          <small>{{
            s.document
              ? '只读资料 v' + s.document.version
              : s.type === 'sample'
                ? '本地示例'
                : s.type === 'knowledge'
                  ? '团队知识库'
                  : s.type === 'ragflow'
                    ? 'RAGFlow'
                    : '远程 HTTP'
          }}</small>
        </div>
        <span class="state-dot" :class="{ live: s.enabled }">{{ s.enabled ? '已启用' : '已停用' }}</span>
      </div>
      <p class="desc">{{ s.description }}</p>
      <div class="row wrap">
        <span class="chip">{{ s.allowed.length }} 项授权</span
        ><small>{{ used('services', s.id) }} 个 Agent 使用</small
        ><button class="text-btn push" @click="show('connect', { id: s.id })">
          {{ admin ? '管理授权' : '查看详情' }}<ChevronRight />
        </button>
      </div>
    </article>
  </section>
  <Empty
    v-else
    :title="isSkill ? '没有匹配的技能' : '还没有匹配的 MCP 服务'"
    :detail="
      isSkill
        ? '试试其他筛选条件，或用文字创建一个新技能。'
        : '接入服务后，按需授权给助手。服务为空不影响纯提示词试跑。'
    "
  />
</template>
<style scoped>
.skill-tabs {
  overflow-x: auto;
  padding-bottom: 3px;
}
.resource-card .stack {
  overflow-wrap: anywhere;
}
.resource-card {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 15px;
}
.resource-card small {
  font-size: 12px;
}
.resource-card .desc {
  font-size: 13px;
  line-height: 1.75;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.resource-card > .row:last-child {
  margin-top: auto;
  padding-top: 15px;
  border-top: 1px solid var(--line);
}
</style>
