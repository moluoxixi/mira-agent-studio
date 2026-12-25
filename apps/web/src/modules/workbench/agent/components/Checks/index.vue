<script setup lang="ts">
import { computed, ref, onBeforeUnmount } from 'vue'
import { Plus, Play, Square, Trash2, ChevronDown, ListChecks } from '@lucide/vue'
import { same, scoreChecks } from '@mira/domain/types'
import { candidateQuestions, expectation, isRequired, type Question } from '@mira/domain/quality'
import type { Batch } from '@mira/domain/quality-report'
import { ui, close, toast, attempt } from '../../../../../composables/useUi'
import { team, state } from '../../../../../composables/useSession'
import { act, refresh } from '../../../../../composables/useWorkspace'
import { requestQuality } from '../../api'
import { clone } from '../../../../../utils/clone'
import { go } from '../../../../../router/navigation'
import Modal from '../../../../../components/Modal/index.vue'
import { QualityRule, QualityResult, QualityProgress } from '../../../../management/quality/ui'

const id = ui.payload.id,
  teamId = team.value.id
const agent = computed(() => team.value.agents.find((a) => a.id === id)!)
const rev = agent.value.rev,
  checkRev = ref(agent.value.checkRev || 0)
const rows = ref<Question[]>(clone(agent.value.checks || []))
const editing = ref(''),
  running = ref(false),
  batch = ref<Batch>(),
  candidates = ref<Question[]>([]),
  selected = ref<string[]>([])
