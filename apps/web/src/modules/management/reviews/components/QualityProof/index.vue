<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Review } from '@mira/domain/web'
import type { ReviewQuestion } from '@mira/domain/quality-report'
import { requestQuality, requestSync } from '../../api'
import { attempt, ui } from '../../../../../composables/useUi'
import { data } from '../../../../../composables/useSession'
import { now } from '../../../../../utils/time'
import { refresh } from '../../../../../composables/useWorkspace'

const props = defineProps<{ review: Review }>()
const questions = ref<ReviewQuestion[]>()
const scope = computed(() => {
  const s = data.value
  if (!s || s.role === 'member') return ''
  if (
    s.role !== 'owner' &&
    props.review.user !== s.me.id &&
    !(props.review.assigned === s.me.id && s.role === 'publisher')
  )
    return ''
  return [s.team.id, s.me.id, s.role, props.review.id, props.review.assigned].join('/')
})
let generation = 0
function clear() {
  generation++
  questions.value = undefined
}
watch(scope, clear, { flush: 'sync' })
watch(
  () => data.value?.stamp,
  () => {
    if (questions.value) clear()
  },
)
async function show() {
  const s = data.value
  if (!scope.value || !s) return
  const request = ++generation
  const result = await attempt(async () => {
    const rows = await requestQuality<ReviewQuestion[]>({
      team: s.team.id,
      op: 'reviewQuestions',
      id: props.review.id,
    })
    if (request === generation) await refresh(s.team.id)
    return rows
  })
  if (request === generation && scope.value) questions.value = result
}

// The normal team sync pauses while a dialog is open. Drop the displayed
// snapshot before refreshing a changed workspace or a lost session.
let checking = false
async function check() {
  const s = data.value
  if (!questions.value || !s || checking || document.hidden) return
  const current = generation
  checking = true
  try {
    const status = await requestSync<{ changed: boolean }>({ team: s.team.id, stamp: s.stamp })
    if (current === generation && status.changed) {
      clear()
      await refresh(s.team.id)
    }
  } catch {
    if (current === generation) clear()
  } finally {
    checking = false
  }
}
watch(now, check)
onMounted(() => document.addEventListener('visibilitychange', check))
onBeforeUnmount(() => {
  clear()
  document.removeEventListener('visibilitychange', check)
})
</script>
<template>
  <div v-if="scope && review.proof?.checks.length" class="stack small">
    <button v-if="questions" class="text-btn" @click="clear">收起逐题依据</button>
    <Btn v-else class="text-btn" :why="ui.pending ? '正在处理，请完成后再查看依据' : ''" @click="show">
      查看各题预期和差异
    </Btn>
    <section v-for="(q, i) in questions" :key="q.id" class="role-note question">
      <b>{{ i + 1 }}. {{ q.question || '原题详情不可用' }}</b>
      <p v-if="q.unavailable">原始试跑依据已清理或无法核对。仅保留提交时的编号和判定。</p>
      <template v-else>
        <p v-if="q.expected"><b>预期</b> {{ q.expected }}</p>
        <p v-if="q.actual" class="actual"><b>实际回答</b> {{ q.actual }}</p>
        <p v-else class="hint">{{ q.runId ? '无可展示的脱敏回答，请核对判定与差异。' : '提交时未试跑。' }}</p>
        <p v-for="m in q.misses" class="danger-text">缺少或未确认 · {{ m }}</p>
        <p v-for="h in q.hits" class="danger-text">冲突 · {{ h }}</p>
      </template>
      <p v-if="q.runId" class="hint">试跑 {{ q.runId }}</p>
    </section>
  </div>
</template>
<style scoped>
.question {
  overflow-wrap: anywhere;
}
.actual {
  white-space: pre-wrap;
  max-height: 220px;
  overflow: auto;
}
</style>
