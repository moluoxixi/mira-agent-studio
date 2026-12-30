<script setup lang="ts">
import { Bot, Wrench } from '@lucide/vue'
import { lazyView } from '../../../../../router/lazyView'
import { can } from '../../../../../utils/request/platform'
import { jobLabel, toolLabel } from '../../../tasks/public'
import { JobActions } from '../../../tasks/ui'
import type { SessionMessage } from '../../conversation'

defineProps<{ messages: SessionMessage[] }>()
const emit = defineEmits<{ changed: [] }>()
const ChatMarkdown = lazyView(() => import('../ChatMarkdown/index.vue'))
</script>

<template>
  <template v-for="message in messages" :key="message.id">
    <template v-for="part in message.parts" :key="part.type">
      <p v-if="message.role === 'user' && part.type === 'text'" class="question">{{ part.text }}</p>
      <div
        v-else-if="part.type === 'text' || part.type === 'data-waiting'"
        class="p-stack reply"
        aria-live="polite"
      >
        <strong class="p-row"><Bot />助手回复</strong>
        <ChatMarkdown v-if="part.type === 'text'" :content="part.text" :final="part.state === 'done'" />
        <p v-else>{{ part.data === 'queued' ? '等待执行节点接单…' : '正在整理回答…' }}</p>
      </div>
      <div v-else-if="part.type === 'data-tool'" class="p-panel p-between">
        <strong class="p-row"><Wrench />{{ toolLabel(part.data.name) }}</strong>
        <span class="p-badge">{{ jobLabel(part.data.state) }}</span>
      </div>
      <div
        v-else-if="part.type === 'data-actions'"
        :class="
          ['needs_input', 'receipt', 'confirm'].includes(part.data.state) ? 'p-panel p-stack' : 'actions'
        "
      >
        <strong v-if="part.data.state === 'receipt' && can('jobs.resume')">选择下一步</strong>
        <strong v-else-if="part.data.state === 'confirm'">{{
          part.data.callId && can('enterprise.receipt') && can('enterprise.confirm')
            ? '请核对业务信息后确认'
            : '等待业务确认'
        }}</strong>
        <p v-else-if="part.data.state === 'needs_input' && !can('jobs.supply')">等待补充资料</p>
        <JobActions :job="part.data" @changed="emit('changed')" />
      </div>
    </template>
  </template>
</template>

<style scoped>
.question {
  white-space: pre-wrap;
  line-height: 1.8;
  align-self: flex-end;
  background: var(--lav);
  border-radius: 16px 16px 4px 16px;
  padding: 13px 17px;
  max-width: 84%;
}
.reply strong {
  color: var(--accent);
}
.actions {
  display: contents;
}
</style>
