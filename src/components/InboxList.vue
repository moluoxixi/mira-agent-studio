<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowUpRight, Bell, CheckCheck, Clock3, ListChecks, Search, X } from '@lucide/vue'
import {
  inboxCategories,
  inboxStatuses,
  isPending,
  type InboxBoard,
  type InboxItem,
} from '../../shared/inbox'
import { dateTime } from '../studio'
import Btn from './EmployeeButton.vue'

const props = defineProps<{ board: InboxBoard; busy: string; finished: number }>()
const emit = defineEmits<{ open: [item: InboxItem]; read: [items: InboxItem[]] }>()
const tabs = ['待办', '未读', '通知', '办理中', '已办结', '全部'] as const
type Tab = (typeof tabs)[number]
const selected = ref<Tab>(props.board.pending ? '待办' : props.board.unread ? '未读' : '全部')
const keyword = ref(''),
  category = ref(''),
  late = ref(false),
  limit = ref(8)
const categories = computed(() =>
  Object.entries(inboxCategories).filter(([key]) => props.board.items.some((i) => i.category === key)),
)
function group(t: Tab) {
  const list = props.board.items
  switch (t) {
    case '待办':
      return list.filter(isPending)
    case '未读':
      return list.filter((i) => i.unread)
    case '通知':
      return list.filter((i) => i.status === 'notice')
    case '办理中':
      return list.filter((i) => i.status === 'progress')
    case '已办结':
      return list.filter((i) => i.status === 'done')
    case '全部':
      return list
  }
}
const filtered = computed(() =>
  group(selected.value).filter(
    (i) =>
      (!late.value || i.status === 'overdue') &&
      (!category.value || i.category === category.value) &&
      [i.title, i.action, i.owner, inboxCategories[i.category]]
        .join(' ')
        .toLowerCase()
        .includes(keyword.value.trim().toLowerCase()),
  ),
)
const shown = computed(() => filtered.value.slice(0, limit.value))
const unread = computed(() => shown.value.filter((i) => i.unread))
watch([selected, category, keyword, late], () => (limit.value = 8))
function select(tab: Tab) {
  selected.value = tab
  keyword.value = category.value = ''
  late.value = false
}
watch(
  () => props.finished,
  () => select('已办结'),
)
watch(categories, (list) => {
  if (category.value && !list.some(([key]) => key === category.value)) category.value = ''
})
function overdue() {
  select('待办')
  late.value = true
}
function time(i: InboxItem) {
  if (i.due && (isPending(i) || i.status === 'progress')) return '截止 ' + dateTime(i.due)
  if (isPending(i)) return '未设截止时间'
  return i.at ? dateTime(i.at) : inboxStatuses[i.status]
}
</script>
<template>
  <section class="web-card inbox-list stack" aria-label="统一待办与站内通知">
    <div class="row wrap">
      <h2 class="grow">我的待办</h2>
      <button v-if="board.overdue" class="late" @click="overdue">
        <Clock3 :size="14" />{{ board.overdue }} 项超时
      </button>
      <Btn
        class="text-btn"
        :why="busy || (!unread.length ? '当前列表没有未读提醒，有未读时可标记' : '')"
        @click="emit('read', unread.slice(0, 500))"
      >
        <CheckCheck :size="16" />{{ unread.length > 500 ? '前 500 条已读' : '本页已读' }}
      </Btn>
    </div>
    <div class="tabs slim" aria-label="待办状态">
      <button
        v-for="tab in tabs"
        :key="tab"
        :aria-pressed="selected === tab"
        :class="{ active: selected === tab }"
        @click="select(tab)"
      >
        {{ tab
        }}<span v-if="tab === '未读' || tab === '待办'">{{
          tab === '未读' ? board.unread : board.pending
        }}</span>
      </button>
    </div>
    <div class="row filters">
      <label class="search grow">
        <Search /><input v-model="keyword" placeholder="查找事项或处理人" aria-label="查找事项或处理人" />
        <button v-if="keyword" class="ico" @click="keyword = ''" aria-label="清空搜索"><X /></button>
      </label>
      <select v-model="category" aria-label="筛选待办类别">
        <option value="">全部类别</option>
        <option v-for="[key, label] in categories" :key="key" :value="key">{{ label }}</option>
      </select>
      <button v-if="late" class="late" @click="late = false">仅超时<X :size="12" /></button>
    </div>
    <div v-if="shown.length" class="entries">
      <article v-for="item in shown" :key="item.id" :class="{ unread: item.unread }">
        <div class="meta">
          <span :class="['state', item.status]">{{ inboxStatuses[item.status] }}</span>
          <span class="hint">{{ inboxCategories[item.category] }}</span>
          <span v-if="item.unread" class="new">未读</span>
        </div>
        <strong>{{ item.title }}</strong>
        <div class="byline">
          <span>处理人 {{ item.owner }}</span
          ><span :class="{ expired: item.status === 'overdue' }">{{ time(item) }}</span>
        </div>
        <div class="row actions">
          <Btn v-if="item.unread" class="ghost sm" :why="busy" @click="emit('read', [item])">标为已读</Btn>
          <Btn class="secondary sm" :why="busy" @click="emit('open', item)"
            >{{ item.action }}<ArrowUpRight :size="14"
          /></Btn>
        </div>
      </article>
      <button v-if="filtered.length > limit" class="text-btn more" @click="limit += 8">
        继续查看 · 还有 {{ filtered.length - limit }} 项
      </button>
    </div>
    <div v-else class="nothing">
      <component :is="selected === '通知' || selected === '未读' ? Bell : ListChecks" :size="27" />
      <strong>{{
        keyword || category || late
          ? '没有符合条件的事项'
          : selected === '待办'
            ? '待办已清空'
            : selected === '未读'
              ? '已读完所有提醒'
              : '这里还没有记录'
      }}</strong>
      <button v-if="keyword || category || late" class="text-btn" @click="select(selected)">清除筛选</button>
      <button v-else-if="selected !== '全部' && board.items.length" class="text-btn" @click="select('全部')">
        查看全部事项
      </button>
      <p v-else class="hint">上传交接表，或通过对话工作台开始办理。</p>
    </div>
    <small class="hint"
      >默认只在站内提醒。可在个人资料设置企业提醒。已读不会办结事项，处理后会自动更新。历史任务可到任务中心查找。</small
    >
  </section>
