<template>
  <article class="resource-card"><slot /></article>
</template>
<style scoped>
.resource-card :deep(.stack) {
  overflow-wrap: anywhere;
}
.resource-card {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 15px;
}
.resource-card :deep(small) {
  font-size: 12px;
}
.resource-card :deep(.desc) {
  font-size: 13px;
  line-height: 1.75;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.resource-card > :deep(.row:last-child) {
  margin-top: auto;
  padding-top: 15px;
  border-top: 1px solid var(--line);
}
</style>
