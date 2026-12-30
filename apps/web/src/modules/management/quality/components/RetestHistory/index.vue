<script setup lang="ts">
import { NTable } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, ref, watch } from 'vue'
import { can } from '../../../../../utils/request/platform.ts'
import { moment, pendingReason } from '../../../governance/public.ts'
import type { feedbackHistory } from '../../client.ts'

const props = defineProps<{
  evidence: Awaited<ReturnType<typeof feedbackHistory>>
  targets: { jobId: string; version: number; pending: boolean }[]
  busy: boolean
}>()
const emit = defineEmits<{ run: [targetJobId: string] }>()
const chosen = ref('')
const pending = computed(() => props.targets.find((target) => target.jobId === chosen.value)?.pending)
watch(
  () => props.targets,
  () => {
    chosen.value = ''
  },
)
const decision: Record<string, string> = { confirmed: '已核实', disputed: '有争议', insufficient: '证据不足' }
const states: Record<string, string> = { matched: '符合规则', deviation: '有偏差', pending: '结果待核实' }
</script>
<template>
  <div class="p-stack">
    <p>
      原回答版本 {{ evidence.originalVersion }} ·
      {{ evidence.decision ? decision[evidence.decision] : '待核实' }}
      <span v-if="evidence.score != null"> · 人工评分 {{ evidence.score }} 分</span>
    </p>
    <template v-if="evidence.rule">
      <h3>{{ evidence.rule === 'receipt-v1' ? '受理与办成' : '条款与出处' }} · 合成题</h3>
      <p>{{ evidence.question }}</p>
      <p class="p-muted">
        去除首尾空格后应精确回答「{{ evidence.expected }}」。本题只验证这一项规则，不足以推荐推广。
      </p>
      <div v-if="evidence.runs.length" class="p-table">
        <NTable>
          <thead>
            <tr>
              <th>版本</th>
              <th>模型</th>
              <th>执行环境</th>
              <th>发起时间</th>
              <th>判定</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in evidence.runs" :key="row.version">
              <td>{{ row.version }}</td>
              <td>{{ row.modelId }} · {{ row.modelVersion }}</td>
              <td>{{ row.environmentId }} · {{ row.environmentRevision }}</td>
              <td>{{ moment(row.createdMs) }}</td>
              <td>{{ states[row.state] }}</td>
            </tr>
          </tbody>
        </NTable>
      </div>
      <p v-else class="p-muted">尚未运行复测。</p>
      <template
        v-if="can('quality.run') && can('quality.retest') && can('models.use') && can('agents.trial')"
      >
        <p class="p-muted">
          仅可复测本人在当前空间发布、仍获授权的纯文本整答版本。只发送版本指令和合成题，按模型用量计费。
        </p>
        <div v-if="targets.length" class="p-row">
          <label class="p-field"
            >按已完成任务选择版本<BaseSelect
              v-model:value="chosen"
              :options="[
                { value: '', label: '请选择版本' },
                ...targets.map((target) => ({
                  value: target.jobId,
                  label: '版本 ' + target.version + (target.pending ? ' · 待核对原任务' : ''),
                })),
              ]"
          /></label>
          <Btn
            :why="(busy && pendingReason) || (!chosen && '请先选择要核验的版本。')"
            @click="emit('run', chosen)"
            >{{ pending ? '核对原复测' : '运行复测' }}</Btn
          >
        </div>
        <p v-else class="p-muted">当前任务列表中没有待核验的其他版本。</p>
      </template>
    </template>
  </div>
</template>
