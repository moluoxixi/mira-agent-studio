<script setup lang="ts">
import { Sparkles, Upload, Plus, FilePenLine, Trash2 } from '@lucide/vue'
import { computed } from 'vue'
import { show } from '../../../composables/useUi'
import { dateTime } from '../../../utils/time'
import { team } from '../../../composables/useSession'
import ResourceList from '../../../components/ResourceList/index.vue'
import ResourceCard from '../../../components/ResourceCard/index.vue'
import SkillCard from './components/SkillCard/index.vue'
import { useSkills } from './composables/useSkills'
import { useSkillDrafts } from './composables/useSkillDrafts'
const { keyword, section, sections, skills, usage, reset, matches } = useSkills()
const { own, resume, discard, failed, refresh, busy } = useSkillDrafts((id) => {
  reset()
  const skill = team.value.skills.find((s) => s.id === id)
  if (skill) keyword.value = skill.slug
})
const drafts = computed(() =>
  ['全部', '草稿'].includes(section.value)
    ? own.value.filter((d) => matches(d.name, d.slug, d.description))
    : [],
)
</script>
<template>
  <ResourceList
    title="Skills"
    description="管理技能文件和发布版本。Agent 只使用已选定的版本。"
    placeholder="搜索名称、标识或负责人"
    :sections="sections"
    :count="skills.length + drafts.length"
    v-model:section="section"
    v-model:keyword="keyword"
    @reset="reset"
    :empty="section === '草稿' ? '暂无个人草稿' : '没有匹配的技能'"
    :detail="
      section === '草稿' ? '在编辑器中保存草稿后，可在这里继续编辑。' : '调整筛选条件，或创建一个新技能。'
    "
  >
    <template #actions>
      <button class="secondary" @click="show('skill', { import: true })"><Upload />导入</button>
      <button class="secondary" @click="show('skill')"><Plus />手动创建</button>
      <button class="primary" @click="show('skill', { ai: true })"><Sparkles />AI 创建</button>
    </template>
    <SkillCard v-for="skill in skills" :key="skill.id" :skill="skill" :usage="usage.get(skill.id) ?? 0" />
    <ResourceCard v-for="d of drafts" :key="d.id" class="draft">
      <div class="row">
        <span class="tile"><FilePenLine /></span>
        <div class="grow">
          <h3 class="ellipsis">{{ d.name }}</h3>
          <small>{{ d.slug }}</small>
        </div>
        <span class="chip">草稿</span>
      </div>
      <div class="stack small">
        <p class="desc">{{ d.description || '主说明待完善' }}</p>
        <small>仅自己可见 · {{ d.base ? '基于 v' + d.base : '新技能' }} · {{ dateTime(d.at) }}</small>
      </div>
      <div class="row">
        <Btn class="ico" tip="删除个人草稿" :why="busy" @click="discard(d)"><Trash2 /></Btn
        ><Btn class="text-btn push" :why="busy" @click="resume(d)">继续编辑</Btn>
      </div>
    </ResourceCard>
  </ResourceList>
  <div v-if="failed" role="alert" class="row info warn">
    <span class="grow">暂时无法读取个人草稿。</span><button class="text-btn" @click="refresh">重试</button>
  </div>
</template>
<style scoped>
.draft {
  border-style: dashed;
}
.draft .tile {
  color: #97612a;
  background: #fff4e1;
}
</style>
