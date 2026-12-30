<script setup lang="ts">
import { NInput } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, ref } from 'vue'
import { can } from '../../../../../utils/request/platform.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { go, leave } from '../../../../../router/navigation.ts'
import { moment, pendingReason, protectChanges, useSubmission } from '../../../governance/public.ts'
import { useCompletedJob } from '../../../runs/public.ts'
import { JobChoice } from '../../../runs/ui.ts'
import {
  createSample,
  feedbackHistory,
  listFeedback,
  retestTargets,
  reviewFeedback,
  runSample,
  submitFeedback,
} from '../../client.ts'
import RetestHistory from '../../components/RetestHistory/index.vue'

type Case = Awaited<ReturnType<typeof listFeedback>>[number]
const { run, busy, error, success } = useOperation()
const submit = useSubmission()
const { job, items, titles, loadJob } = useCompletedJob()
const cases = ref<Case[]>([])
const review = ref<Case>()
const rule = ref('receipt-v1')
const evidence = ref<Awaited<ReturnType<typeof feedbackHistory>>>()
const targets = computed(() => {
  const available = job.value
    ? [job.value, ...items.value.filter((item) => item.agentId === job.value?.agentId)]
    : []
  return retestTargets(available, evidence.value?.runs ?? [])
})
const score = ref<number | ''>('')
const decision = ref('confirmed')
const category = ref('')
const comment = ref('')
const labels: Record<string, string> = {
  incorrect: '内容有误',
  incomplete: '缺少信息',
  unclear: '表述不清',
  helpful: '有帮助',
}
const states: Record<string, string> = {
  confirmed: '已核实',
  disputed: '有争议',
  insufficient: '证据不足',
  open: '待核实',
  sample_created: '已生成复测样例',
}
protectChanges(() => !!(category.value || comment.value || review.value))
async function load(id?: string) {
  cases.value = []
  evidence.value = undefined
  category.value = comment.value = ''
  review.value = undefined
  const selected = await loadJob(id)
  if (selected) cases.value = await listFeedback(selected.jobId)
}
async function inspect(item: Case) {
  evidence.value = undefined
  const result = await feedbackHistory(item.caseId)
  if (
    result.attemptId !== item.attemptId ||
    result.originalVersion !== item.version ||
    result.basisId !== job.value?.basisId
  )
    throw new Error('反馈依据已经变化，请重新打开任务。')
  evidence.value = result
}
function retest(item: Case, targetJobId: string) {
  const original = job.value
  const target = targets.value.find((entry) => entry.jobId === targetJobId)
  const current = evidence.value
  if (!original || !target || !current || current.caseId !== item.caseId) return
  if (
    !window.confirm(
      target.pending
        ? '按版本 ' + target.version + ' 的原任务核对上次复测结果？'
        : '将合成题和版本 ' + target.version + ' 的指令发给已授权模型复测？本次调用会按实际用量计费。',
    )
  )
    return
  void run(async () => {
    try {
      const receipt = await submit(runSample, {
        caseId: item.caseId,
        expectedRevision: current.revision,
        targetJobId,
      })
      if (
        receipt.promotable ||
        receipt.version !== target.version ||
        receipt.caseId !== item.caseId ||
        !['matched', 'deviation'].includes(receipt.state)
      )
        throw new Error('复测回执异常，请重新查看记录。')
    } finally {
      evidence.value = undefined
      cases.value = await listFeedback(original.jobId)
      await inspect(item)
    }
  }, '已记录本版本的合成题核验结果。')
}
function startReview(item: Case) {
  review.value = item
  score.value = ''
  decision.value = 'confirmed'
}
function feedback() {
  if (!job.value || !can('quality.submit') || !Object.hasOwn(labels, category.value)) return
  const { jobId, attemptId } = job.value
  void run(async () => {
    await submit(submitFeedback, {
      jobId,
      attemptId,
      category: category.value,
      comment: comment.value.trim() || undefined,
    })
    category.value = comment.value = ''
    cases.value = await listFeedback(jobId)
  }, '反馈已记录。')
}
function decide(item: Case, sample: boolean) {
  const jobId = job.value?.jobId
  if (!jobId) return
  const fields = { caseId: item.caseId, expectedRevision: item.revision }
  void run(
    async () => {
      if (sample) {
        const result = await submit(createSample, { ...fields, rule: rule.value })
        if (result.scope !== 'synthetic' || result.modelAuthorized)
          throw new Error('样例用途不符合预期，请核对授权。')
      } else {
        await submit(reviewFeedback, { ...fields, decision: decision.value, score: score.value })
        review.value = undefined
      }
      cases.value = await listFeedback(jobId)
      evidence.value = undefined
      if (can('quality.history')) await inspect(item)
    },
    sample ? '已生成合成复测样例。未向模型发送任务原文。' : '核实结论已记录。',
  )
}
onMounted(() => run(() => load()))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>回答质量</h1>
        <p>基于本人任务的最终答案反馈问题，核实后可生成独立复测样例。</p>
      </div>
      <Btn
        v-if="
          can('capabilities.terms') || can('capabilities.aliases') || can('capabilities.reviewDescription')
        "
        :why="busy && pendingReason"
        @click="go('catalog')"
        >核对能力说明与口径</Btn
      >
    </div>
    <JobChoice
      :items="items"
      :titles="titles"
      :selected="job?.jobId"
      :question="job?.text"
      :why="busy && pendingReason"
      @select="(id) => leave() && run(() => load(id))"
    />
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <p v-if="success" class="p-success" role="status">{{ success }}</p>
    <template v-if="job">
      <div class="p-grid">
        <section class="p-panel p-stack">
          <h2>最终答案 · 版本 {{ job.version }}</h2>
          <p class="p-muted">{{ titles.get(job.basisId) ?? job.agentId }} · 第 {{ job.round }} 轮</p>
          <p class="answer">{{ job.answer?.text }}</p>
          <details>
            <summary>查看原问题</summary>
            <p class="answer">{{ job.text }}</p>
          </details>
        </section>
        <form v-if="can('quality.submit')" class="p-panel p-stack" @submit.prevent="feedback">
          <h2>给出反馈</h2>
          <label class="p-field"
            >反馈类型
            <BaseSelect v-model:value="category" required :options="{ '': '请选择反馈类型', ...labels }" />
          </label>
          <label class="p-field"
            >补充说明（选填）<NInput
              type="textarea"
              v-model:value="comment"
              maxlength="2000"
              placeholder="指出需要核实的句子或数据，请勿填写密钥。"
            />
          </label>
          <div class="p-actions">
            <Btn
              type="primary"
              attr-type="submit"
              :why="(busy && pendingReason) || (!category && '请先选择反馈类型。')"
              >提交反馈</Btn
            >
          </div>
        </form>
      </div>
      <section class="p-panel p-stack">
        <h2>核实记录</h2>
        <p v-if="!cases.length" class="p-muted">这次任务还没有反馈。</p>
        <article v-for="item in cases" :key="item.caseId" class="p-stack">
          <div class="p-between">
            <div class="p-row">
              <strong>{{ labels[item.category] }}</strong><span class="p-muted">{{
                moment(item.createdMs)
              }}</span
              ><span class="p-badge">{{ states[item.state] }}</span>
            </div>
            <template v-if="job.attemptId === item.attemptId">
              <Btn
                v-if="item.state === 'open' && can('quality.review')"
                :why="(busy && pendingReason) || (!!review && '请先完成或取消当前核实。')"
                @click="startReview(item)"
                >核实</Btn
              >
              <div class="p-actions">
                <template v-if="item.state === 'confirmed' && can('quality.retest')">
                  <label class="p-field"
                    >合成题规则<BaseSelect
                      v-model:value="rule"
                      :options="[
                        { value: 'receipt-v1', label: '受理与办成' },
                        { value: 'citation-v1', label: '条款与出处' },
                      ]"
                  /></label>
                  <Btn :why="busy && pendingReason" @click="decide(item, true)">生成合成复测样例</Btn>
                </template>
                <Btn
                  v-if="can('quality.history')"
                  :why="busy && pendingReason"
                  @click="run(() => inspect(item))"
                  >查看核实依据</Btn
                >
              </div>
            </template>
            <span v-else class="p-muted">历史执行记录</span>
          </div>
          <form v-if="review?.caseId === item.caseId" class="p-row" @submit.prevent="decide(item, false)">
            <label class="p-field"
              >核实结论<BaseSelect
                v-model:value="decision"
                :options="[
                  { value: 'confirmed', label: '已核实' },
                  { value: 'disputed', label: '有争议' },
                  { value: 'insufficient', label: '证据不足' },
                ]"
            /></label>
            <label class="p-field"
              >评分（0 至 100）<BaseNumber v-model="score" :min="0" :max="100" required
            /></label>
            <Btn :why="busy && pendingReason" @click="review = undefined">取消</Btn>
            <Btn
              type="primary"
              attr-type="submit"
              :why="(busy && pendingReason) || (!Number.isInteger(score) && '请填写 0 到 100 之间的整数。')"
              >记录结论</Btn
            >
          </form>
          <RetestHistory
            v-if="evidence?.caseId === item.caseId"
            :evidence="evidence"
            :targets="targets"
            :busy="busy"
            @run="(id) => retest(item, id)"
          />
        </article>
      </section>
    </template>
    <p v-else-if="!busy && !error" class="p-muted">暂无已完成的任务。请先在工作台完成一次提问。</p>
  </div>
</template>

<style scoped>
.answer {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 270px;
  overflow: auto;
  line-height: 1.8;
}
article {
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
summary {
  cursor: pointer;
  color: var(--accent);
}
</style>
