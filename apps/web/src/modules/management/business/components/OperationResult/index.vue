<script setup lang="ts">
import { computed } from 'vue'
import { ReceiptText } from '@lucide/vue'
import { dateTime } from '../../../../../utils/time'
import { receiptFields, type OperationResult } from '../../receipt-fields'
const props = defineProps<{ result: OperationResult; busy?: boolean }>()
const emit = defineEmits<{ closeWithReceipt: [] }>()
const fields = computed(() => receiptFields(props.result))
</script>
<template>
  <section class="business-result" data-operation-result aria-label="业务系统返回的原始字段">
    <div class="row wrap title-line">
      <ReceiptText :size="16" aria-hidden="true" />
      <strong>{{ result.source }} · {{ result.kind === 'query' ? '查询结果' : '业务回执' }}</strong>
      <span class="hint">{{ dateTime(result.at) }}</span>
    </div>
    <dl>
      <div v-for="cell in fields" :key="cell.key">
        <dt>{{ cell.label }}</dt>
        <dd>{{ cell.value }}</dd>
      </div>
    </dl>
    <div class="hint">{{ result.kind === 'query' ? '本次查询编号' : '操作编号' }}　{{ result.id }}</div>
    <div class="finish row wrap" v-if="result.canClose">
      <p>业务系统已确认完成，回答生成中断。核对回执后可直接办结本次任务，不会重复提交。</p>
      <Btn class="primary sm" :why="busy ? '正在处理请求，请稍后再试' : ''" @click="emit('closeWithReceipt')"
        >按回执办结</Btn
      >
    </div>
  </section>
</template>
<style scoped>
.business-result {
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 14px 16px;
  margin: 10px 0 14px;
  line-height: 1.6;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.finish {
  margin-top: 10px;
  border-top: 1px solid var(--line);
  padding-top: 10px;
  gap: 10px;
}
.finish p {
  flex: 1 1 220px;
}
.title-line {
  gap: 7px;
  font-size: 14px;
}
.title-line svg {
  color: var(--purple);
}
.title-line .hint {
  margin-left: auto;
}
dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr));
  gap: 10px 18px;
  margin: 10px 0 9px;
  padding: 12px 0;
  border-block: 1px solid var(--line);
}
dt {
  font-size: 12px;
  color: var(--soft);
}
dd {
  margin: 1px 0 0;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: pre-wrap;
  unicode-bidi: plaintext;
}
</style>
