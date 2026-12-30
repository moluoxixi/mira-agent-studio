<script setup lang="ts">
import { NProgress, NTable } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { can, explain } from '../../../../../utils/request/platform.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { leave } from '../../../../../router/navigation.ts'
import { moment, pendingReason, protectChanges, useSubmission } from '../../../governance/public.ts'
import { useCompletedJob } from '../../../runs/public.ts'
import { JobChoice } from '../../../runs/ui.ts'
import {
  startBatch,
  resumeBatch,
  correctRow,
  listBatches,
  batchProgress,
  previewSource,
} from '../../client.ts'

const { run, busy, error, success } = useOperation()
const submit = useSubmission()
const { job, items, titles, loadJob } = useCompletedJob()
const batches = ref<Awaited<ReturnType<typeof listBatches>>>()
const progress = ref<Awaited<ReturnType<typeof batchProgress>>>()
const corrected = ref<Awaited<ReturnType<typeof correctRow>>>()
const file = ref('')
const table = ref('')
const sourcePreview = ref<Awaited<ReturnType<typeof previewSource>>>()
const sourceError = ref('')
const attachments = computed(() => batches.value?.files.filter((source) => source.tables.length > 0) ?? [])
const hasSource = computed(() => !!(batches.value?.tables.length || attachments.value.length))
const defaultSource = computed(() =>
  !batches.value?.tables.length && attachments.value.length === 1 ? attachments.value[0]!.fileId : '',
)
const tables = computed(
  () =>
    (file.value
      ? batches.value?.files.find((item) => item.fileId === file.value)?.tables
      : batches.value?.tables) ?? [],
)
watch(tables, (names) => {
  table.value = names.length === 1 ? names[0]! : ''
})
function sourceName(fileId?: string) {
  if (!fileId) return '任务问题'
  return batches.value?.files.find((item) => item.fileId === fileId)?.name ?? '原任务附件'
}
const from = ref<number | ''>('')
const to = ref<number | ''>('')
const size = ref(20)
watch([job, file, table], async ([selected, fileId, name], _, onCleanup) => {
  sourcePreview.value = undefined
  sourceError.value = ''
  from.value = to.value = ''
  if (!selected || !name || !can('verification.start') || !can('verification.progress')) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const next = await previewSource(
      { jobId: selected.jobId, attemptId: selected.attemptId, fileId: fileId || undefined, table: name },
      controller.signal,
    )
    if (!controller.signal.aborted) sourcePreview.value = next
  } catch (cause) {
    if (!controller.signal.aborted) sourceError.value = explain(cause)
  }
})
const startReason = computed(() => {
  const count = sourcePreview.value?.totalRows ?? 0
  return (
    (busy.value && pendingReason) ||
    (!hasSource.value && '没有可用表格，请更换任务或检查表头和编号后重新提交任务。') ||
    (!tables.value.length && '请选择有可用表格的来源。') ||
    (!table.value && '请先选择要核验的工作表。') ||
    (sourceError.value && '原表读取失败，请检查权限后刷新任务。') ||
    (!count && '正在读取原表，请等待预览完成。') ||
    (from.value !== '' && to.value !== '' && from.value > to.value && '请将结束行调整到起始行之后。') ||
    ([from.value, to.value].some((v) => v !== '' && (!Number.isInteger(v) || v < 1 || v > count)) &&
      '请填写所选工作表内的数据行号。') ||
    ((!Number.isInteger(size.value) || size.value < 1 || size.value > 1000) && '请填写 1 到 1000 行。')
  )
})
const labels: Record<string, string> = {
  id: '编号',
  state: '状态',
  amountFen: '金额（分）',
  refundFen: '退款（分）',
  quantity: '数量',
  unit: '单位',
}
const states: Record<string, string> = {
  confirmed: '一致',
  deviation: '有偏差',
  indeterminate: '无法判定',
  corrected: '已登记校正',
}
const reasons: Record<string, string> = {
  matched: '逐项相符',
  source_incomplete: '原始信息不完整',
  ambiguous_source: '原表编号重复',
  ambiguous_answer: '回答中缺失、重复或含糊',
  different_fields_or_units: '字段或单位不同',
  different_value: '同一编号的值不同',
  authorized_correction: '已按原表登记',
}
protectChanges(
  () =>
    file.value !== defaultSource.value ||
    (tables.value.length > 1 && !!table.value) ||
    from.value !== '' ||
    to.value !== '',
)
async function inspect(id: string) {
  progress.value = undefined
  corrected.value = undefined
  progress.value = await batchProgress(id)
}
function chooseBatch(batch: string) {
  if (batch && batch !== progress.value?.batchId && !busy.value) void run(() => inspect(batch))
}
async function load(id?: string) {
  progress.value = undefined
  corrected.value = undefined
  batches.value = undefined
  file.value = ''
  table.value = ''
  from.value = to.value = ''
  const selected = await loadJob(id)
  if (!selected) return
  batches.value = await listBatches(selected.jobId)
  file.value = defaultSource.value
  const first = batches.value.items[0]
  if (first && can('verification.progress')) await inspect(first.batchId)
}
async function changeJob() {
  if (busy.value || !leave()) return
  await run(() => load(''))
  await nextTick()
  document.getElementById('quality-job')?.focus()
}
function begin() {
  if (!job.value || !table.value || startReason.value) return
  const { jobId, attemptId } = job.value
  void run(async () => {
    const result = await submit(startBatch, {
      jobId,
      attemptId,
      ruleVersion: 'rows-v1',
      fileId: file.value || undefined,
      table: table.value,
      fromRow: from.value === '' ? undefined : from.value,
      toRow: to.value === '' ? undefined : to.value,
      batchSize: size.value,
    })
    from.value = to.value = ''
    batches.value = await listBatches(jobId)
    file.value = defaultSource.value
    await inspect(result.batchId)
  }, '已建立核验批次，请查看实际覆盖范围。')
}
function resume() {
  const batch = progress.value
  if (!batch || !job.value) return
  const { jobId } = job.value
  void run(async () => {
    await submit(resumeBatch, {
      batchId: batch.batchId,
      expectedRevision: batch.revision,
      batchSize: size.value,
    })
    batches.value = await listBatches(jobId)
    await inspect(batch.batchId)
  }, '本批次的核验进度已更新。')
}
function correct(dataRow: number, line: number) {
  const batch = progress.value
  if (!batch || !window.confirm('按原表第 ' + line + ' 行登记校正？原始数据和最终答案都会保留。')) return
  void run(async () => {
    const result = await submit(correctRow, {
      batchId: batch.batchId,
      expectedRevision: batch.revision,
      dataRow,
    })
    await inspect(batch.batchId)
    corrected.value = result
  }, '已保存校正依据，原始答案保持不变。')
}
async function more() {
  const batch = progress.value
  if (!batch) return
  const result = await batchProgress(batch.batchId, batch.items.at(-1)?.dataRow)
  if (batch.revision !== result.revision) return inspect(batch.batchId)
  progress.value = { ...result, items: [...batch.items, ...result.items] }
}
onMounted(() => run(() => load()))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>明细核验</h1>
        <p>以原表编号逐行对照回答。重复编号、字段缺失或单位不符时需要人工核对。</p>
      </div>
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
    <template v-if="job && batches">
      <form
        v-if="can('verification.start') && can('verification.progress')"
        class="p-panel p-stack"
        @submit.prevent="begin"
      >
        <h2>新建核验 · 原表与范围</h2>
        <p class="p-muted">
          支持 CSV、制表符分隔的表格和 Excel 可见工作表。首行为表头，数据行从 1
          开始。范围留空时核验当前工作表的全部数据行。
        </p>
        <div v-if="hasSource" class="p-form">
          <label class="p-field"
            >原表来源<BaseSelect
              v-model:value="file"
              :options="[
                ...(batches.tables.length ? [{ value: '', label: '任务问题中的表格' }] : []),
                ...(!batches.tables.length && attachments.length > 1
                  ? [{ value: '', label: '请选择附件' }]
                  : []),
                ...attachments.map((item) => ({ value: item.fileId, label: item.name })),
              ]"
          /></label>
          <label v-if="tables.length > 1 || (tables[0] && tables[0] !== 'Sheet1')" class="p-field"
            >工作表
            <BaseSelect
              v-model:value="table"
              required
              :options="[
                ...(tables.length > 1 ? [{ value: '', label: '请选择工作表' }] : []),
                ...tables.map((name) => ({ value: name, label: name })),
              ]"
            />
          </label>
          <label class="p-field">起始数据行<BaseNumber v-model="from" :min="1" placeholder="首行" /></label>
          <label class="p-field">结束数据行<BaseNumber v-model="to" :min="1" placeholder="末行" /></label>
          <label class="p-field"
            >每次处理行数<BaseNumber v-model="size" :min="1" :max="1000" required
          /></label>
        </div>
        <div v-if="sourcePreview" class="p-stack">
          <p>
            <strong>原表预览 · {{ sourcePreview.table }}</strong
            >　共 {{ sourcePreview.totalRows }} 行，显示前 {{ sourcePreview.samples.length }} 行
          </p>
          <div class="p-table">
            <NTable>
              <thead>
                <tr>
                  <th>原始行号</th>
                  <th v-for="name in sourcePreview.columns" :key="name">{{ name }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in sourcePreview.samples" :key="row.sourceRow">
                  <td>{{ row.sourceRow }}</td>
                  <td v-for="(value, index) in row.cells" :key="index">{{ value || '空值' }}</td>
                </tr>
              </tbody>
            </NTable>
          </div>
          <p v-if="sourcePreview.skippedColumns" class="p-muted">
            另有 {{ sourcePreview.skippedColumns }} 列未识别。含这些列的行需要人工核对。
          </p>
        </div>
        <p v-else-if="sourceError" class="p-error" role="alert">{{ sourceError }}</p>
        <p v-else-if="table" class="p-muted" role="status">正在读取原表…</p>
        <p v-else-if="!hasSource" role="status">
          此任务没有可核验的原表。请选择包含表格的任务，或检查原表的表头、编号和文件格式后重新提交。
        </p>
        <div class="p-actions">
          <Btn v-if="!hasSource" :why="busy && pendingReason" @click="changeJob">换一个任务</Btn>
          <Btn attr-type="submit" type="primary" :why="startReason">开始核验</Btn>
        </div>
      </form>
      <div v-if="batches.items.length && can('verification.progress')" class="p-row">
        <label for="batch">已选批次</label>
        <BaseSelect
          id="batch"
          :value="progress?.batchId ?? ''"
          @update:value="chooseBatch"
          :why="busy && pendingReason"
          :options="[
            ...(!progress ? [{ value: '', label: busy ? pendingReason : '请选择核验批次' }] : []),
            ...batches.items.map((item) => ({
              value: item.batchId,
              label:
                sourceName(item.fileId) +
                ' · ' +
                item.table +
                ' · ' +
                moment(item.createdMs) +
                ' · 全表 ' +
                item.totalRows +
                ' 行 · ' +
                item.batchId.slice(-8),
            })),
          ]"
        />
      </div>
      <section v-if="progress" class="p-panel p-stack">
        <div class="p-between">
          <h2>
            {{
              progress.passed
                ? '已选批次整表一致'
                : !progress.complete
                  ? '本批次尚未完成'
                  : '已完成所选范围，全表未通过'
            }}
          </h2>
          <Btn
            v-if="!progress.complete && can('verification.resume')"
            type="primary"
            :why="
              (busy && pendingReason) ||
              ((!Number.isInteger(size) || size < 1 || size > 1000) && '请填写 1 到 1000 行。')
            "
            @click="resume"
            >继续核验</Btn
          >
        </div>
        <p v-if="progress.extraAnswerRows" class="p-error" role="alert">
          回答里还有 {{ progress.extraAnswerRows }} 行编号在原表中找不到，不能判定整表一致。
        </p>
        <p>
          已选批次 {{ progress.batchId.slice(-8) }} · {{ sourceName(progress.fileId) }} ·
          {{ progress.table }} · 第 {{ progress.firstRow }} 至 {{ progress.lastRow }} 数据行
        </p>
        <NProgress
          :percentage="progress.totalRows ? Math.round((progress.processed / progress.totalRows) * 100) : 0"
          :show-indicator="false"
          aria-label="全表核验进度"
        />
        <p>
          全表已核验 {{ progress.processed }} / {{ progress.totalRows }} 行
          <span v-if="progress.pending">
            · 待处理第 {{ progress.pending.first }} 至 {{ progress.pending.last }} 数据行</span
          >
        </p>
        <div class="p-row">
          <span v-for="(label, key) in states" :key="key" class="p-badge"
            >{{ label }} {{ progress.counts[key as keyof typeof progress.counts] ?? 0 }}</span
          >
        </div>
        <div v-if="corrected" class="p-row">
          <strong>数据行 {{ corrected.dataRow }} · 校正内容</strong>
          <span v-for="(value, key) in corrected.fields" :key="key">{{ labels[key] }} {{ value }}</span>
        </div>
        <div class="p-table">
          <NTable>
            <thead>
              <tr>
                <th>数据行</th>
                <th>原始行号</th>
                <th>结果</th>
                <th>依据</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in progress.items" :key="row.dataRow">
                <td>{{ row.dataRow }}</td>
                <td>{{ row.sourceRow }}</td>
                <td :class="{ difference: row.state === 'deviation' }">{{ states[row.state] }}</td>
                <td>{{ reasons[row.reason] }}</td>
                <td>
                  <Btn
                    v-if="row.state === 'deviation' && can('verification.correct')"
                    :why="busy && pendingReason"
                    @click="correct(row.dataRow, row.sourceRow)"
                    >按原表校正</Btn
                  >
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
        <Btn v-if="progress.items.length < progress.processed" :why="busy && pendingReason" @click="run(more)"
          >加载更多行</Btn
        >
      </section>
      <p v-else-if="!busy && !batches.items.length" class="p-muted">此任务还没有核验记录。</p>
    </template>
    <p v-else-if="!busy && !error" class="p-muted">
      {{
        items.length
          ? '请选择一份包含原表的已完成任务。'
          : '请输入包含原表的已完成任务编号，或先在工作台提交一份包含表格的任务。'
      }}
    </p>
  </div>
</template>

<style scoped>
.difference {
  color: var(--red);
  font-weight: 600;
}
td:first-child,
td:nth-child(2) {
  font-variant-numeric: tabular-nums;
}
</style>
