<script setup lang="ts">
import { NCheckbox, NCheckboxGroup } from 'naive-ui'
import { computed, ref } from 'vue'
import type { SkillFileSuggestion } from '@mira/contracts/creation'
import { skillRequirementsFile } from '@mira/contracts/skills'
import { can } from '../../../../../utils/request/platform'
import { useUnsaved } from '../../../../../composables/useUi'
import { skillSelectionIssue, type SkillSnapshot } from '../../platformFiles'

const props = defineProps<{
  snapshot: SkillSnapshot
  files: SkillFileSuggestion[]
  reason?: string | false
  decide: (accepted: string[], rejected: string[]) => unknown
}>()
const selected = ref<string[]>([])
const label = { replace: '改写', add: '新增', rename: '重命名', delete: '删除' }
const issue = computed(() => skillSelectionIssue(props.snapshot, props.files, selected.value))
useUnsaved(() => !!selected.value.length)
const prior = (item: SkillFileSuggestion) => {
  if (item.path === 'SKILL.md') return props.snapshot.manifest
  if (item.path === skillRequirementsFile) return JSON.stringify(props.snapshot.requirements, null, 2)
  const original = item.action === 'rename' ? item.from : item.path
  return props.snapshot.files.find((file) => file.name === original)?.text
}
const proposed = (item: SkillFileSuggestion) =>
  'requirements' in item
    ? JSON.stringify(item.requirements, null, 2)
    : 'text' in item
      ? item.text
      : item.action === 'delete'
        ? '将从草稿移除，旧修订仍可核对。'
        : '仅更换文件路径，内容保持原样。'
function apply(accept: boolean) {
  if (!can('creation.accept') || props.reason || !selected.value.length || (accept && issue.value)) return
  const selection = [...selected.value]
  if (
    accept &&
    props.files.some((file) => file.action === 'delete' && selection.includes(file.path)) &&
    !window.confirm('所选建议包含删除文件。确定在新修订中移除并保存整包吗？')
  )
    return
  return props.decide(accept ? selection : [], accept ? [] : selection)
}
</script>
<template>
  <section class="p-stack proposal" aria-label="逐文件比较">
    <h3>逐文件比较 · 已选 {{ selected.length }} / {{ files.length }}</h3>
    <p class="p-muted">
      仅保存勾选的文件。未决定的建议可稍后继续比较。保存后请重新确认业务依赖，技能仍为草稿。
    </p>
    <NCheckboxGroup v-model:value="selected" class="p-stack"
      ><article v-for="item in files" :key="item.path" class="p-panel p-stack">
        <NCheckbox v-if="can('creation.accept') && !reason" :value="item.path"
          ><span class="p-badge">{{ label[item.action] }}</span>
          <strong>{{ item.action === 'rename' ? item.from + ' → ' : '' }}{{ item.path }}</strong></NCheckbox
        >
        <div v-else class="p-row">
          <span class="p-badge">{{ label[item.action] }}</span>
          <strong>{{ item.action === 'rename' ? item.from + ' → ' : '' }}{{ item.path }}</strong>
        </div>
        <div class="comparison">
          <div v-if="item.action !== 'add'">
            <strong>当前内容</strong>
            <pre>{{ prior(item) }}</pre>
          </div>
          <div>
            <strong>本轮建议</strong>
            <pre>{{ proposed(item) }}</pre>
          </div>
        </div>
      </article></NCheckboxGroup
    >
    <p v-if="reason || (selected.length && issue)" role="alert" class="p-error">{{ reason || issue }}</p>
    <div v-if="can('creation.accept')" class="p-row">
      <Btn type="primary" :why="reason || issue" @click="apply(true)">采纳所选并保存草稿</Btn>
      <Btn :why="reason || (!selected.length && '请勾选要拒绝的建议')" @click="apply(false)">拒绝所选</Btn>
      <Btn :why="reason || (!selected.length && '先选中建议再取消选择')" @click="selected = []">取消选择</Btn>
    </div>
  </section>
</template>
<style scoped>
.proposal {
  overflow-wrap: anywhere;
}
.comparison {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(21rem, 100%), 1fr));
  gap: 1rem;
}
.comparison pre {
  white-space: pre-wrap;
  margin: 0.5rem 0 0;
  max-height: 16rem;
  overflow: auto;
  font-size: 0.875rem;
  line-height: 1.6;
}
</style>
