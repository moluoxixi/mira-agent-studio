<script setup lang="ts">
import { Plus, SquarePen, Trash2, Pin, LockKeyhole, NotebookPen } from '@lucide/vue'
import type { StaffMemory } from '@mira/contracts/staff'
import type { EmployeeView } from '@mira/domain/staff'
import { dateTime } from '../../../../../utils/time'
import { stopped } from '../../presentation'
defineProps<{ employee: EmployeeView; memories: StaffMemory[] }>()
const emit = defineEmits<{ edit: [item?: StaffMemory]; remove: [item: StaffMemory] }>()
</script>
<template>
  <div class="row wrap section-heading">
    <p class="hint grow">每次优先引用置顶内容，再选相关或近期记忆，最多 5 条。</p>
    <Btn class="secondary" :why="stopped(employee)" @click="emit('edit')"><Plus />新增记忆</Btn>
  </div>
  <section class="staff-entry" v-for="m in memories" :key="m.id">
    <div class="row wrap">
      <span class="chip" :class="{ purple: m.lane === 'post' }"
        ><LockKeyhole v-if="m.lane === 'personal'" :size="12" />{{
          m.lane === 'post' ? '岗位记忆' : '我的个人记忆'
        }}</span
      >
      <Pin v-if="m.pinned" class="purple" :size="14" />
      <small>{{ dateTime(m.updated) }} · {{ m.by }}</small>
      <div class="row push">
        <Btn class="ico" tip="编辑记忆" :why="stopped(employee)" @click="emit('edit', m)"><SquarePen /></Btn
        ><Btn class="ico" tip="删除记忆" @click="emit('remove', m)"><Trash2 /></Btn>
      </div>
    </div>
    <p>{{ m.text }}</p>
  </section>
  <div v-if="!memories.length" class="staff-blank">
    <NotebookPen />
    <h3>还没有记忆</h3>
    <p>保存已核实的经验或长期偏好。任务不会自动写入记忆。</p>
  </div>
</template>