</template>
<style scoped>
.inbox-list {
  gap: 14px;
  container-type: inline-size;
}
.tabs.slim {
  gap: 20px;
  overflow-x: auto;
  padding: 0 3px 4px;
  border-bottom: 1px solid var(--line);
}
.tabs.slim button {
  flex-shrink: 0;
}
.filters {
  flex-wrap: wrap;
}
.filters select {
  width: auto;
  max-width: 100%;
  padding-block: 7px;
  font-size: 13px;
}
.filters label {
  min-width: min(140px, 100%);
  height: 37px;
}
.entries article {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 12px;
  row-gap: 5px;
  padding: 15px 0;
  border-bottom: 1px solid var(--line);
}
.entries article:first-child {
  padding-top: 3px;
}
.entries strong {
  font-size: 15px;
  overflow-wrap: anywhere;
}
.meta,
.byline {
  display: flex;
  gap: 6px 12px;
  flex-wrap: wrap;
  align-items: center;
  font-size: 12px;
  color: var(--soft);
}
.meta {
  gap: 8px;
}
.new {
  color: var(--purple);
  font-size: 12px;
}
.new::before {
  content: '';
  display: inline-block;
  background: currentColor;
  width: 6px;
  height: 6px;
  margin: 0 5px 2px 0;
  border-radius: 50%;
}
.actions {
  grid-area: 1/2/4/3;
  gap: 3px;
  flex-wrap: wrap;
}
.state,
.late {
  font-size: 12px;
  border-radius: 5px;
  padding: 2px 7px;
  background: var(--muted);
  color: var(--text);
}
.todo,
.notice {
  background: var(--lav);
  color: var(--dark);
}
.done {
  color: #0e795c;
  background: #e7f7f1;
}
.late,
.overdue {
  background: #fff0ed;
  color: #ab3043;
}
.late {
  padding: 6px 8px;
}
.expired {
  color: #ab3043;
}
.nothing {
  padding: 26px 0;
  display: grid;
  justify-items: center;
  gap: 9px;
  text-align: center;
}
.nothing svg {
  color: var(--purple);
}
.more {
  margin-top: 14px;
}
@container (max-width:550px) {
  .tabs.slim {
    gap: 15px;
  }
  .entries article {
    grid-template-columns: minmax(0, 1fr);
  }
  .actions {
    grid-area: auto;
    justify-content: flex-end;
    margin-top: 4px;
  }
  .byline {
    gap: 3px 12px;
  }
  .actions :deep(button) {
    min-height: 36px;
  }
}
</style>
