<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Download } from '@lucide/vue'
import type { JobDetail, JobFile } from '@mira/contracts/jobs/platform'
import { can, principal, requestId } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { download } from '../../../../../utils/files/download'
import {
  inspectReport,
  reportAction,
  type IntakeReport,
  type ReportAction,
} from '../../../../resources/authoring/public'
import { jobFile } from '../../client'

const props = defineProps<{ job: JobDetail }>()
const emit = defineEmits<{ changed: [] }>()
const report = ref<IntakeReport>()
const list = ref<HTMLOListElement>()
const { busy, error, run } = useOperation()
const controller = new AbortController()
const { signal } = controller
onBeforeUnmount(() => controller.abort())
const label = (n: number) => String(n).padStart(2, '0')
const missing = computed(() => report.value?.missing ?? [])
const batch = computed(() =>
  !missing.value.includes(13) ? '第 1 批' : missing.value.length === 1 ? '第 2 批' : '两批原件',
)
const rows = computed(() => report.value?.items.map((item, i) => ({ ...item, file: props.job.files?.[i] })))
const canAct = computed(() => can('intakes.confirm') && can('jobs.submit') && can('models.use'))
const reason = computed(() =>
  busy.value
    ? '正在核对任务，请稍候'
    : !canAct.value
      ? '请联系管理员开通材料确认、任务提交和模型使用权限'
      : missing.value.length
        ? '请重新整理' + batch.value + '，核对缺失项后再确认全部 13 份'
        : report.value?.phase !== 'approved'
          ? '请核对并确认全部 13 份'
          : false,
)
const waiting = computed(() => props.job.state === 'waiting')
const stages = {
  both: '正在整理第 1 批',
  first: '正在重新整理第 1 批',
  last: '正在整理第 2 批',
  review: '请核对本轮依据',
  approved: '已确认全部 13 份，等待生成',
  report: '正在生成报表',
  incomplete: '报表缺件，尚未交付',
  done: '已生成 · 已纳入 13/13 份',
}

onMounted(() =>
  run(async () => {
    const current = await inspectReport(props.job, signal)
    if (!signal.aborted) report.value = current
  }),
)
function act(operation: ReportAction) {
  const current = report.value
  if (!current || !waiting.value || !canAct.value) return
  const allowed = missing.value.length ? 'rebuild' : current.phase === 'approved' ? 'generate' : 'approve'
  if (operation !== allowed) return
  return run(async () => {
    report.value = undefined
    await reportAction(requestId(), current, operation, signal)
    if (!signal.aborted) emit('changed')
  })
}
function save(file: JobFile) {
  const user = principal.value
  return run(async () => {
    try {
      const blob = await jobFile(props.job.jobId, file, signal)
      if (!signal.aborted && user === principal.value) download(file.name, blob)
    } catch (cause) {
      report.value = undefined
      throw cause
    }
  })
}
function locate() {
  const details = list.value?.closest('details')
  if (details) details.open = true
  list.value?.querySelector<HTMLElement>('.missing')?.focus()
}
</script>

