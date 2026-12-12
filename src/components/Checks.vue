<script setup lang="ts">
import { computed, ref, onBeforeUnmount } from 'vue'
import { Plus, Play, Square, Trash2, ChevronDown, ListChecks, LoaderCircle } from '@lucide/vue'
import { same, examine, scoreChecks, type Sample } from '../../shared/types'
import { ui, close, team, state, act, refresh, toast } from '../studio'
import { stream } from '../stream'
import Modal from './Modal.vue'
import Answer from './Answer.vue'
type Form = { id: string; question: string; include: string; exclude: string }
type Result = { answer: string; problem: string; waiting?: string; passed?: boolean }
const id = ui.payload.id
const agent = computed(() => team.value.agents.find((a) => a.id === id)!)
const rev = agent.value.rev,
  checkRev = ref(agent.value.checkRev || 0)
const rows = ref<Form[]>(
  (agent.value.checks || []).map((c) => ({
    ...c,
    include: c.include.join('，'),
    exclude: c.exclude.join('，'),
  })),
)
const editing = ref(''),
  running = ref(false),
  results = ref<Record<string, Result>>({})
let controller: AbortController | undefined,
  away = false
const words = (s: string) => [
  ...new Set(
    s
      .split(/[,，\n]/)
      .map((t) => t.trim())
      .filter(Boolean),
  ),
]
const samples = computed<Sample[]>(() =>
  rows.value.map((c) => ({
    id: c.id,
    question: c.question.trim(),
    include: words(c.include),
    exclude: words(c.exclude),
  })),
)
const dirty = computed(() => !same(samples.value, agent.value.checks || []))
const completed = computed(() =>
  state.value.runs.filter((r) => r.agentId === id && r.currentDraft && r.currentCheck),
)
const score = computed(() => (dirty.value ? null : scoreChecks(samples.value, completed.value)))
const status = (c: Form) =>
  results.value[c.id]?.passed ??
  (!dirty.value ? completed.value.find((r) => r.checkId === c.id)?.passed : undefined)