let away = false
const dirty = computed(() => !same(rows.value, agent.value?.checks || []))
const completed = computed(() =>
  state.value.runs.filter(
    (r) =>
      r.agentId === id &&
      r.v === null &&
      r.qualityVersion == null &&
      r.currentDraft &&
      r.currentCheck &&
      r.rev === rev &&
      (r.checkRev === undefined || r.checkRev === checkRev.value),
  ),
)
const score = computed(() => (dirty.value ? undefined : scoreChecks(rows.value, completed.value)))
function lastCheck(id: string) {
  const run = completed.value.find((r) => r.checkId === id)
  if (!run) return '未测试'
  const status = run.status !== 'done' ? '未核验' : run.passed ? '通过' : '未通过'
  return '最近试跑 ' + run.id + ' · ' + status
}
const results = computed(() => new Map((dirty.value ? [] : batch.value?.results || []).map((r) => [r.id, r])))
const model = computed(() => state.value.providers.find((p) => p.id === agent.value?.draft.model))
const why = computed(() => {
  if (running.value) return '测试完成或停止后可以修改'
  if (candidates.value.length) return '请先确认加入候选题，或取消本次选择'
  if (ui.pending) return '正在保存，请稍候'
  if (agent.value?.rev !== rev || (agent.value.checkRev || 0) !== checkRev.value)
    return '草稿或测试集已更新，请重新打开测试集'
  for (const [i, s] of rows.value.entries()) {
    const label = '第 ' + (i + 1) + ' 题'
    if (!s.question.trim()) return label + '请填写测试问题'
    if (!s.include.length && !s.exclude.length && !s.rule) return label + '请填写检查词或选择业务规则'
    if (s.include.some((w) => s.exclude.includes(w))) return label + '的检查词互相冲突，请修改'
    if (
      s.include.length > 10 ||
      s.exclude.length > 10 ||
      [...s.include, ...s.exclude].some((w) => w.length > 80)
    )
      return label + '每栏最多 10 个词，每个词不超过 80 字'
    const r = s.rule
    if (r?.kind === 'fields' && r.fields.some((f) => !f.item.trim() || !f.field.trim() || !f.value.trim()))
      return label + '请补齐行名、列名和标准值'
    if (r?.kind === 'ask' && !r.field.trim()) return label + '请填写追问字段'
    if (r?.kind === 'exact' && !r.expected?.trim()) return label + '请填写标准答案'
    if (r?.kind === 'tool' && (!r.key.trim() || !r.operation.trim())) return label + '请填写模拟操作和编号'
  }
  return ''
})
const runWhy = computed(
  () =>
    why.value ||
    (!rows.value.length
      ? '添加问题后即可测试'
      : model.value?.provider !== 'local'
        ? '安全批跑仅支持本机模型，请切换模型并保存草稿'
        : !model.value.ready
          ? '请先安装并启用本机模型，再运行测试'
          : ''),
)
function add() {
  const key = crypto.randomUUID()
  rows.value.push({
    id: key,
    question: rows.value.length ? '' : agent.value.draft.starter,
    include: [],
    exclude: [],
  })
  editing.value = key
}
function suggest() {
  const cfg = agent.value.draft
  const services = cfg.services.map((b) => ({ s: team.value.services.find((s) => s.id === b.id), b }))
  const allowed = services.flatMap(({ s, b }) =>
    s?.enabled ? s.capabilities.filter((c) => b.caps.includes(c.id) && s.allowed.includes(c.id)) : [],
  )
  const library = services.some(
    ({ s, b }) =>
      s?.enabled &&
      s.knowledgeAccess !== 'none' &&
      ['knowledge', 'document', 'ragflow'].includes(s.type) &&
      b.caps.some((id) => s.allowed.includes(id)),
  )
  const tool = allowed.some((c) => c.kind === 'tool')
  candidates.value = candidateQuestions(
    [cfg.name, cfg.description, cfg.prompt, ...allowed.map((c) => c.name)].join(' '),
    library,
    tool,
  ).filter((c) => !rows.value.some((r) => r.question === c.question))
  selected.value = []
  if (!candidates.value.length) toast('当前候选题已全部加入题库')
}
function confirmQuestions() {
  const added = candidates.value
    .filter((c) => selected.value.includes(c.id))
    .map((c) => ({ ...clone(c), id: crypto.randomUUID() }))
  rows.value.push(...added)
  editing.value = added[0]?.id || ''
  candidates.value = []
}
function remove(i: number) {
  const c = rows.value[i]
  if (c.id.startsWith('qa-') && !window.confirm('这是已采纳的回归题，删除后关联反馈无法结案。确定移除吗？'))
    return
  rows.value.splice(i, 1)
  batch.value = undefined
  editing.value = ''
}
async function save() {
  if (why.value) return false
  if (!dirty.value) return true
  const ok = await act(
    { op: 'agent.checks', id, rev, checkRev: checkRev.value, checks: rows.value },
    '测试集已保存',
  )
  if (!ok || away) return false
  checkRev.value = agent.value.checkRev || 0
  rows.value = clone(agent.value.checks || [])
  batch.value = undefined
  editing.value = ''
  return true
}
async function stop() {
  await attempt(() => requestQuality({ team: teamId, op: 'stop', agent: id }))
}
async function run() {
  if (
    runWhy.value ||
    !confirm('请确认题面与样例已经脱敏。将逐题调用本机模型并保存报告，不会连接真实业务系统。')
  )
    return
  if (!(await save()) || away) return
  running.value = true
  batch.value = undefined
  editing.value = ''
  try {
    batch.value = await attempt(() =>
      requestQuality<Batch>({
        team: teamId,
        op: 'batch',
        agent: id,
        rev,
        checkRev: checkRev.value,
        confirm: true,
      }),
    )
    if (!away) await attempt(() => refresh())
  } finally {
    running.value = false
  }
}
function exit() {
  if (running.value && !window.confirm('测试尚未完成，关闭会停止测试。确定关闭？')) return
  if (dirty.value && !window.confirm('测试集还没保存，确定放弃修改吗？')) return
  close()
}
onBeforeUnmount(() => {
  away = true
  if (running.value) void stop()
})
</script>
<template>
  <Modal title="草稿测试集" :width="730" :exit="exit">
    <div class="stack">
      <div class="info">
        <strong>{{ agent.draft.name }} · 草稿 r{{ rev }} · 题集 v{{ checkRev }}</strong> 团队{{
          team.requireTests ? '要求通过测试' : '默认允许不测试'
        }}。标为必过的题必须全部通过。题面、样例和报告对团队编辑者可见，请使用虚构或已脱敏数据。
      </div>
      <div class="row wrap">
        <ListChecks class="purple" :size="18" /><strong>{{ rows.length }} / 100 题</strong>
        <small v-if="score && !running"
          >通过 {{ score.passed }} · 未通过 {{ score.failed }} · 未验证 {{ score.untested }}</small
        >
        <Btn
          class="text-btn push"
          :why="
            running
              ? '停止或完成试跑后可生成候选题'
              : rows.length >= 100
                ? '已达上限，移除一题后可生成候选题'
                : ''
          "
          @click="suggest"
          >生成候选题</Btn
        >
        <Btn
          class="text-btn"
          :why="running ? '停止或完成试跑后可添加' : rows.length >= 100 ? '已达上限，移除一题后可添加' : ''"
          @click="add"
          ><Plus />添加问题</Btn
        >
      </div>
      <div class="case stack small" v-if="candidates.length">
        <h3>候选题 · 待人工确认</h3>
        <p class="hint">
          按职责与已绑定能力生成，包含交接、错行和业务边界测试。选择适用的问题，核对标准后加入，再保存启用。
        </p>
        <label v-for="c in candidates" :key="c.id" class="pick-item" :class="{ on: selected.includes(c.id) }">
          <input type="checkbox" v-model="selected" :value="c.id" />
          <div>
            <strong>{{ c.question }}</strong>
            <p class="hint">{{ c.rule?.data }}</p>
            <p class="hint">{{ expectation(c) }}</p>
          </div>
        </label>
        <div class="row wrap">
          <button class="text-btn" @click="selected = candidates.map((c) => c.id)">全选</button>
          <button class="text-btn push" @click="candidates = []">取消</button>
          <Btn
            class="secondary sm"
            :why="
              !selected.length
                ? '勾选确认后的候选题即可加入'
                : selected.length + rows.length > 100
                  ? '题库上限 100 题，请减少选择'
                  : ''
            "
            @click="confirmQuestions"
            >确认加入 {{ selected.length }} 题</Btn
          >
        </div>
      </div>
      <div v-if="!rows.length" class="hint">请添加问题，或从候选题中选择合适的检查项。</div>
      <div v-for="(s, i) in rows" :key="s.id" class="case stack small">
        <div class="row">
          <button
            v-if="!running"
            class="case-name grow"
            @click="editing = editing === s.id ? '' : s.id"
            :aria-expanded="editing === s.id"
          >
            <ChevronDown :size="16" :class="{ up: editing === s.id }" /><span class="ellipsis"
              >{{ i + 1 }}. {{ s.question || '新问题' }}</span
            >
          </button>
          <span v-else class="grow ellipsis">{{ i + 1 }}. {{ s.question }}</span>
          <small>{{ isRequired(s, team.requireTests) ? '必过' : '选做' }}</small>
          <Btn class="ico" v-if="!running" tip="移除问题" @click="remove(i)"><Trash2 /></Btn>
        </div>
        <QualityRule v-if="editing === s.id && !running" :sample="s" />
        <p v-else class="hint">{{ expectation(s) }}</p>
        <details v-if="results.has(s.id)" :open="!results.get(s.id)?.passed">
          <summary :class="results.get(s.id)?.passed ? 'success' : 'danger-text'">
            {{
              results.get(s.id)?.passed
                ? '通过'
                : results.get(s.id)?.status === 'unknown'
                  ? '未核验'
                  : '未通过'
            }}
            · 查看本次回答
          </summary>
          <QualityResult :result="results.get(s.id)!" />
        </details>
        <small v-else-if="!dirty && !running">{{ lastCheck(s.id) }}</small>
      </div>
      <p class="hint">
        每题独立占用一次模型额度。只使用本机模型、公开团队技能和题中样例，模拟操作不会产生真实业务结果。
      </p>
      <QualityProgress v-if="running" :agent="id" />
      <button v-if="!running && !dirty && !ui.dirty" class="text-btn" @click="go('quality/' + id)">
        查看历史报告与版本对比
      </button>
    </div>
    <template #footer>
      <button class="secondary" @click="exit">关闭</button>
      <template v-if="!running">
        <Btn v-if="dirty" class="secondary" :why="why" @click="save">保存测试集</Btn>
        <Btn class="primary" :why="runWhy" @click="run"><Play />{{ dirty ? '保存并测试' : '运行测试' }}</Btn>
      </template>
      <button class="secondary" v-else @click="stop"><Square />停止测试</button>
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
  text-align: left;
  min-width: 0;
}
.case-name:hover,
summary {
  color: var(--purple);
}
.up {
  transform: rotate(180deg);
}
summary {
  cursor: pointer;
  font-size: 13px;
}
@media (max-width: 530px) {
  .case {
    padding: 12px;
  }
  .case .row {
    gap: 6px;
  }
}
</style>
