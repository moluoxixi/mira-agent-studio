<script setup lang="ts">
import { computed } from 'vue'
const props = defineProps<{ text: string }>()
// Render a deliberately small Markdown subset without ever inserting generated HTML.
const inline = (s: string) =>
  s
    .split(/(\*\*[^*]+\*\*)/g)
    .filter(Boolean)
    .map((t) =>
      t.startsWith('**') && t.endsWith('**') ? { bold: true, t: t.slice(2, -2) } : { bold: false, t },
    )
type Block = { text?: string; heading?: boolean; code?: boolean; rows?: string[][] }
const blocks = computed(() => {
  const lines = props.text.split('\n')
  const data: Block[] = []
  const cells = (s: string) =>
    s
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((t) => t.trim().replace(/\*\*/g, ''))
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i]
    if (s.trim().startsWith('```')) {
      const parts = []
      while (++i < lines.length && !lines[i].trim().startsWith('```')) parts.push(lines[i])
      data.push({ code: true, text: parts.join('\n') })
    } else if (
      s.includes('|') &&
      lines[i + 1]?.includes('|') &&
      cells(lines[i + 1]).every((c) => /^:?-+:?$/.test(c))
    ) {
      const rows = [cells(s)]
      i++
      while (lines[i + 1]?.includes('|')) rows.push(cells(lines[++i]))
      data.push({ rows })
    } else if (s.trim()) data.push({ text: s.replace(/^#+\s/, ''), heading: /^#+\s/.test(s) })
  }
  return data
})
</script>
<template>
  <div class="answer">
    <template v-for="(b, i) in blocks" :key="i">
      <div v-if="b.rows" class="md-table">
        <table>
          <tbody>
            <tr v-for="(r, j) in b.rows">
              <component v-for="cell in r" :is="j ? 'td' : 'th'">{{ cell }}</component>
            </tr>
          </tbody>
        </table>
      </div>
      <pre v-else-if="b.code">{{ b.text }}</pre>
      <p v-else :class="{ bold: b.heading }">
        <component v-for="part in inline(b.text || '')" :is="part.bold ? 'strong' : 'span'">{{
          part.t
        }}</component>
      </p>
    </template>
  </div>
</template>
<style scoped>
.answer {
  min-width: 0;
  line-height: 1.78;
  overflow-wrap: anywhere;
}
.answer p {
  color: #333748;
  white-space: pre-wrap;
  margin-bottom: 7px;
}
.answer .bold {
  font-weight: 650;
  margin-top: 8px;
}
.answer .md-table {
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.answer table {
  border-collapse: collapse;
  width: 100%;
  font-size: 13px;
}
.answer :is(th, td) {
  padding: 7px 10px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  min-width: 65px;
}
.answer th {
  background: var(--muted);
}
.answer tr:last-child td {
  border: 0;
}
.answer pre {
  overflow: auto;
  background: var(--muted);
  font-size: 12px;
  padding: 13px;
  border-radius: 9px;
}

.md-table {
  margin-block: 8px;
}
.answer :is(th, td) {
  word-break: normal;
}
.answer :is(th, td):first-child {
  padding-left: 14px;
}
</style>
