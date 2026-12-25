<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import { Search, ChevronRight, FileText, ArrowLeft, X, BookOpenText } from '@lucide/vue'
import { libraryPaths } from '../../api'
import { useEnterprise } from '../../../../../utils/request/session'
import Empty from '../../../../../components/Empty/index.vue'
import Modal from '../../../../../components/Modal/index.vue'
import { products, retrieve, type Hit, type Status } from '../../enterprise'

type Entry = { id: string; title: string; ready: boolean }
type Chunk = { id: string; text: string; truncated: boolean }
type Page<T> = { items: T[]; page: number; more: boolean }
const { status } = defineProps<{ status: Extract<Status, { state: 'ready' | 'offline' | 'blocked' }> }>()
const emit = defineEmits<{ refresh: [] }>()
const call = useEnterprise()
const query = ref(''),
  searched = ref(''),
  error = ref(''),
  busy = ref(false)
const hits = ref<Hit[]>(),
  documents = ref<Page<Entry>>(),
  selected = ref<Entry>(),
  chunks = ref<Page<Chunk>>(),
  reference = ref<Hit>()
const modalError = ref('')
const dialog = computed(() => !!(reference.value || selected.value))
const wait = computed(() => (busy.value ? '正在读取知识库，请稍候再试' : ''))
const searchWhy = computed(() => wait.value || (!query.value.trim() ? '请输入关键词或问题' : ''))
const expectedRevision = status.revision
let active: AbortController | undefined
function abort() {
  active?.abort()
  busy.value = false
}
onScopeDispose(abort)
function clearReader() {
  abort()
  selected.value = undefined
  chunks.value = undefined
  reference.value = undefined
  modalError.value = ''
}
function clearSearch() {
  clearReader()
  hits.value = undefined
  searched.value = ''
  error.value = ''
}
watch(
  query,
  () => {
    if (searched.value) clearSearch()
  },
  { flush: 'sync' },
)
async function run<T>(work: (s: AbortSignal) => Promise<T>, show: (value: T) => void) {
  abort()
  const controller = (active = new AbortController())
  error.value = modalError.value = ''
  busy.value = true
  try {
    const result = await work(controller.signal)
    if (!controller.signal.aborted) show(result)
  } catch (e) {
    if (controller.signal.aborted) return
    const message = e instanceof Error ? e.message : '无法读取知识库，请稍后重试。'
    if ([401, 403, 404, 409, 503].includes(Number((e as { status?: number })?.status))) {
      hits.value = documents.value = undefined
      clearReader()
    }
    if (dialog.value) modalError.value = message
    else error.value = message
  } finally {
    if (active === controller) busy.value = false
  }
}
function search() {
  if (searchWhy.value) return
  clearSearch()
  searched.value = query.value.trim()
  void run(
    (s) => retrieve(call, status, searched.value, s),
    (items) => (hits.value = items),
  )
}
function list(page = 1) {
  if (!status.canBrowse) return
  documents.value = undefined
  void run(
    (s) => call<Page<Entry>>(libraryPaths.documents, { page, expectedRevision }, s),
    (result) => (documents.value = result),
  )
}
function open(entry: Entry, page = 1) {
  const documentPage = documents.value?.page
  if (!documentPage || !entry.ready) return
  selected.value = entry
  chunks.value = undefined
  void run(
    (s) =>
      call<Page<Chunk>>(
        libraryPaths.chunks,
        { page, documentPage, documentId: entry.id, expectedRevision },
        s,
      ),
    (result) => (chunks.value = result),
  )
}
function cite(item: Hit) {
  void run(
    (s) => call<Hit>(libraryPaths.citation, { citationId: item.citationId }, s),
    (result) => (reference.value = result),
  )
}
function reset() {
  query.value = ''
  clearSearch()
  if (!documents.value) list()
}
onMounted(() => list())
</script>
<template>
  <form class="search-box" role="search" @submit.prevent="search">
    <Search :size="20" class="search-icon" />
    <input
      v-model="query"
      type="text"
      maxlength="5000"
      autocomplete="off"
      placeholder="输入关键词或问题，查找相关文档"
      aria-label="检索问题"
    />
    <button type="button" class="ico" v-if="query" aria-label="清空检索" @click="reset">
      <X :size="16" />
    </button>
    <Btn type="submit" class="primary" :why="searchWhy">检索</Btn>
  </form>
  <p class="hint notice">
    问题将发送至 {{ products[status.provider] }}。{{
      status.canBrowse ? '文档和片段由原知识库提供。' : '当前连接仅开放检索与引用查看。'
    }}
  </p>
  <div v-if="error" class="info warn row wrap" role="alert">
    <span class="grow">{{ error }}</span>
    <button class="text-btn" @click="emit('refresh')">重新加载</button>
  </div>
  <div v-else-if="searched" class="stack">
    <div class="row wrap">
      <button class="text-btn" @click="reset"><ArrowLeft />返回知识库</button>
      <span v-if="hits" class="push hint">{{ hits.length }} 个相关片段</span>
    </div>
    <div v-if="!hits" role="status" class="hint">正在检索…</div>
    <Empty
      v-else-if="!hits.length"
      title="未找到相关片段"
      detail="请尝试更具体的关键词，或核对文档是否已在原知识库完成索引。"
    />
    <article v-for="hit in hits" :key="hit.citationId" class="web-card stack small">
      <div class="row wrap">
        <FileText class="purple" :size="18" /><strong class="grow">{{ hit.title }}</strong>
        <Btn :why="wait" class="text-btn" @click="cite(hit)">查看引用<ChevronRight /></Btn>
      </div>
      <p class="excerpt">{{ hit.text }}</p>
    </article>
  </div>
  <template v-else-if="status.canBrowse">
    <div class="row wrap list-heading">
      <h2>知识文档</h2>
      <small class="push">只读</small>
    </div>
    <div v-if="!documents" role="status" class="info">正在读取文档…</div>
    <template v-else>
      <div v-if="documents.items.length" class="web-list">
        <div v-for="doc in documents.items" :key="doc.id" class="entry row">
          <span class="file-icon"><FileText :size="20" /></span>
          <strong class="grow title">{{ doc.title }}</strong>
          <Btn
            class="text-btn"
            :why="wait || (!doc.ready ? '文档还没有可读片段，请在原知识库完成索引后刷新' : '')"
            @click="open(doc)"
          >
            {{ doc.ready ? '查阅' : '索引未完成' }}<ChevronRight />
          </Btn>
        </div>
      </div>
      <Empty v-else title="本页暂无可读文档" detail="可在原知识库核对文档状态和访问权限。" />
      <div v-if="documents.page > 1 || documents.more" class="row end">
        <Btn
          class="secondary"
          :why="wait || (documents.page === 1 ? '当前是第一页，进入后续页后可返回' : '')"
          @click="list(documents.page - 1)"
          >上一页</Btn
        >
        第 {{ documents.page }} 页
        <Btn
          class="secondary"
          :why="wait || (!documents.more ? '已经是最后一页，新增文档后请刷新' : '')"
          @click="list(documents.page + 1)"
          >下一页</Btn
        >
      </div>
    </template>
  </template>
  <div v-else class="search-only">
    <BookOpenText :size="30" class="purple" />
    <h3>检索知识库</h3>
    <p class="hint">输入问题即可查看匹配的文档片段。浏览完整目录请前往原知识库。</p>
  </div>

  <Modal v-if="dialog" :title="reference ? '引用片段' : '查阅文档'" :width="696" :exit="clearReader">
    <div class="stack">
      <h3 class="title">{{ reference?.title || selected?.title }}</h3>
      <p class="hint">
        {{ products[status.provider] }} · {{ reference ? '检索时的引用快照' : '当前可读的索引片段' }}
      </p>
      <p class="info warn" v-if="modalError" role="alert">{{ modalError }}</p>
      <template v-else-if="reference">
        <p class="excerpt">{{ reference.text }}</p>
        <div class="ref-meta">
          文档编号　{{ reference.documentId }}<br />片段编号　{{ reference.chunkId }}
        </div>
      </template>
      <template v-else-if="chunks && selected">
        <div v-if="!chunks.items.length" class="info">本页没有可读片段。</div>
        <section class="passage" v-for="(chunk, i) in chunks.items" :key="chunk.id">
          <small v-if="chunks.items.length > 1">片段 {{ i + 1 }}</small>
          <p class="excerpt">{{ chunk.text }}</p>
          <small v-if="chunk.truncated">本片段仅展示前 4000 字，完整内容请在原知识库查看。</small>
        </section>
        <div v-if="chunks.page > 1 || chunks.more" class="row end">
          <button class="secondary" v-if="chunks.page > 1" @click="open(selected, chunks.page - 1)">
            上一页
          </button>
          第 {{ chunks.page }} 页
          <button class="secondary" v-if="chunks.more" @click="open(selected, chunks.page + 1)">
            下一页
          </button>
        </div>
      </template>
      <p v-else role="status">正在读取文档…</p>
    </div>
  </Modal>
