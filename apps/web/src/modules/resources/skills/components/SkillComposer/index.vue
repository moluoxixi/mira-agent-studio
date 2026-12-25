<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Sparkles } from '@lucide/vue'
import type { SkillProposal } from '@mira/contracts/authoring'
import type { SkillDocument } from '@mira/contracts/skills'
import { exportSkill, importSkill } from '@mira/domain/skill'
import { DraftPrompt } from '../../../authoring/ui'
import { proposalIssue, suggestedCsv } from '../../inspectProposal'
import { fileIssue } from '../../skillDocuments'
const props = defineProps<{
  start?: boolean
  existing?: boolean
  slug?: string
  manifest: string
  files: SkillDocument[]
  hasContent: boolean
  revision: number
}>()
const emit = defineEmits<{
  apply: [p: SkillProposal, linked: SkillDocument[], main: boolean, manifest: string]
}>()
const open = ref(!!props.start),
  candidate = ref<SkillProposal>(),
  busy = ref(false),
  include = ref<string[]>([]),
  selected = ref('SKILL.md')
const mainSource = ref('')
const mainIssue = computed(() => {
  try {
    const info = importSkill(mainSource.value)
    return props.slug && info.slug !== props.slug ? '已发布标识不可修改，请保留 ' + props.slug : ''
  } catch (error) {
    return error instanceof Error ? error.message : '请检查 SKILL.md'
  }
})
const incoming = computed(() =>
  candidate.value
    ? [
        {
          name: 'SKILL.md',
          text: mainSource.value,
        },
        ...candidate.value.files,
      ]
    : [],
)
const preview = computed(() => incoming.value.find((f) => f.name === selected.value))
const sourceFile = computed(() => candidate.value?.files.find((f) => f.name === selected.value))
const conversion = computed(() => (sourceFile.value ? suggestedCsv(sourceFile.value) : ''))
const issues = computed(() => {
  const result = new Map((candidate.value?.files || []).map((f) => [f.name, proposalIssue(f)]))
  if (mainIssue.value) result.set('SKILL.md', mainIssue.value)
  return result
})
const selectedIssue = computed(() => include.value.find((path) => issues.value.get(path)))
function replaceText(text: string) {
  const file = sourceFile.value
  if (file && !file.encoding) file.text = text
}
watch(
  () => props.revision,
  () => {
    if (!candidate.value) return
    include.value = include.value.filter((path) => before(path) === undefined)
  },
)
function before(path: string) {
  if (path === 'SKILL.md') return props.hasContent ? props.manifest : undefined
  const f = props.files.find((f) => f.name === path)
  if (f?.encoding === 'base64') return '二进制附件，采纳此项会用新文字替换原附件。'
  return f?.text
}
function review(p: SkillProposal) {
  candidate.value = p
  const target = { slug: props.slug || p.slug }
  try {
    mainSource.value = exportSkill(target, { ...p, manifest: props.manifest || undefined })
  } catch {
    // An unfinished draft can have incomplete YAML. Always show the full replacement first.
    mainSource.value = exportSkill(target, p)
  }
  selected.value = 'SKILL.md'
  include.value = incoming.value
    .filter((f) => before(f.name) === undefined && !issues.value.get(f.name))
    .map((f) => f.name)
}
const merged = computed(() => {
  const add = (candidate.value?.files || []).filter((f) => include.value.includes(f.name))
  return [...props.files.filter((f) => !add.some((a) => a.name === f.name)), ...add]
})
const why = computed(() =>
  busy.value
    ? '请先完成或停止生成'
    : !include.value.length
      ? '请勾选需要采纳的文件'
      : selectedIssue.value
        ? selectedIssue.value + ' · ' + issues.value.get(selectedIssue.value)
        : fileIssue(merged.value) || '',
)
function apply() {
  if (!candidate.value || why.value) return
  emit('apply', candidate.value, merged.value, include.value.includes('SKILL.md'), mainSource.value)
  candidate.value = undefined
  open.value = false
}
function dismissProposal() {
  open.value = false
  candidate.value = undefined
}
</script>
<template>
  <div class="stack small">
    <div class="row wrap">
      <button class="text-btn" v-if="!open" @click="open = true">
        <Sparkles />{{ existing ? 'AI 起草改版' : 'AI 创建 Skill' }}
      </button>
      <template v-else
        ><strong class="grow">AI 起草文件</strong
        ><Btn class="text-btn" :why="busy ? '请先完成或停止生成' : ''" @click="dismissProposal()"
          >收起并放弃建议</Btn
        ></template
      >
    </div>
    <template v-if="open">
      <p class="hint">仅发送本次需求。现有文件不交给模型。采纳后仍需保存版本，脚本不会在这里执行。</p>
      <DraftPrompt kind="skill" @skill="review" @running="busy = $event" />
      <template v-if="candidate">
        <strong>{{ candidate.name }} · {{ incoming.length }} 份文件</strong>
        <p class="hint">请核对业务规则、示例数值和边界条件。发现格式问题的文件默认不选，可修改后勾选。</p>
        <div class="proposed">
          <div class="stack small">
            <div
              v-for="f in incoming"
              :key="f.name"
              class="choice"
              :class="{ selected: selected === f.name }"
            >
              <input type="checkbox" :aria-label="'采纳 ' + f.name" v-model="include" :value="f.name" />
              <button @click="selected = f.name">
                <strong>{{ f.name }}</strong><small class="danger-text" v-if="issues.get(f.name)"
                  >待修正</small
                ><small v-else>{{ before(f.name) !== undefined ? '会替换现有内容' : '新增' }}</small>
              </button>
            </div>
          </div>
          <div class="stack small" v-if="preview">
            <details v-if="before(selected) !== undefined">
              <summary>查看现有内容</summary>
              <pre>{{ before(selected) }}</pre>
            </details>
            <small>建议内容 · {{ selected }}</small>
            <template v-if="selected === 'SKILL.md'">
              <p v-if="mainIssue" class="info warn" role="alert">{{ mainIssue }}</p>
              <textarea aria-label="修订建议 SKILL.md" rows="10" v-model="mainSource" spellcheck="false" />
            </template>
            <template v-else-if="sourceFile && !sourceFile.encoding">
              <p v-if="issues.get(selected)" class="info warn" role="alert">{{ issues.get(selected) }}</p>
              <textarea
                :aria-label="'修订建议 ' + selected"
                rows="8"
                :value="sourceFile.text"
                @input="replaceText(($event.target as HTMLTextAreaElement).value)"
              />
              <div v-if="conversion">
                <button class="secondary sm" @click="replaceText(conversion)">转换为 CSV</button>
              </div>
            </template>
            <pre v-else>{{ preview.text }}</pre>
          </div>
        </div>
        <div class="row wrap decide">
          <span class="grow hint">已有同名文件默认保留。未勾选的建议不会写入。</span
          ><Btn class="secondary sm" :why="why" @click="apply">采纳 {{ include.length }} 份到编辑器</Btn>
        </div>
      </template>
    </template>
  </div>
</template>
<style scoped>
.decide .hint {
  flex: 1 1 220px;
}
.choice {
  min-width: 0;
}
.proposed textarea {
  font:
    13px/1.7 ui-monospace,
    monospace;
}
.proposed {
  display: grid;
  grid-template-columns: minmax(140px, 28%) minmax(0, 1fr);
  gap: 14px;
}
.choice {
  display: flex;
  gap: 9px;
  align-items: center;
  padding: 8px;
  border-radius: 8px;
}
.choice button {
  text-align: left;
  min-width: 0;
  word-break: break-word;
}
.choice small {
  display: block;
  color: var(--soft);
}
.choice.selected {
  background: var(--lav);
  color: var(--dark);
}
pre {
  font:
    13px/1.7 ui-monospace,
    monospace;
  overflow: auto;
  max-height: 280px;
  padding: 12px;
  background: #f8f8fc;
  border-radius: 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 0;
}
@media (max-width: 650px) {
  .proposed {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
