<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { requestBusiness } from '../../api'
import { attempt, ui, toast } from '../../../../../composables/useUi'
import { team } from '../../../../../composables/useSession'
import { go } from '../../../../../router/navigation'
import { type BusinessView, type ReceiptView, operationStates } from '@mira/domain/business'
import { logPath } from '@mira/domain/logs'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ job: string }>()
const emit = defineEmits<{ close: []; refresh: [] }>()
const rows = ref<ReceiptView[]>([])
const id = ref(''),
  receipt = ref(''),
  evidence = ref(''),
  state = ref('')
const loaded = ref(false)
function startCheck(operation: string) {
  id.value = operation
  receipt.value = ''
  evidence.value = ''
  state.value = ''
}
const why = computed(() =>
  ui.pending
    ? '请求处理中，完成后可提交'
    : !id.value || !state.value || !receipt.value.trim() || !evidence.value.trim()
      ? '请选择结论并填写业务回执和证据编号'
      : '',
)
async function send(op: 'list' | 'check') {
  const result = await attempt(() =>
    requestBusiness<BusinessView>({
      op,
      team: team.value.id,
      id: id.value,
      state: state.value,
      receipt: receipt.value,
      evidence: evidence.value,
    }),
  )
  loaded.value = true
  if (!result) return
  rows.value = result.receipts.filter((r) => r.job === props.job)
  id.value = state.value = receipt.value = evidence.value = ''
  if (op === 'check') {
    toast('已登记核对结果，未重新执行业务操作')
    emit('refresh')
  }
}
onMounted(() => send('list'))
</script>
<template>
  <Modal title="人工核对回执" :exit="() => emit('close')">
    <div class="stack">
      <p class="info">根任务 {{ job }}。仅在已核对业务系统的最终结果后登记结论，不会重新发送原操作。</p>
      <p class="hint" v-if="loaded && !rows.length">
        没有当前账号可核对的业务回执。请联系有权处理该操作的负责人。模型用量缺失可在任务账单中核对。
      </p>
      <div v-for="r in rows" class="stack small">
        <strong>{{ r.id }} · {{ operationStates[r.state] }}</strong>
        <p v-if="r.receipt">回执 {{ r.receipt }}</p>
        <button v-if="r.canCheck && id !== r.id" class="secondary" @click="startCheck(r.id)">
          登记核对结果
        </button>
        <p v-if="!r.canCheck && ['accepted', 'unknown'].includes(r.state)" class="hint">
          需要由当前具有复核权限的另一位负责人登记。
        </p>
        <template v-if="id === r.id">
          <label class="field"
            ><span>最终结果</span
            ><select v-model="state">
              <option value="">请选择</option>
              <option value="done">已办成</option>
              <option value="denied">已拒绝</option>
            </select></label
          >
          <label class="field"
            ><span>业务回执编号</span><input v-model.trim="receipt" maxlength="96"
          /></label>
          <label class="field"
            ><span>核对依据编号</span><input v-model.trim="evidence" maxlength="96"
          /></label>
          <Btn class="primary" :why="why" @click="send('check')">提交核对结果</Btn>
        </template>
      </div>
    </div>
    <template #footer
      ><button class="text-btn" @click="go(logPath(job, team.id))">回查调用链</button
      ><button class="secondary" @click="emit('close')">关闭</button></template
    >
  </Modal>
</template>
