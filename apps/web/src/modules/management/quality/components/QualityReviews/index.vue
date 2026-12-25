<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { Agent } from '@mira/domain/types'
import {
  risks,
  dimensions,
  verdictNames,
  costLabel,
  type Policy,
  type AssessmentView,
  type Evidence,
  type QualityStatus,
} from '@mira/domain/quality-report'
import { requestQuality } from '../../api'
import { team, state } from '../../../../../composables/useSession'
import { ui, attempt } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { clone } from '../../../../../utils/clone'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{
  agent: Agent
  manage: boolean
  reviews: AssessmentView[]
  policy: Policy
  initial?: string
}>()
const emit = defineEmits<{ changed: [message: string]; unavailable: [] }>()
const draft = ref(clone(props.policy))
const pending = computed(() => (ui.pending ? '正在处理，请完成后再操作' : ''))
const key = ref(''),
  source = ref<Evidence>(),
  onlyPending = ref(false)
const selected = computed(() => props.reviews.find((r) => r.id === key.value))
const list = computed(() => props.reviews.filter((r) => !onlyPending.value || r.pending))
const local = computed(() =>
  state.value.providers.filter((m) => m.provider === 'local' && team.value.models.includes(m.id) && m.ready),
)
const empty = () => dimensions.map(() => ({ score: 0, reason: '' }))
const scores = ref(empty()),
  verdict = ref<QualityStatus>('unknown'),
  evidence = ref('')
