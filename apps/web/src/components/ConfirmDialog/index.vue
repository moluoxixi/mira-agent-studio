<script setup lang="ts">
import { ui, close } from '../../composables/useUi'
import Modal from '../Modal/index.vue'
const { payload } = ui
</script>
<template>
  <Modal :title="payload.title" :width="465">
    <div class="stack">
      <p>{{ payload.description }}</p>
    </div>
    <template #footer>
      <button class="secondary" @click="close">取消</button>
      <Btn
        :class="payload.danger ? 'negative' : 'primary'"
        :why="!!ui.pending && '正在处理，请等待当前操作完成'"
        @click="payload.action()"
        >{{ payload.label || '确定' }}</Btn
      >
    </template>
  </Modal>
</template>