</template>
<style scoped>
.search-box {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px solid var(--line);
  background: #fff;
  border-radius: 13px;
  padding: 8px 9px 8px 16px;
}
.search-box:focus-within {
  border-color: var(--purple);
  box-shadow: 0 0 0 3px #694ee914;
}
.search-box input,
.search-box input:focus {
  flex: 1;
  min-width: 0;
  border: 0;
  box-shadow: none;
  outline: none;
  padding: 0 4px;
  height: 36px;
}
.search-icon {
  color: var(--soft);
  flex: none;
}
.search-box .primary {
  min-width: 80px;
}
.notice {
  margin: 10px 0 30px;
  line-height: 1.65;
}
.list-heading {
  margin-bottom: 13px;
}
.list-heading h2 {
  font-size: 17px;
}
.file-icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 39px;
  border-radius: 8px;
  background: #f2f0fd;
  color: var(--purple);
  flex: none;
}
.title,
.ref-meta,
.excerpt {
  overflow-wrap: anywhere;
}
.excerpt {
  white-space: pre-wrap;
  font-size: 14px;
  line-height: 1.9;
  color: var(--text);
}
.ref-meta {
  font-size: 12px;
  line-height: 2;
  color: var(--soft);
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.passage + .passage {
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
.search-only {
  text-align: center;
  margin-top: 64px;
}
.search-only h3 {
  margin: 14px 0 6px;
}
@media (max-width: 560px) {
  .search-box {
    padding-left: 10px;
    gap: 4px;
  }
  .search-box .primary {
    min-width: 0;
  }
  .search-icon {
    display: none;
  }
  .web-list > .entry {
    flex-wrap: nowrap;
  }
  .web-list > .entry > .grow {
    flex: 1;
    min-width: 0;
  }
}
</style>