const why = computed(
  () =>
    pending.value ||
    (!evidence.value.trim()
      ? '请填写事实依据或无法核验的原因'
      : scores.value.some(
            (s) => !Number.isInteger(s.score) || s.score < 0 || s.score > 100 || !s.reason.trim(),
          )
        ? '请为五个维度填写 0 到 100 的整数分数和具体理由'
        : ''),
)
watch(
  () => props.policy.rev,
  () => (draft.value = clone(props.policy)),
  { immediate: true },
)
watch(selected, (row) => {
  if (source.value && (!row?.canRead || !row.canReview || source.value.accessStamp !== row.accessStamp)) {
    if (props.initial && key.value) emit('unavailable')
    source.value = undefined
    key.value = ''
    scores.value = empty()
    evidence.value = ''
  }
})
onMounted(() => {
  const row = props.initial && props.reviews.find((r) => r.id === props.initial)
  if (row && row.canRead && row.canReview) void open(row)
})
async function configure() {
  if (
    props.policy.retestHours &&
    !window.confirm('保存会更新评审规则，需用户重新授权副本。请确认保留定期复测并已核对当前脱敏题集。')
  )
    return
  const result = await attempt(() =>
    requestQuality({
      ...draft.value,
      team: team.value.id,
      op: 'policy',
      agent: props.agent.id,
      confirm: true,
    }),
  )
  if (result) emit('changed', '抽查设置已保存，接收人或策略变更后请用户重新确认授权')
}
async function sample() {
  const result = await attempt(() =>
    requestQuality<{ count: number }>({ team: team.value.id, op: 'sample', agent: props.agent.id }),
  )
  if (result) emit('changed', '本次选中 ' + result.count + ' 条回答')
}
async function open(row: AssessmentView) {
  const id = team.value.id,
    user = state.value.me.id,
    initial = props.initial
  const value = await attempt(() => requestQuality<Evidence>({ team: id, op: 'evidence', runId: row.id }))
  if (team.value.id !== id || state.value.me.id !== user || initial !== props.initial) return
  if (
    !value?.accessStamp ||
    value.accessStamp !== row.accessStamp ||
    value.runId !== row.id ||
    !props.reviews.some(
      (r) => r.id === row.id && r.canRead && r.canReview && r.accessStamp === value.accessStamp,
    )
  ) {
    if (props.initial) emit('unavailable')
    return
  }
  scores.value = empty()
  source.value = value
  key.value = row.id
  verdict.value = 'unknown'
  evidence.value = ''
}
async function submit() {
  const row = selected.value
  if (!row) return
  const result = await attempt(() =>
    requestQuality({
      team: team.value.id,
      op: 'human',
      runId: row.id,
      dimensions: scores.value,
      final: row.pending,
      verdict: verdict.value,
      evidence: evidence.value,
      accessStamp: source.value?.accessStamp,
    }),
  )
  if (result) {
    source.value = undefined
    key.value = ''
    emit('changed', row.pending ? '已保存最终裁定' : '人工意见已保存')
  }
}
async function judge(row: AssessmentView) {
  const result = await attempt(() =>
    requestQuality<{ error?: string }>({ team: team.value.id, op: 'ai', runId: row.id }),
  )
  if (result) emit('changed', result.error || 'AI 评分已记录')
}
</script>
<template>
  <section v-if="manage" class="web-card stack">
    <div class="row wrap">
      <h3>风险抽样</h3>
      <small>规则 v{{ policy.rev }} · 同一回答按编号稳定抽取</small>
    </div>
    <p class="hint">
      每类填写抽取比例，0 表示不抽。优先按投诉、低分、无法核验、普通回答分类。委托不进入共享抽查名单。
    </p>
    <div class="rates">
      <label class="field" v-for="(label, k) in risks" :key="k"
        ><span>{{ label }}（%）</span>
        <input type="number" min="0" max="100" step="1" v-model.number="draft[k]"
      /></label>
    </div>
    <div class="form-cols">
      <label class="field"
        ><span>复核人</span
        ><select v-model="draft.reviewer">
          <option value="">由我复核</option>
          <option
            v-for="m in team.members.filter((m) => !m.digital && m.role !== 'member')"
            :key="m.id"
            :value="m.id"
          >
            {{ m.name }}
          </option>
        </select></label
      >
      <label class="field"
        ><span>抽查频率</span
        ><select v-model.number="draft.reviewHours">
          <option :value="0">仅手动</option>
          <option :value="1">每小时</option>
          <option :value="24">每天</option>
          <option :value="168">每周</option>
          <option :value="720">每 30 天</option>
        </select></label
      >
      <label class="field"
        ><span>AI 辅助评审</span
        ><select v-model="draft.model">
          <option value="">仅人工复核</option>
          <option v-for="m in local" :key="m.id" :value="m.id">{{ m.name }} · 本机</option>
        </select></label
      >
    </div>
    <p class="info">
      评审仅使用原用户在工作台明确授权的脱敏问题和回答。规则变更后需重新授权。每次 AI
      评审独立计费，评分只表示报告质量。
    </p>
    <div class="row wrap">
      <Btn class="primary" :why="pending" @click="configure">保存抽查设置</Btn>
      <Btn class="secondary" :why="pending || (!policy.rev && '请先保存抽查设置')" @click="sample"
        >按已保存规则抽样</Btn
      >
      <small v-if="policy.nextReview">下次抽查 {{ dateTime(policy.nextReview) }}</small>
    </div>
    <p class="info warn" v-if="policy.warning">{{ policy.warning }}</p>
  </section>
  <section class="web-card stack">
    <div class="row wrap">
      <h3>评审记录</h3>
      <small>{{ reviews.length }} 条 · {{ reviews.filter((r) => r.disagreement).length }} 条有分歧</small>
      <label class="row push"><input type="checkbox" v-model="onlyPending" />仅待裁定</label>
    </div>
    <p class="hint">
      评分跨过 70 分界线、总分相差至少 15 分或单项相差至少 25 分时转人工裁定。证据不足时请选“无法核验”。
    </p>
    <p class="info" v-if="!list.length">没有可查看的样本。请由负责人保存抽查设置并抽样。</p>
    <article v-for="record in list" :key="record.id" class="stack small item">
      <div class="row wrap">
        <strong>v{{ record.version }} · {{ risks[record.risk] }}</strong
        ><span class="chip">{{
          record.pending ? '分歧待裁定' : record.verdict ? verdictNames[record.verdict] : '待核实'
        }}</span>
        <small>{{ record.ruleVersion }}</small>
      </div>
      <p class="hint">{{ dateTime(record.at) }} · {{ record.id }}</p>
      <p class="danger-text" v-if="record.error">{{ record.error }}</p>
      <p v-if="!record.canRead" class="hint">仅显示抽查状态。请原用户在工作台授权脱敏副本后再评审。</p>
      <details v-for="(o, i) in record.history" :key="i">
        <summary>
          {{ o.kind === 'ai' ? 'AI 辅助' : o.kind === 'human' ? '人工意见' : '最终裁定' }} · {{ o.by }} ·
          {{ o.score }} 分 · {{ dateTime(o.at) }}
        </summary>
        <div class="stack small history">
          <p>
            {{ o.ruleVersion }}
            {{ o.model ? '· ' + o.model + ' · ' + costLabel(o.cost) + ' · ' + o.runId : '' }}
          </p>
          <p v-for="(s, j) in o.dimensions" :key="j">
            <strong>{{ dimensions[j] }} {{ s.score }} 分</strong> · {{ s.reason }}
          </p>
          <p v-if="o.verdict">事实核对 · {{ verdictNames[o.verdict] }} · {{ o.evidence }}</p>
        </div>
      </details>
      <div class="row wrap">
        <Btn
          class="secondary sm"
          :why="pending || (!record.canReview && '请原用户授权脱敏副本，并由指定复核人操作')"
          @click="open(record)"
          >{{ record.pending ? '核对分歧并裁定' : '人工复核' }}</Btn
        >
        <Btn
          class="secondary sm"
          :why="
            pending ||
            (record.pending
              ? '请先完成人工裁定'
              : !record.canAI
                ? '请先设置本机评审模型，再由原用户授权该模型读取副本'
                : '')
          "
          @click="judge(record)"
          >AI 辅助评审</Btn
        >
      </div>
    </article>
  </section>
  <Modal
    v-if="selected && source"
    :width="680"
    :title="selected.pending ? '分歧裁定' : '人工复核'"
    :exit="() => (key = '')"
  >
    <div class="stack">
      <p class="info">
        {{ source.redacted ? '获准的脱敏副本' : '本人原回答' }} ·
        评分和事实核对分别记录。请勿在理由中复制业务原文。
      </p>
      <div class="material">
        <strong>问题</strong>
        <p>{{ source.question }}</p>
        <strong>回答</strong>
        <p>{{ source.answer }}</p>
        <p v-for="s in source.details">{{ s }}</p>
      </div>
      <template v-if="selected.pending">
        <div v-for="o in selected.history.slice(-2)" class="info">
          <strong>{{ o.kind === 'ai' ? '模型' : '人工' }} · {{ o.score }} 分</strong>
          <p v-for="(s, j) in o.dimensions">{{ dimensions[j] }} {{ s.score }} 分 · {{ s.reason }}</p>
        </div>
      </template>
      <div v-for="(s, j) in scores" :key="j" class="rating">
        <label class="field"
          ><span>{{ dimensions[j] }}</span
          ><input type="number" min="0" max="100" step="1" v-model.number="s.score"
        /></label>
        <label class="field"><span>具体理由</span><input v-model="s.reason" maxlength="300" /></label>
      </div>
      <label class="field"
        ><span>独立事实核对</span
        ><select v-model="verdict">
          <option v-for="(label, k) in verdictNames" :key="k" :value="k">{{ label }}</option>
        </select></label
      >
      <label class="field"
        ><span>核对依据或无法核验的原因</span><textarea rows="2" v-model="evidence" maxlength="400" />
      </label>
    </div>
    <template #footer
      ><button class="secondary" @click="key = ''">取消</button>
      <Btn class="primary" :why="why" @click="submit">{{
        selected.pending ? '提交最终裁定' : '保存人工意见'
      }}</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.rates {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(145px, 100%), 1fr));
  gap: 12px;
}
.item {
  border-top: 1px solid var(--line);
  padding-top: 14px;
  overflow-wrap: anywhere;
}
.history,
.material {
  padding: 12px;
  background: var(--muted);
  border-radius: 10px;
  font-size: 13px;
}
.material {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 260px;
  overflow: auto;
}
.material p {
  margin: 6px 0 12px;
}
summary {
  color: var(--purple);
  cursor: pointer;
  font-size: 13px;
}
.rating {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 10px;
}
</style>
