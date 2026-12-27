<script setup lang="ts">
import { can } from '../../../../../utils/request/platform.ts'
import { go } from '../../../../../router/navigation.ts'
import { pendingReason } from '../../../governance/public.ts'
import { itemText, sectionTitle, type TaskTrace } from '../../trace.ts'

defineProps<{ trace: TaskTrace; busy: boolean }>()
const emit = defineEmits<{ download: [] }>()
</script>

<template>
  <section class="p-stack trace">
    <div class="p-between">
      <h3>任务追溯</h3>
      <Btn
        v-if="can('governance.export')"
        class="secondary"
        :why="busy && pendingReason"
        @click="emit('download')"
      >
        导出可见摘要
      </Btn>
    </div>
    <p class="p-muted">只展示当前有权查看的环节。摘要不含提问、回答或原始凭据。</p>
    <dl class="p-grid">
      <div>
        <dt>受理号</dt>
        <dd>{{ trace.submissionId }}</dd>
      </div>
      <div>
        <dt>使用依据</dt>
        <dd>{{ trace.basisId }}</dd>
      </div>
      <div>
        <dt>授权 · 第 {{ trace.grantRevision }} 版</dt>
        <dd>{{ trace.grantId }}</dd>
      </div>
      <div>
        <dt>当前处理尝试</dt>
        <dd>{{ trace.attemptId }}</dd>
      </div>
    </dl>
    <div class="segments">
      <section v-for="section in trace.segments" :key="section.kind" class="segment">
        <strong :class="{ 'p-muted': !section.items.length }">{{ sectionTitle(section) }}</strong>
        <div v-if="section.items.length" class="p-stack">
          <div v-for="(item, index) in section.items" :key="index" class="entry">
            <span>{{ itemText(section, item) }}</span>
            <span class="p-muted">{{ item.id }}</span>
            <Btn
              v-if="section.kind === 'incident' && can('governance.inspect')"
              class="secondary"
              :why="busy && pendingReason"
              @click="go('governance/' + item.id)"
              >查看告警</Btn
            >
          </div>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.trace {
  overflow-wrap: anywhere;
  margin-top: 8px;
}
dl,
dd {
  margin: 0;
}
dt,
.entry span.p-muted {
  font-size: 13px;
  color: var(--soft);
}
dd {
  margin-top: 6px;
}
.segment {
  border-top: 1px solid var(--line);
  display: grid;
  grid-template-columns: minmax(160px, 24%) minmax(0, 1fr);
  gap: 8px;
  padding: 12px 0;
}
.entry {
  display: grid;
  gap: 5px;
  justify-items: start;
}
@media (max-width: 680px) {
  .segment {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
