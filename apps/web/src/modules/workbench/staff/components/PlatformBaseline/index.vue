<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NInput } from 'naive-ui'
import { computed, onMounted, ref } from 'vue'
import { RefreshCw } from '@lucide/vue'
import { ui } from '../../../../../composables/useUi.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { staffBaselines, type Commit } from '../../client.ts'
import { benchmark, type Baseline, type BaselineInput } from '../../costs.ts'
import { formatTime, type Employee } from '../../plan.ts'

const props = defineProps<{ employee: Employee; wait: string; commit: Commit }>()
const { busy, run, error } = useOperation()
const history = ref<Baseline[]>()
const blank = (): BaselineInput => ({ from: '', to: '', minutes: '', samples: '', proof: '' })
const form = ref(blank())
const wait = computed(() => props.wait || (busy.value && '正在读取核准记录，请稍候'))
const reason = computed(
  () =>
    wait.value ||
    (!history.value && '请先重新读取基准版本') ||
    (!benchmark(form.value, Date.now()) && '请选已结束的有效样本期，填写正整数样本数、非负用时和复核依据'),
)
function refresh() {
  return run(async () => {
    history.value = undefined
    history.value = await staffBaselines(props.employee.staffId)
  })
}
async function save() {
  const record = benchmark(form.value, Date.now())
  if (!record || reason.value || !history.value) return
  const expectedRevision = history.value[0]?.version ?? 0
  if (!window.confirm('核准后将保留此版本，新受理的岗位事项使用该工时基准。确认登记吗？')) return
  const reply = await props.commit(
    'costs/record',
    {
      staffId: props.employee.staffId,
      expectedRevision,
      ...record,
    },
    '人工基准已核准，原事项继续使用受理时的版本。',
  )
  if (reply) {
    form.value = blank()
    await refresh()
  }
}
onMounted(refresh)
</script>
<template>
  <section class="p-stack">
    <div class="p-between">
      <h2>单件人工基准</h2>
      <Btn :why="wait" @click="refresh"><RefreshCw />重新读取版本</Btn>
    </div>
    <p class="p-muted">使用同一岗位的历史样本，登记人工独立办完一件事项的标准用时。时间均按北京时间记录。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="history && !history.length" class="p-muted">
      尚未核准人工基准。此前受理的事项只统计实际费用。
    </p>
    <ol v-if="history?.length" class="p-stack history">
      <li v-for="(row, i) in history" :key="row.version">
        <details :open="i === 0">
          <summary>
            第 {{ row.version }} 版 · {{ row.durationMs / 60000 }} 分钟 / 件
            <span v-if="i === 0" class="p-badge">当前基准</span>
          </summary>
          <p>{{ formatTime(row.sampleFrom) }} 至 {{ formatTime(row.sampleTo) }} · {{ row.samples }} 件样本</p>
          <p>{{ row.proof }}</p>
          <small class="p-muted">{{ row.reviewer }} 于 {{ formatTime(row.reviewedMs) }} 核准</small>
        </details>
      </li>
    </ol>
    <form v-if="employee.state !== 'retired'" class="p-stack" @submit.prevent="save" @input="ui.dirty = true">
      <h3>核准新版本</h3>
      <div class="fields">
        <label class="p-field"
          >样本开始<NInput
            placeholder=""
            v-model:value="form.from"
            :input-props="{ type: 'datetime-local', required: true }"
        /></label>
        <label class="p-field"
          >样本结束<NInput
            placeholder=""
            v-model:value="form.to"
            :input-props="{ type: 'datetime-local', required: true }"
        /></label>
        <label class="p-field"
          >样本数（件）<TrimInput
            v-model="form.samples"
            :input-props="{ inputmode: 'numeric', required: true }"
        /></label>
        <label class="p-field"
          >单件标准用时（分钟）<TrimInput
            v-model="form.minutes"
            placeholder="最多三位小数"
            :input-props="{ inputmode: 'decimal', required: true }"
        /></label>
      </div>
      <label class="p-field"
        >复核依据
        <TrimInput
          type="textarea"
          v-model="form.proof"
          :rows="2"
          maxlength="2000"
          placeholder="填写工时抽样记录或已核准报告编号"
          :input-props="{ required: true }"
        />
      </label>
      <div class="p-actions"><Btn attr-type="submit" type="primary" :why="reason">核准并登记</Btn></div>
    </form>
  </section>
</template>
<style scoped>
.history {
  list-style: none;
  padding: 0;
  margin: 0;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr));
  gap: 16px;
}
.fields label {
  min-width: 0;
  max-width: 100%;
}
</style>