const why = computed(() => {
  if (ui.pending) return '请等待当前操作完成'
  if (running.value) return '测试完成或停止后可以修改'
  for (const [i, c] of samples.value.entries()) {
    const label = '问题 ' + (i + 1) + ' '
    if (!c.question) return label + '需要输入测试问题'
    if (!c.include.length && !c.exclude.length) return label + '请至少填写一个检查词'
    if (c.include.some((word) => c.exclude.includes(word))) return label + '有互相冲突的检查词，请修改'
    if (
      c.include.length > 10 ||
      c.exclude.length > 10 ||
      [...c.include, ...c.exclude].some((w) => w.length > 80)
    )
      return label + '每栏最多 10 个词，每个词不超过 80 字'
  }
  return ''
})
function add() {
  const key = crypto.randomUUID()
  rows.value.push({
    id: key,
    question: rows.value.length ? '' : agent.value.draft.starter,
    include: '',
    exclude: '',
  })
  editing.value = key
}
if (!rows.value.length) add()
function remove(i: number) {
  rows.value.splice(i, 1)
  editing.value = ''
}
function edit(c: Form) {
  editing.value = editing.value === c.id ? '' : c.id
}
async function save() {
  if (why.value) return false
  if (!dirty.value) return true
  const ok = await act(
    { op: 'agent.checks', id, rev, checkRev: checkRev.value, checks: samples.value },
    '测试集已保存',
  )
  if (ok && !away) {
    checkRev.value = agent.value.checkRev!
    editing.value = ''
    return true
  }
  return false
}
async function run() {
  if (!samples.value.length || !(await save()) || away) return
  running.value = true
  editing.value = ''
  results.value = {}
  controller = new AbortController()
  const signal = controller.signal
  try {
    for (const c of samples.value) {
      if (signal.aborted) break
      results.value[c.id] = { answer: '', problem: '', waiting: '测试中' }
      const result = results.value[c.id]
      try {
        await stream(
          { id, team: team.value.id, mode: 'draft', rev, text: '', checkId: c.id, checkRev: checkRev.value },
          signal,
          (event) => {
            if (event.type === 'queued') result.waiting = '前面还有 ' + event.ahead + ' 个请求'
            if (event.type === 'context') result.waiting = '正在生成'
            if (event.type === 'text') result.answer += event.text
            if (event.type === 'done') {
              result.answer = event.text
              result.passed = event.passed
              const { misses, hits } = examine(c, event.text)
              result.problem = [
                misses.length ? '缺少「' + misses.join('、') + '」' : '',
                hits.length ? '出现「' + hits.join('、') + '」' : '',
              ]
                .filter(Boolean)
                .join('，')
            }
          },
        )
      } catch (e) {
        result.problem = signal.aborted ? '已停止' : e instanceof Error ? e.message : '测试失败'
        break
      } finally {
        result.waiting = undefined
      }
    }
  } finally {
    if (!away) await refresh().catch(() => toast('记录刷新失败，请重新打开页面', true))
    running.value = false
  }
}
function exit() {
  if (running.value && !window.confirm('测试未结束，关闭会停止当前测试。确定关闭？')) return
  if (dirty.value && !window.confirm('测试集还没保存，确定放弃修改吗？')) return
  close()
}
onBeforeUnmount(() => {
  away = true
  controller?.abort()
})
</script>
<template>
  <Modal title="草稿测试集" :width="660" :exit="exit">
    <div class="stack">
      <div class="info">
        <strong>{{ agent.draft.name }} · 每题独立试跑</strong>
        填写期望出现或需要避免的词，多个词用逗号隔开。只按原文匹配，请人工复核含义。测试题会保存给团队编辑者，回答只在本窗口展示。
      </div>
      <div class="row wrap">
        <ListChecks class="purple" :size="18" /><strong>{{ rows.length }} / 6 个问题</strong>
        <small v-if="score && !running"
          >通过 {{ score.passed }} · 未通过 {{ score.failed }} · 未验证 {{ score.untested }}</small
        >
        <Btn
          class="text-btn push"
          :why="
            running
              ? '测试完成或停止后可以添加'
              : rows.length === 6
                ? '已达 6 题上限，请移除一题后再添加'
                : ''
          "
          @click="add"
          ><Plus />添加问题</Btn
        >
      </div>
      <div class="case" v-for="(c, i) of rows" :key="c.id">
        <div class="row">
          <button v-if="!running" class="case-name grow" @click="edit(c)" :aria-expanded="editing === c.id">
            <ChevronDown :size="16" :class="{ up: editing === c.id }" /><span class="ellipsis"
              >{{ i + 1 }}. {{ c.question || '新问题' }}</span
            >
          </button>
          <span v-else class="grow ellipsis">{{ i + 1 }}. {{ c.question }}</span>
          <small v-if="results[c.id]?.waiting" class="row"
            ><LoaderCircle class="spin" :size="14" />{{ results[c.id].waiting }}</small
          >
          <small v-else-if="status(c) !== undefined" :class="status(c) ? 'success' : 'danger-text'">{{
            status(c) ? '通过' : '未通过'
          }}</small>
          <Btn class="ico" v-if="!running" tip="移除问题" @click="remove(i)"><Trash2 /></Btn>
        </div>
        <div v-if="!running && editing === c.id" class="stack edit" @input="delete results[c.id]">
          <label class="field"
            ><span>测试问题</span
            ><textarea
              rows="2"
              maxlength="1200"
              v-model="c.question"
              placeholder="输入一条有代表性的业务问题"
            />
          </label>
          <div class="form-cols">
            <label class="field"
              ><span>必须包含</span
              ><input v-model="c.include" maxlength="810" placeholder="例如，负责人，待确认"
            /></label>
            <label class="field"
              ><span>不能包含</span><input v-model="c.exclude" maxlength="810" placeholder="例如，已发送"
            /></label>
          </div>
        </div>
        <div v-else class="hint rules">
          <span v-if="c.include">必须包含 {{ c.include }}</span>
          <span v-if="c.exclude">不能包含 {{ c.exclude }}</span>
        </div>
        <div v-if="results[c.id]" class="result">
          <p class="danger-text" v-if="results[c.id].problem">{{ results[c.id].problem }}</p>
          <details v-if="results[c.id].answer" :open="results[c.id].passed === false">
            <summary>查看本次回答</summary>
            <Answer :text="results[c.id].answer" />
          </details>
        </div>
      </div>
      <p v-if="rows.length" class="hint">
        每题占 1 次运行额度。会读取绑定的资料，不执行 MCP 操作。使用远程模型时，测试问题也会发送给该模型。
      </p>
    </div>
    <template #footer>
      <button class="secondary" @click="exit">关闭</button>
      <template v-if="!running">
        <Btn class="secondary" v-if="dirty" :why="why" @click="save">保存测试集</Btn>
        <Btn class="primary" :why="why || (!rows.length ? '添加问题后即可测试' : '')" @click="run"
          ><Play />{{ dirty ? '保存并测试' : '运行测试' }}</Btn
        >
      </template>
      <button v-else class="secondary" @click="controller?.abort()"><Square />停止测试</button>
    </template>
  </Modal>
</template>
<style scoped>
.case {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow-wrap: anywhere;
}
.case-name {
  justify-content: flex-start;
  font-weight: 550;
}
.case-name:hover,
summary {
  color: var(--purple);
}
.up {
  transform: rotate(180deg);
}
.rules {
  margin-top: 6px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
}
.edit,
.result:not(:empty) {
  margin-top: 12px;
}
.result {
  font-size: 13px;
}
summary {
  cursor: pointer;
  margin: 8px 0;
}
.result :deep(.md-table),
.result :deep(pre) {
  overflow: auto;
}
.result :deep(table) {
  border-collapse: collapse;
  width: 100%;
}
.result :deep(:is(th, td)) {
  text-align: left;
  padding: 5px 7px;
  border: 1px solid var(--line);
}
</style>
