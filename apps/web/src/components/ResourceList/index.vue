<script setup lang="ts">
import { Search, Plus } from '@lucide/vue'
import ChoiceBar from '../ChoiceBar/index.vue'
import Empty from '../Empty/index.vue'
const props = defineProps<{
  title: string
  description: string
  create?: string
  sections: string[]
  section: string
  keyword: string
  placeholder: string
  count: number
  empty: string
  detail: string
}>()
const emit = defineEmits<{
  create: []
  reset: []
  'update:section': [value: string]
  'update:keyword': [value: string]
}>()
</script>
<template>
  <header class="page-head">
    <div>
      <h1>{{ title }}</h1>
      <p>{{ description }}</p>
    </div>
    <div class="row wrap" v-if="create || $slots.actions">
      <slot name="actions" />
      <button class="primary" v-if="create" @click="emit('create')"><Plus />{{ create }}</button>
    </div>
  </header>
  <div class="tool-row resource-tools">
    <ChoiceBar
      class="resource-sections"
      :label="title + '分类'"
      :options="sections"
      :selected="section"
      @select="emit('update:section', $event)"
    />
    <label class="search"
      ><Search /><input
        type="search"
        :aria-label="placeholder"
        :placeholder="placeholder"
        :value="keyword"
        @input="emit('update:keyword', ($event.target as HTMLInputElement).value)"
    /></label>
  </div>
  <section v-if="count" class="agent-grid"><slot /></section>
  <Empty v-else :title="empty" :detail="detail">
    <button class="text-btn" v-if="keyword || section !== props.sections[0]" @click="emit('reset')">
      清除筛选
    </button>
  </Empty>
</template>
<style scoped>
.page-head {
  margin-bottom: 24px;
}
.resource-sections {
  flex: 1;
  min-width: min(100%, 300px);
}
@media (max-width: 680px) {
  .resource-sections {
    width: 100%;
    flex: none;
  }
}
.resource-tools .search {
  max-width: 100%;
}
</style>
