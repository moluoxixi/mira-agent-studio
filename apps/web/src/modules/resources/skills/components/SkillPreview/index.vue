<script setup lang="ts">
import { computed } from 'vue'
import { FileText, ArrowUpRight } from '@lucide/vue'
import type { SkillDocument } from '@mira/contracts/skills'
import { importSkill } from '@mira/domain/skill'
import { markdownBlocks, tablePreview } from '../../previewBlocks'
const props = defineProps<{ path: string; text: string; files: SkillDocument[] }>()
defineEmits<{ pick: [path: string] }>()
const known = computed(() => new Set(['SKILL.md', ...props.files.map((f) => f.name)]))
const primary = computed(() => {
  if (props.path !== 'SKILL.md') return
  try {
    return importSkill(props.text)
  } catch {
    return
  }
})
const sheet = computed(() =>
  /\.[ct]sv$/i.test(props.path)
    ? tablePreview(props.text, /\.tsv$/i.test(props.path) ? '\t' : ',')
    : undefined,
)
const blocks = computed(() => {
  if (sheet.value) return [sheet.value]
  if (!/\.md$/i.test(props.path) || (props.path === 'SKILL.md' && !primary.value)) return
  return markdownBlocks(primary.value?.content || props.text, props.path)
})
</script>
<template>
  <article class="preview" v-if="blocks?.length">
    <section v-if="primary" class="when">
      <b>何时使用</b>
      <p>{{ primary.description }}</p>
    </section>
    <template v-for="(block, index) in blocks" :key="index">
      <h2 v-if="'title' in block && block.level === 1">{{ block.title }}</h2>
      <h3 v-else-if="'title' in block">{{ block.title }}</h3>
      <pre v-else-if="'code' in block">{{ block.code }}</pre>
      <div class="table-wrap" v-else-if="'table' in block">
        <table>
          <thead>
            <tr>
              <th v-for="(v, k) in block.table[0]" :key="k">{{ v }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in block.table.slice(1)" :key="i">
              <td v-for="(v, k) in row" :key="k">{{ v }}</td>
            </tr>
          </tbody>
        </table>
        <small v-if="sheet && sheet.total > sheet.table.length"
          >显示前 {{ sheet.table.length }} 行，共 {{ sheet.total }} 行。切换源码查看全文。</small
        >
      </div>
      <div v-else class="para">
        <b v-if="block.bullet">{{ block.bullet }}</b>
        <p>
          <template v-for="(p, k) in block.parts" :key="k"
            ><button class="attachment" v-if="p.path && known.has(p.path)" @click="$emit('pick', p.path)">
              <FileText :size="14" />{{ p.text }}<ArrowUpRight :size="13" /></button
            ><span class="danger-text" v-else-if="p.path">{{ p.text }}（缺少 {{ p.path }}）</span
            ><template v-else>{{ p.text }}</template></template
          >
        </p>
      </div>
    </template>
  </article>
  <pre v-else tabindex="0" class="source">{{ text || '空文件' }}</pre>
</template>
<style scoped>
.preview {
  max-width: 900px;
  margin: 0 auto;
  padding: 4px 3% 40px;
  color: var(--ink);
  font-size: 14px;
  line-height: 1.95;
  overflow-wrap: anywhere;
}
.preview p {
  margin: 0;
  white-space: pre-wrap;
}
.preview h2,
.preview h3 {
  margin: 1.35em 0 0.65em;
  font-size: 17px;
  letter-spacing: 0;
}
.preview h2 {
  font-size: 22px;
}
.preview > *:first-child {
  margin-top: 0;
}
.when {
  background: var(--lav);
  padding: 16px 19px;
  border-radius: 10px;
  margin-bottom: 24px;
}
.when b {
  font-size: 13px;
  color: var(--dark);
}
.para {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin: 0.55em 0;
}
.para b {
  font-weight: 600;
  color: var(--dark);
}
.attachment {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  vertical-align: baseline;
  margin: 0 3px;
  max-width: 100%;
  height: auto;
  padding: 2px 7px;
  font-size: 13px;
  color: var(--dark);
  background: var(--lav);
  border-radius: 6px;
  overflow-wrap: anywhere;
}
.attachment:hover {
  text-decoration: underline;
}
.table-wrap {
  overflow: auto;
  margin: 14px 0;
}
table {
  font-size: 13px;
  width: 100%;
  border-collapse: collapse;
  white-space: pre;
}
td,
th {
  padding: 9px 13px;
  border: 1px solid var(--line);
  text-align: left;
}
th {
  background: var(--muted);
}
pre {
  background: var(--muted);
  padding: 16px;
  border-radius: 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font:
    13px/1.85 ui-monospace,
    Menlo,
    monospace;
}
.source {
  padding: 0;
  background: transparent;
  tab-size: 4;
}
</style>
