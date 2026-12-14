<script setup lang="ts">
import { computed, ref } from 'vue'
import { Plus, X } from '@lucide/vue'
import type { StaffRecipient } from '../../shared/staff'
import { team } from '../studio'
import Btn from './EmployeeButton.vue'
const props = defineProps<{ contacts: { id: string; name: string }[]; modelValue: StaffRecipient[] }>()
const emit = defineEmits<{ 'update:modelValue': [value: StaffRecipient[]] }>()
const next = ref('')
const level = ref<StaffRecipient['level']>('progress')
const options = computed(() => props.contacts.filter((c) => !props.modelValue.some((v) => v.id === c.id)))
const selected = computed(() => options.value.find((c) => c.id === next.value))
function add() {
  if (!selected.value || props.modelValue.length >= 30) return
  emit('update:modelValue', [...props.modelValue, { id: selected.value.id, level: level.value }])
  next.value = ''
  level.value = 'progress'
}
function remove(id: string) {
  emit(
    'update:modelValue',
    props.modelValue.filter((v) => v.id !== id),
  )
}
</script>
<template>
  <section class="recipients">
    <h4>额外接收人 · {{ modelValue.length }} 人</h4>
    <p class="hint">
      进度仅含状态。结论由主管或管理员在结案后手动发布。两者都不含标题、明细、附件和原始回答。
    </p>
    <div v-for="item in modelValue" :key="item.id" class="row">
      <strong class="grow">{{
        contacts.find((m) => m.id === item.id)?.name ||
        team.members.find((m) => m.id === item.id)?.name ||
        '已指定的成员'
      }}</strong>
      <span class="chip">{{ item.level === 'progress' ? '仅进度' : '进度与结论' }}</span>
      <Btn class="ico" tip="取消接收" @click="remove(item.id)"><X /></Btn>
    </div>
    <div v-if="options.length && modelValue.length < 30" class="row wrap">
      <select v-model="next" aria-label="选择额外接收人">
        <option value="">选择成员</option>
        <option v-for="m in options" :key="m.id" :value="m.id">{{ m.name }}</option>
      </select>
      <select v-model="level" aria-label="接收人可见范围">
        <option value="progress">仅进度</option>
        <option value="conclusion">进度与结论</option>
      </select>
      <Btn class="secondary sm" :why="!selected ? '请选择获准的真人成员，再添加接收人' : ''" @click="add"
        ><Plus />添加</Btn
      >
    </div>
    <p v-else-if="!contacts.length" class="hint">暂无其他获准成员。需要额外交付时，请联系团队管理员。</p>
  </section>
</template>
<style scoped>
.recipients {
  display: grid;
  gap: 9px;
  border-top: 1px solid var(--line);
  padding-top: 16px;
}
.recipients select {
  min-width: 0;
  flex: 1 1 130px;
}
</style>
