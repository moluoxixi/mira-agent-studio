<script setup lang="ts">
import Modal from '../Modal/index.vue'
import ViewState from '../ViewState/index.vue'
defineProps<{ error?: Error }>()
</script>
<template>
  <Modal :title="error ? '暂时无法打开' : '正在打开'">
    <ViewState :error="error" />
  </Modal>
</template>
