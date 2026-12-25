<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Table2,
  FileCode2,
  Image,
  Braces,
} from '@lucide/vue'
import type { SkillDocument } from '@mira/contracts/skills'
import { expandPath, fileTree } from '../../skillTree'

const props = defineProps<{
  files: SkillDocument[]
  current?: string
  label: string
}>()
const emit = defineEmits<{ select: [path: string] }>()
const tree = ref<HTMLElement>()
const folded = ref(new Set<string>())
const focus = ref(props.current || 'SKILL.md')
type Entry = ReturnType<typeof fileTree>[number]
const entries = computed(() => fileTree(props.files, folded.value))
const tabStop = computed(() => (entries.value.some((e) => e.path === focus.value) ? focus.value : 'SKILL.md'))
watch(
  () => props.current,
  (path) => {
    if (!path) return
    expandPath(path, folded.value)
    focus.value = path
  },
)
function activate(entry: Entry) {
  focus.value = entry.path
  if (entry.count === undefined) emit('select', entry.path)
  else if (folded.value.has(entry.path)) folded.value.delete(entry.path)
  else folded.value.add(entry.path)
}
async function navigate(event: KeyboardEvent, index: number) {
  const nodes = entries.value
  const entry = nodes[index]
  let target = index
  switch (event.key) {
    case 'Home':
      target = 0
      break
    case 'End':
      target = nodes.length - 1
      break
    case 'ArrowDown':
      target++
      break
    case 'ArrowUp':
      target--
      break
    case 'ArrowLeft':
      if (entry.count && !folded.value.has(entry.path)) folded.value.add(entry.path)
      else if (entry.parent) target = nodes.findIndex((item) => item.path === entry.parent)
      break
    case 'ArrowRight':
      if (entry.count && !folded.value.delete(entry.path)) target++
      break
    default:
      return
  }
  event.preventDefault()
  if (!nodes[target] || target === index) return
  focus.value = nodes[target].path
  await nextTick()
  tree.value?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
}
</script>
<template>
  <div ref="tree" class="skill-tree" role="tree" :aria-label="label">
    <button
      type="button"
      v-for="(entry, i) in entries"
      :key="entry.path"
      role="treeitem"
      :aria-label="entry.path"
      :aria-level="entry.level"
      :style="{ '--indent': (Math.min(6, entry.level) - 1) * 17 + 'px' }"
      :aria-expanded="entry.count ? !folded.has(entry.path) : undefined"
      :aria-selected="!entry.count && current ? current === entry.path : undefined"
      :tabindex="tabStop === entry.path ? 0 : -1"
      :class="{ child: entry.parent, directory: entry.count }"
      @focus="focus = entry.path"
      @keydown="navigate($event, i)"
      @click="activate(entry)"
    >
      <template v-if="entry.count">
        <ChevronRight v-if="folded.has(entry.path)" :size="14" />
        <ChevronDown v-else :size="14" />
        <Folder v-if="folded.has(entry.path)" :size="16" class="folder" />
        <FolderOpen v-else :size="16" class="folder" />
      </template>
      <template v-else>
        <Table2 v-if="/\.csv$/i.test(entry.name)" :size="15" class="sheet" />
        <FileCode2
          v-else-if="/\.(py|m?js|cjs|ts|rs|java|go|rb|sh|ps1|sql|css|html|lua)$/i.test(entry.name)"
          :size="16"
          class="source-file"
        />
        <Image v-else-if="/\.(gif|svg|png|jpe?g|webp|ico)$/i.test(entry.name)" :size="15" class="sheet" />
        <Braces v-else-if="/\.(toml|json|yaml|yml|jsonl)$/i.test(entry.name)" :size="15" class="config" />
        <FileText v-else :size="15" />
      </template>
      <span>{{ entry.name }}</span>
      <small v-if="entry.count">{{ entry.count }}</small>
    </button>
  </div>
</template>
<style scoped>
.skill-tree {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  max-height: 100%;
  overflow-y: auto;
  padding: 4px;
}
button {
  position: relative;
  flex: none;
  min-height: 34px;
  padding: 6px 9px 6px 28px;
  gap: 7px;
  justify-content: flex-start;
  text-align: left;
  color: var(--text);
  font-size: 13px;
  white-space: normal;
  overflow-wrap: anywhere;
  border-radius: 6px;
}
button span {
  min-width: 0;
}
button svg {
  flex: none;
}
button.child {
  padding-left: calc(28px + var(--indent));
}
button.child::before {
  content: '';
  position: absolute;
  top: -2px;
  bottom: 0;
  left: calc(18px + var(--indent));
  border-left: 1px solid #d8dbe5;
}
button.directory {
  padding-left: calc(7px + var(--indent));
}
button:hover {
  background: #eaecf3;
  color: var(--ink);
}
button[aria-selected='true'] {
  color: var(--dark);
  background: var(--lav);
  font-weight: 600;
}
small {
  margin-left: auto;
  font-size: 12px;
}
.folder {
  color: #88704a;
}
.sheet {
  color: var(--green);
}
.source-file {
  color: #3678bc;
}
.config {
  color: #b0601d;
}
</style>
