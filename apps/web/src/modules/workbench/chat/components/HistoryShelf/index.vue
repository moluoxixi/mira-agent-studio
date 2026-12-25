<script setup lang="ts">
import { computed } from 'vue'
import { Search, Pin, X, MessagesSquare } from '@lucide/vue'
import { jobLabel, pendingJob } from '@mira/domain/web'
import { ago } from '../../../../../utils/time'
import { openChat } from '../../../../../router/navigation'
import type { Conversation } from '@mira/contracts/jobs'

const props = defineProps<{
  conversations: Conversation[]
  session: string
  filter: string
  ready: boolean
}>()
const emit = defineEmits<{ 'update:filter': [text: string]; close: [] }>()
const filter = computed({ get: () => props.filter, set: (value: string) => emit('update:filter', value) })
function select(c: Conversation) {
  emit('close')
  if (c.id !== props.session) openChat(c.agent, c.id)
}
const histories = computed(() =>
  props.conversations.filter(
    (c) =>
      c.match?.toLowerCase().includes(filter.value.trim().toLowerCase()) ||
      (c.name + ' ' + c.title).toLowerCase().includes(filter.value.trim().toLowerCase()),
  ),
)
</script>
<template>
  <div class="shelf" aria-label="历史对话" @keydown.esc="emit('close')">
    <div class="row">
      <strong class="grow">我的对话</strong><span class="hint">{{ histories.length }}</span
      ><button class="ico library-button" @click="emit('close')" aria-label="收起历史"><X /></button>
    </div>
    <label class="search"
      ><Search /><input
        v-model="filter"
        placeholder="搜索标题、内容或 Agent"
        maxlength="100"
        aria-label="搜索历史"
    /></label>
    <div class="web-options">
      <button
        v-for="c in histories"
        :class="{ selected: c.id === session }"
        :aria-current="c.id === session ? 'page' : undefined"
        :key="c.id"
        @click="select(c)"
        :title="c.match || c.title"
      >
        <span class="row"
          ><Pin v-if="c.pinned" :size="12" /><strong class="ellipsis grow">{{ c.title }}</strong></span
        >
        <span v-if="filter.trim() && c.match" class="hint ellipsis search-match">{{ c.match }}</span>
        <span class="row"
          ><span class="hint ellipsis grow">{{ c.name }}</span
          ><span class="hint">{{ pendingJob(c.status) ? jobLabel[c.status] : ago(c.updated) }}</span></span
        >
      </button>
      <div class="history-empty" v-if="ready && !histories.length">
        <MessagesSquare :size="24" />
        <p>{{ filter ? '未找到对话' : '还没有历史对话' }}</p>
        <button v-if="filter" class="text-btn" @click="filter = ''">清空搜索</button
        ><span v-else>发送第一条消息后会保存在这里</span>
      </div>
    </div>
    <div class="hint shelf-note">只有你的账号能查看自己的对话和附件。结束任务后可以删除对话。</div>
  </div>
</template>
<style scoped>
.shelf {
  display: flex;
  flex-direction: column;
  background: #fafbfe;
  border-right: 1px solid var(--line);
  padding: 20px 14px 14px;
  min-height: 0;
  gap: 15px;
}
.shelf > .row {
  padding-inline: 5px;
}
.shelf .search {
  width: 100%;
  min-width: 0;
  background: white;
}
.search-match {
  display: block;
  max-width: 100%;
  color: var(--purple);
}
.shelf .web-options {
  flex: 1;
  overflow: auto;
  scrollbar-width: thin;
}
.shelf .web-options > .selected .hint {
  color: #7668ae;
}
.history-empty {
  margin: auto;
  max-width: 175px;
  padding: 15px 0;
  text-align: center;
  font-size: 12px;
  color: #9399ad;
  line-height: 1.8;
}
.history-empty svg {
  color: #a9aeca;
  margin-bottom: 6px;
}
.history-empty p {
  font-size: 13px;
  margin-bottom: 3px;
}
.shelf-note {
  padding: 12px 6px 0;
  border-top: 1px solid var(--line);
}
.library-button {
  display: none;
}
@media (max-width: 1050px) {
  .library-button {
    display: inline-flex;
  }
}
</style>
