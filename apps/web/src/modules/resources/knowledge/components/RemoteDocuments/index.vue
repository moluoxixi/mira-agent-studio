<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { FileText, RefreshCw } from '@lucide/vue'
import type { RemoteDocument } from '@mira/contracts/knowledge'
import type { Service } from '@mira/contracts/mcp'
import { requestKnowledge } from '../../api'
import { team } from '../../../../../composables/useSession'
import { attempt } from '../../../../../composables/useUi'
import { useLatest } from '../../../../../composables/useLatest'
import Modal from '../../../../../components/Modal/index.vue'
import Empty from '../../../../../components/Empty/index.vue'
const props = defineProps<{ library: Service }>()
type Preview = { doc: RemoteDocument; parts: { id: string; content: string }[] }
const current = () => ({
  team: team.value.id,
  id: props.library.id,
  at: props.library.at,
  revision: props.library.knowledgeRevision,
})
const request = useLatest(() => JSON.stringify(current()))
const rows = ref<RemoteDocument[]>(),
  preview = ref<Preview>(),
  busy = ref(false),
  keyword = ref('')
const filtered = computed(
  () => rows.value?.filter((d) => d.name.toLowerCase().includes(keyword.value.trim().toLowerCase())) || [],
)
const label = { parsing: '解析中', queued: '等待解析', ready: '已解析', failed: '解析失败或已停用' }
async function load(doc?: RemoteDocument) {
  const active = request.begin()
  busy.value = true
  if (doc) {
    const data = await attempt(() =>
      requestKnowledge<Preview>({ ...current(), op: 'remoteDocument', doc: doc.id }),
    )
    if (active()) preview.value = data
  } else {
    const list = await attempt(() => requestKnowledge<RemoteDocument[]>({ ...current(), op: 'remoteList' }))
    if (active()) rows.value = list
  }
  if (active()) busy.value = false
}
onMounted(() => load())
</script>
<template>
  <section class="web-card stack">
    <div class="row wrap">
      <div class="grow">
        <h2>
          来源文档<span v-if="rows"> · {{ rows.length }}</span>
        </h2>
        <p class="hint">由 RAGFlow 维护。这里可查看解析片段，原件和版本请到来源系统核对。</p>
      </div>
      <input
        aria-label="查找来源文档"
        type="search"
        class="auto"
        placeholder="搜索文件名"
        v-model="keyword"
      />
      <Btn class="secondary sm" :why="busy ? '正在核对来源，请稍候' : ''" @click="load()"
        ><RefreshCw />刷新</Btn
      >
    </div>
    <p v-if="busy && !rows" role="status">正在读取来源文档…</p>
    <Empty v-else-if="!rows" title="暂时无法读取来源" detail="请检查连接和检索授权，再刷新重试。" />
    <Empty
      v-else-if="!filtered.length"
      :title="keyword ? '没有匹配的文件' : '来源未提供文档'"
      :detail="keyword ? '换个文件名试试。' : '在来源端加入文档后刷新。'"
    />
    <ul v-else class="remote">
      <li v-for="d in filtered" :key="d.id" class="row wrap">
        <FileText /><strong class="grow">{{ d.name }}</strong
        ><small>{{ label[d.state] }} · {{ d.chunks }} 个片段</small>
        <Btn
          class="secondary sm"
          :why="busy ? '正在读取，请稍候' : d.state !== 'ready' ? '请先在来源端完成解析并启用文档' : ''"
          @click="load(d)"
          >查看片段</Btn
        >
      </li>
    </ul>
  </section>
  <Modal v-if="preview" :title="preview.doc.name" :exit="() => (preview = undefined)" :width="800">
    <div class="stack">
      <p class="hint">来源解析结果 · {{ preview.parts.length }} 个片段 · 只读</p>
      <article v-for="(part, i) in preview.parts" :key="part.id" class="web-card">
        <small>片段 {{ i + 1 }}</small>
        <p class="part">{{ part.content }}</p>
      </article>
    </div>
  </Modal>
</template>
<style scoped>
.remote {
  list-style: none;
  padding: 0;
  margin: 0;
}
.remote li {
  border-top: 1px solid var(--line);
  padding: 14px 0;
}
.remote strong,
.part {
  overflow-wrap: anywhere;
}
.part {
  white-space: pre-wrap;
  line-height: 1.85;
  margin-top: 8px;
}
</style>
