<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ShieldCheck } from '@lucide/vue'
import { admin } from '../../../../../permissions/access'
import { requestImpact } from '../../api'
import { data } from '../../../../../composables/useSession'
import { dateTime, now } from '../../../../../utils/time'
import { go } from '../../../../../router/navigation'
import { toast, ui } from '../../../../../composables/useUi'
import type { ImpactInbox } from '@mira/domain/impact'
import ImpactDetails from '../ImpactDetails/index.vue'
import Modal from '../../../../../components/Modal/index.vue'

const inbox = ref<ImpactInbox>(),
  open = ref(false),
  failed = ref(false),
  pending = ref(false)
const identity = computed(() => [data.value?.me.id, data.value?.team.id, data.value?.role].join('/'))
const unread = computed(() => inbox.value?.unread || 0)
const why = computed(() =>
  pending.value ? '正在更新，完成后即可继续' : !unread.value ? '暂无未读通知，有新通知后即可标记' : '',
)
let seq = 0
async function load(read = false) {
  const me = data.value
  if (!me) return
  const n = ++seq
  pending.value = true
  try {
    const result = await requestImpact<ImpactInbox>(
      {
        team: me.team.id,
        op: read ? 'read' : 'notices',
        ids: read
          ? inbox.value?.notices.filter((notice) => !notice.seen).map((notice) => notice.id)
          : undefined,
      },
      me.me.id,
    )
    if (n === seq) {
      inbox.value = result
      failed.value = false
      if (read) toast('已将本页通知标为已读')
    }
  } catch {
    if (n === seq) {
      failed.value = true
      inbox.value = undefined
    }
  } finally {
    if (n === seq) pending.value = false
  }
}
watch(
  identity,
  () => {
    seq++
    open.value = false
    inbox.value = undefined
    void load()
  },
  { immediate: true },
)
watch(
  () => [data.value?.stamp, Math.floor(now.value / 3600000)].join('/'),
  () => void load(),
)
function review() {
  open.value = false
  go('business/impact')
}
function show() {
  open.value = true
  void load()
}
</script>
<template>
  <button
    class="impact-link"
    :class="{ collapsed: ui.compact }"
    @click="show"
    :aria-label="'权限通知，未读 ' + unread + ' 条'"
    title="权限通知"
  >
    <ShieldCheck /><span>权限通知</span>
    <b v-if="unread || inbox?.due">{{ unread || '待复核' }}</b>
  </button>
  <Modal v-if="open" title="权限通知" :exit="() => (open = false)" :width="660">
    <div class="stack">
      <div v-if="admin" class="info row wrap">
        <div class="grow">
          {{ inbox?.due ? '有 ' + inbox.due + ' 项岗位权限待复核' : '按工号核对授权和到期日' }}
        </div>
        <button class="text-btn" @click="review">查看权限清单</button>
      </div>
      <p v-if="failed">
        无法读取通知，请检查团队权限后重试。<button class="text-btn" @click="load()">重新读取</button>
      </p>
      <p v-else-if="!inbox?.notices.length">
        {{ pending ? '正在读取通知…' : '暂无通知。你负责的助手或岗位权限变化后，会在这里提醒你。' }}
      </p>
      <template v-else>
        <details v-for="notice in inbox.notices" :key="notice.id" class="notice-row">
          <summary>
            <strong>{{ notice.title }}</strong> · {{ notice.items.length }} 项
            <small>{{ dateTime(notice.at) }}</small><b v-if="!notice.seen">未读</b>
          </summary>
          <ImpactDetails :items="notice.items" />
        </details>
      </template>
    </div>
    <template #footer>
      <Btn class="secondary" :why="why" @click="load(true)">本页标为已读</Btn>
      <button class="primary" @click="open = false">关闭</button>
    </template>
  </Modal>
</template>
<style scoped>
.impact-link {
  gap: 10px;
  padding: 9px 12px;
  border-radius: 8px;
  color: var(--text);
  width: 100%;
  justify-content: flex-start;
}
.impact-link svg {
  height: 18px;
  width: 18px;
}
.impact-link:hover {
  background: var(--muted);
}
.impact-link b,
.notice-row b {
  font-size: 12px;
  color: var(--dark);
  background: var(--lav);
  padding: 2px 6px;
  border-radius: 8px;
  margin-left: auto;
}
.notice-row {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
  min-width: 0;
}
.notice-row summary {
  cursor: pointer;
  padding-block: 4px;
  overflow-wrap: anywhere;
}
.notice-row small,
.notice-row b {
  margin-left: 8px;
}
@media (min-width: 821px) {
  .impact-link.collapsed {
    justify-content: center;
  }
  .impact-link.collapsed span,
  .impact-link.collapsed b {
    display: none;
  }
}
</style>
