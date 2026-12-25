<script setup lang="ts">
import { FolderOpen, Power } from '@lucide/vue'
import { last } from '@mira/domain/types'
import type { Skill } from '@mira/contracts/skills'
import { show, close, confirmAction, toast } from '../../../../../composables/useUi'
import { member } from '../../../../../composables/useSession'
import { toggleSkill } from '../../client'
import { canSkill, skillTargets, scopeLabel, skillBindings } from '../../skillAccess'
import ResourceCard from '../../../../../components/ResourceCard/index.vue'
const { skill: s } = defineProps<{ skill: Skill; usage: number }>()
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
      if (await toggleSkill(s)) {
        toast('已' + verb)
        close()
      }
    },
    verb,
    s.enabled,
  )
}
</script>
<template>
  <ResourceCard class="skill-card">
    <div class="row">
      <span class="tile"><FolderOpen /></span>
      <div class="grow">
        <h3 class="ellipsis">
          <button type="button" class="open ellipsis" @click="show('skill', { id: s.id })">
            {{ s.name }}
          </button>
        </h3>
        <small class="ellipsis">{{ s.slug }}</small>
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
      <div class="row wrap">
        <span class="chip" :class="{ 'danger-text': !s.enabled }"
          >v{{ last(s.versions).v }} · {{ s.enabled ? '已发布' : '已停用' }}</span
        ><small>{{ scopeLabel(s) }} · {{ s.owner ? member(s.owner) : '已离开团队' }}</small>
      </div>
      <p class="hint" v-if="s.scope === 'restricted'">{{ skillTargets(s) }}</p>
      <template v-if="canSkill(s, 'read')">
        <p class="desc">{{ last(s.versions).description }}</p>
      </template>
      <p class="hint" v-else>无阅读权限，仅可查看版本信息</p>
    </div>
    <div class="row wrap">
      <small>{{ usage }} 个 Agent 已绑定</small>
      <button class="text-btn push" @click="show('skill', { id: s.id })">
        {{ canSkill(s, 'edit') ? '查看与编辑' : canSkill(s, 'read') ? '查看文件' : '查看版本' }} →
      </button>
    </div>
  </ResourceCard>
</template>
<style scoped>
.skill-card {
  position: relative;
  transition:
    border-color 0.18s,
    box-shadow 0.18s;
  background: #fff;
}
.skill-card:hover {
  border-color: #ccc5ed;
  box-shadow: 0 3px 10px #30158309;
}
.open {
  font: inherit;
  max-width: 100%;
  padding: 0;
  text-align: left;
  border: 0;
  color: inherit;
}
.open::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 15px;
}
.skill-card :deep(.btn-holder),
.skill-card .text-btn {
  position: relative;
}
</style>
