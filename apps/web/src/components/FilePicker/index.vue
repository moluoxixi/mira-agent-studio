<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ accept?: string; multiple?: boolean; directory?: boolean; why?: string | false }>()
const emit = defineEmits<{ change: [event: Event] }>()
const picker = ref<HTMLInputElement>()
</script>

<template>
  <Btn :why="why" @click="picker?.click()"
    ><slot>{{ directory ? '选择目录' : '选择文件' }}</slot></Btn
  >
  <input
    v-if="!why"
    ref="picker"
    type="file"
    hidden
    :accept="accept"
    :multiple="multiple"
    :webkitdirectory="directory || undefined"
    @change="emit('change', $event)"
  />
</template>
