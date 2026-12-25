<script setup lang="ts">
import { Settings2, Copy } from '@lucide/vue'
defineProps<{ title: string; detail: string; aside: string; team: string }>()
defineEmits<{ copy: [] }>()
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>{{ title }}</h1>
      <p>{{ detail }}</p>
    </div>
    <slot name="actions" />
  </header>
  <div class="manage-grid">
    <div class="stack"><slot /></div>
    <section class="settings-aside">
      <div class="row">
        <Settings2 class="purple" :size="18" />
        <h3>{{ aside }}</h3>
      </div>
      <slot name="aside" />
      <div class="row hint wrap">
        团队 ID <code>{{ team }}</code>
        <Btn class="ico" tip="复制团队 ID" @click="$emit('copy')"><Copy /></Btn>
      </div>
    </section>
  </div>
</template>
<style scoped>
.manage-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(310px, 1fr);
  align-items: start;
  gap: 20px;
}
.settings-aside,
.manage-grid :deep(.box) {
  border-radius: 15px;
  border: 1px solid var(--line);
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.settings-aside :deep(p),
.manage-grid :deep(.box p) {
  font-size: 13px;
  line-height: 1.9;
}

.manage-grid > *,
.manage-grid :deep(.box) {
  min-width: 0;
  overflow-wrap: anywhere;
}
@media (max-width: 980px) {
  .manage-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
