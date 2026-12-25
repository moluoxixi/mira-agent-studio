<script setup lang="ts">
import { Search } from '@lucide/vue'
import { employeeLabels, type StaffBoard } from '@mira/domain/staff'
import { color } from '../../presentation'
import Avatar from '../../../../../components/Avatar/index.vue'
defineProps<{ items: StaffBoard['roster']; current: string; total: number; search: string }>()
const emit = defineEmits<{ choose: [id: string]; 'update:search': [value: string] }>()
</script>
<template>
  <section class="employee-rail" aria-label="员工名册">
    <div class="row">
      <h3>员工名册</h3>
      <small>{{ search.trim() ? items.length + ' / ' + total : total }}</small>
    </div>
    <label class="search roster-search"
      ><Search /><input
        aria-label="搜索员工"
        type="search"
        :value="search"
        @input="emit('update:search', ($event.target as HTMLInputElement).value)"
        placeholder="姓名、工号、部门或岗位"
    /></label>
    <div class="employee-options" v-if="items.length">
      <button
        v-for="d in items"
        :key="d.id"
        :class="{ chosen: d.id === current }"
        :aria-pressed="d.id === current"
        @click="emit('choose', d.id)"
      >
        <Avatar :icon="color(d.code)" :size="38" />
        <span class="grow ellipsis"
          ><strong class="ellipsis">{{ d.name }}</strong
          ><small class="ellipsis">{{ d.title }}</small></span
        >
        <span v-if="d.attention" class="attention" :title="d.attention + ' 项待处理'">{{ d.attention }}</span>
        <span v-else class="duty-dot" :class="d.status" :title="employeeLabels[d.status]" />
      </button>
    </div>
  </section>
</template>