<template>
  <section aria-label="参考文件" class="sources p-stack">
    <div v-if="error" class="p-stack">
      <p role="alert" class="p-error">{{ error }} 请核对原任务，避免重复提交。</p>
      <div>
        <Btn class="secondary" :why="busy && '正在核对，请稍候'" @click="emit('changed')">重新读取原任务</Btn>
      </div>
    </div>
    <p v-else-if="!report" role="status">正在核对原件和本轮依据…</p>
    <template v-else>
      <div class="p-between">
        <h2>参考文件 · 已保存 13/13</h2>
        <strong
          v-if="waiting || job.state === 'succeeded' || job.state === 'queued' || job.state === 'running'"
          >{{ stages[report.phase] }}</strong
        >
      </div>
      <div class="p-between">
        <span class="p-muted"
          >第 1 批 12/12 · 第 2 批 1/1 · {{ report.phase === 'done' ? '已纳入' : '可用于报表' }}
          {{ 13 - missing.length }}/13</span
        >
        <Btn v-if="waiting && missing.length" class="secondary" @click="locate">查看待处理项</Btn>
      </div>
      <template v-if="waiting">
        <p v-if="missing.length" role="status" class="p-error">
          {{ report.phase === 'incomplete' ? '报表缺少对应行' : '找不到对应摘要' }} · 原件
          {{ missing.map(label).join('、') }}。{{ reason }}
        </p>
        <p v-else-if="report.phase === 'approved'" class="p-success">
          将纳入 13/13 份。生成前会再次核对文件、版本和使用权限。
        </p>
        <p v-else class="p-muted">将纳入 13/13 份。请逐项查看下方依据，再确认范围。</p>
      </template>
      <details :open="report.phase !== 'done' && report.phase !== 'approved'">
        <summary>{{ report.phase === 'done' ? '查看来源' : '查看依据' }} · 全部 13 份原件</summary>
        <div class="columns heading" aria-hidden="true">
          <span>编号与文件名</span><span>批次 · 来源 · 版本</span><span>本轮依据与报表</span>
        </div>
        <ol ref="list" aria-label="原件与依据">
          <li
            v-for="row in rows"
            :key="row.fileId"
            :tabindex="waiting && missing.includes(row.position) ? -1 : undefined"
            class="columns"
            :class="{ missing: waiting && missing.includes(row.position) }"
          >
            <div class="file">
              <strong>{{ label(row.position) }}　{{ row.file?.name }}</strong>
              <Btn
                v-if="row.file"
                class="secondary"
                :aria-label="'下载原件 ' + label(row.position)"
                :why="!can('jobs.download') ? '请向管理员申请原件下载权限' : busy && '正在核对原件，请稍候'"
                @click="save(row.file)"
                ><Download :size="15" />下载</Btn
              >
            </div>
            <div>
              第 {{ row.batch }} 批 · 本人上传 · 清单修订 {{ row.batchRevision }}
              <details>
                <summary>已获准 · 查看原件版本</summary>
                <small>原件号 {{ row.fileId }}<br />SHA-256 {{ row.digest }}</small>
              </details>
            </div>
            <div>
              <span v-if="row.result">{{ row.result }}</span>
              <span v-else-if="row.excerpt">{{ row.excerpt }}</span>
              <strong v-if="waiting && missing.includes(row.position)"
                >{{ report.phase === 'incomplete' ? '报表缺少对应行' : '缺少有效摘录' }} · 暂未纳入</strong
              >
              <span v-else-if="!row.excerpt" class="p-muted">尚未取得依据</span>
            </div>
          </li>
        </ol>
      </details>
      <div v-if="waiting" class="p-actions">
        <span v-if="reason" class="p-muted">{{ reason }}</span>
        <Btn
          v-if="canAct && missing.length"
          class="secondary"
          :why="busy && '正在核对，请稍候'"
          @click="act('rebuild')"
          >重新整理{{ batch }}</Btn
        >
        <Btn
          v-else-if="canAct && report.phase === 'review'"
          class="secondary"
          :why="busy && '正在核对，请稍候'"
          @click="act('approve')"
          >确认全部 13 份</Btn
        >
        <Btn class="primary" :why="reason" @click="act('generate')">生成报表</Btn>
      </div>
      <small class="p-muted">准备单 {{ report.intakeId }}</small>
    </template>
  </section>
</template>

<style scoped>
.sources {
  gap: 16px;
  overflow-wrap: anywhere;
}
summary {
  color: var(--accent);
  cursor: pointer;
  font-weight: 550;
}
ol {
  list-style: none;
  margin: 0;
  padding: 0;
}
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr) minmax(0, 1.6fr);
  gap: 8px;
  margin-top: 8px;
  font-size: 13px;
  line-height: 1.6;
}
.columns > div,
.columns > span {
  padding: 10px 12px;
  border-radius: 8px;
}
.columns > div {
  border: 1px solid var(--line);
  display: flex;
  gap: 5px;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  min-width: 0;
}
.columns .file {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  background: var(--lav);
  color: var(--accent);
  border-color: transparent;
}
.columns .file button {
  font-size: 12px;
  min-height: 28px;
  padding: 3px 8px;
}
.heading {
  margin-top: 16px;
}
.heading > span {
  background: #192f50;
  color: white;
  font-weight: 600;
}
.missing > div {
  border-color: #f3bec7;
  background: #fff4f5;
  color: var(--red);
}
.missing:focus {
  outline: 2px solid var(--red);
  outline-offset: 3px;
  border-radius: 8px;
}
@media (max-width: 960px) {
  .heading {
    display: none;
  }
  .columns:not(.heading) {
    grid-template-columns: minmax(0, 1fr);
    gap: 3px;
    margin-top: 16px;
  }
  .columns > div {
    padding: 8px 10px;
  }
}
</style>
