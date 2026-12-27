<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, BookOpenText, FileSearch, RefreshCw, Search } from '@lucide/vue'
import { can, PlatformError } from '../../../../../utils/request/platform'
import type { AgentPath } from '@mira/contracts/platform'
import { go } from '../../../../../router/navigation'
import { availableAgents } from '../../../../workbench/agent/public'
import { useExpiration, useResourceAction } from '../../../authoring/public'
import { ResourceNotice } from '../../../authoring/ui'
import { useKnowledgeSearch } from '../../composables/useKnowledgeSearch'
import {
  products,
  libraryStatus,
  resolveCitation,
  type Status,
  type Source,
  type Hit,
  type LibraryPage,
} from '../../enterprise'
import {
  chunks,
  documents,
  enableSource,
  disableSource,
  issueDocument,
  probeSource,
  sources,
  type Chunk,
  type Doc,
  type Proof,
} from './client'

const op = useResourceAction()
const status = ref<Status>()
const catalog = ref<Source[]>([])
const source = ref('')
const proof = ref<Proof>()
const expired = useExpiration(() => [proof.value?.expiresMs])
const query = ref('')
const hits = ref<Hit[]>()
const citation = ref<Hit>()
const destinations = ref<AgentPath[]>([])
const destination = ref('')
const receiver = computed(() => destinations.value.find((a) => a.basisId === destination.value))
const docs = ref<LibraryPage<Doc>>()
const current = ref<Doc>()
const parts = ref<LibraryPage<Chunk>>()
const stop = new AbortController()
const retrieval = useKnowledgeSearch(stop.signal)
const pendingSearch = retrieval.pending
onScopeDispose(() => stop.abort())
const sourceLabel = { unbound: '尚未绑定', ready: '可用', blocked: '需要核对权限', offline: '已停用' }
const manage = computed(() => can('knowledge.probe') && (can('knowledge.bind') || can('knowledge.repair')))
const browse = computed(
  () => status.value?.state === 'ready' && status.value.canBrowse && can('knowledge.documents'),
)
const seek = computed(
  () => status.value?.state === 'ready' && status.value.canSearch !== false && can('knowledge.search'),
)
const searchWhy = computed(
  () =>
    op.reason ||
    (!can('knowledge.citation') && '请开通引用回读权限后再检索') ||
    (!pendingSearch.value && !query.value.trim() && '请填写检索问题或关键词'),
)
const verification = computed(
  () =>
    op.reason ||
    (!source.value && '请先选择知识源') ||
    (!proof.value && '先验证连接，再确认绑定') ||
    (expired(proof.value!.expiresMs) && '验证已过期，请重新验证连接'),
)
const notices: Record<string, string> = {
  BROWSE_UNAVAILABLE: '此知识源不支持分页，请使用检索。',
  SOURCE_MISMATCH: '来源与已锁定的数据集不符。请核对管理员配置。',
  RECONFIRM_REQUIRED: '知识源或访问范围已变化，请刷新后重新核对。',
  NOT_VISIBLE: '当前文档或引用已不可见，请刷新后按现有权限重新检索。',
}
function closeDocument() {
  current.value = undefined
  parts.value = undefined
}
function reset() {
  hits.value = undefined
  citation.value = undefined
  docs.value = undefined
  closeDocument()
}
watch(query, () => {
  hits.value = undefined
  citation.value = undefined
})
watch(source, () => {
  proof.value = undefined
})
async function protect(f: () => Promise<void>) {
  try {
    await f()
  } catch (e) {
    reset()
    if (e instanceof PlatformError && notices[e.code]) throw Error(notices[e.code])
    throw e
  }
}
function refresh() {
  if (op.reason) return
  reset()
  status.value = undefined
  catalog.value = []
  proof.value = undefined
  return op.run(async () => {
    const value = await libraryStatus()
    status.value = value
    if (seek.value) await retrieval.restore()
    if (value.state === 'unbound' && can('knowledge.catalog') && manage.value) {
      catalog.value = await sources()
      source.value = catalog.value[0]?.sourceId ?? ''
    } else if (value.state !== 'unbound') source.value = value.sourceId
  })
}
function probe() {
  const id = source.value,
    rev = status.value?.revision
  if (!id || rev === undefined) return
  proof.value = undefined
  return op.submit(async (command) => {
    const result = await probeSource(command, id, rev)
    if (source.value !== id) throw Error('所选来源已变化，请验证当前来源')
    proof.value = result
  }, '验证通过。请核对知识源后确认。')
}
function enable() {
  const data = proof.value,
    rev = status.value?.revision
  if (!data || rev === undefined || verification.value) return
  if (
    !rev &&
    !window.confirm('首次绑定将锁定本企业的知识源、命名空间和数据集。停用后仍保留该身份。确认绑定吗？')
  )
    return
  return op.submit(
    async (command) => {
      status.value = await enableSource(command, data, rev)
      reset()
      proof.value = undefined
    },
    rev ? '已按原来源修复' : '已绑定企业知识源',
  )
}
function disable() {
  const rev = status.value?.revision
  if (!rev || !window.confirm('停用后，所有空间的检索和旧引用都将停止使用。确认停用吗？')) return
  reset()
  return op.submit(async (command) => {
    status.value = await disableSource(command, rev)
    proof.value = undefined
  }, '知识源已停用，可验证同一来源后恢复')
}
function runSearch() {
  const question = query.value.trim(),
    scope = status.value
  if (searchWhy.value || !scope || !seek.value) return
  reset()
  return op.run(() =>
    protect(async () => {
      const result = pendingSearch.value ? await retrieval.lookup() : await retrieval.start(question, scope)
      if (question === query.value.trim()) hits.value = result
    }),
  )
}
function cite(hit: Hit) {
  citation.value = undefined
  destinations.value = []
  destination.value = ''
  return op.run(() =>
    protect(async () => {
      citation.value = await resolveCitation(hit.citationId, stop.signal)
      if (can('agents.available') && can('jobs.submit')) {
        destinations.value = (await availableAgents()).filter(
          (agent) => agent.fields.includes('knowledge') && agent.purpose === 'chat',
        )
        destination.value = destinations.value[0]?.basisId ?? ''
      }
    }),
  )
}
function useCitation() {
  const agent = receiver.value
  if (agent && citation.value)
    go('chat/' + agent.agentId + '/' + agent.basisId + '/' + citation.value.citationId)
}
function list(page: number) {
  const rev = status.value?.revision
  if (!rev || !browse.value) return
  reset()
  return op.submit((command) =>
    protect(async () => {
      docs.value = await documents(command, rev, page)
    }),
  )
}
function read(doc: Doc, page: number) {
  const rev = status.value?.revision,
    origin = docs.value
  if (!rev || !origin || !browse.value || !doc.ready) return
  parts.value = undefined
  return op.submit((command) =>
    protect(async () => {
      const result = await chunks(command, rev, doc.id, origin.page, page)
      docs.value = origin
      current.value = doc
      parts.value = result
    }),
  )
}
function issue(doc: Doc, active: boolean) {
  const rev = status.value?.revision
  if (
    !rev ||
    !window.confirm((active ? '向当前空间授权' : '从当前空间撤回') + '《' + doc.title + '》的这个版本吗？')
  )
    return
  return op.submit(
    (command) => protect(() => issueDocument(command, rev, doc, active)),
    active ? '已授权当前文档版本' : '已撤回当前文档版本',
  )
}
onMounted(refresh)
</script>

<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>企业知识库</h1>
        <p>按当前空间权限检索，回读每条引用的来源。</p>
      </div>
      <Btn class="secondary" :why="op.reason" @click="refresh"
        ><RefreshCw :size="15" aria-hidden="true" />刷新权限</Btn
      >
    </header>
    <ResourceNotice :op="op" />
    <section v-if="status" class="p-panel p-stack">
      <div class="p-row p-between">
        <h2 class="p-row">
          <BookOpenText :size="20" aria-hidden="true" />
          {{
            status.state === 'unbound'
              ? '本企业还没有知识源'
              : (status.title || status.sourceId) + ' · ' + products[status.provider]
          }}
        </h2>
        <span class="p-badge"
          >{{ sourceLabel[status.state] }}{{ status.revision ? ' · 修订 ' + status.revision : '' }}</span
        >
      </div>
      <p v-if="status.state === 'unbound'" class="p-muted">
        {{
          manage ? '请选择已授权的连接。首次绑定后只能修复同一来源。' : '请联系管理员绑定获准的企业知识源。'
        }}
      </p>
      <p v-else-if="status.state !== 'ready'" class="p-muted">
        检索与旧引用暂不可用。请核对空间授权、连接和来源版本后修复。
      </p>
      <form v-if="seek" class="search" role="search" @submit.prevent="runSearch">
        <div v-if="pendingSearch" class="search-box" role="status">
          <p>上次检索待核对。核对只读取原记录，不重复计费。</p>
          <code class="excerpt">{{ pendingSearch }}</code>
        </div>
        <div v-else class="search-box">
          <Search :size="18" aria-hidden="true" />
          <input
            v-model="query"
            :readonly="!!op.reason"
            maxlength="5000"
            autocomplete="off"
            aria-label="检索问题"
            placeholder="输入问题或关键词，查找有依据的片段"
          />
        </div>
        <Btn type="submit" class="primary" :why="searchWhy">{{ pendingSearch ? '按原号核对' : '检索' }}</Btn>
      </form>
      <p v-if="status.state === 'ready' && !seek && !browse" class="p-muted">
        当前账号没有检索或文档阅读权限，请向管理员申请访问。
      </p>
      <div v-if="status.state === 'ready' && (seek || browse)" class="p-row p-between">
        <p class="p-muted">
          检索、翻页和读取片段将访问 {{ products[status.provider] }}，按实际调用计量。{{
            status.provider === 'fastgpt' ? '此来源仅支持检索。' : ''
          }}
        </p>
        <Btn v-if="browse" class="secondary" :why="op.reason" @click="list(1)"
          ><FileSearch :size="16" aria-hidden="true" />浏览文档</Btn
        >
      </div>
    </section>

    <section v-if="hits" class="p-stack" aria-live="polite">
      <h2>
        {{ hits.length ? '找到 ' + hits.length + ' 处依据' : '未找到匹配的内容，请尝试更具体的关键词' }}
      </h2>
      <article v-for="(hit, i) in hits" :key="hit.citationId" class="p-panel p-stack">
        <div class="p-row p-between">
          <strong>{{ i + 1 }} · {{ hit.title }}</strong>
          <Btn class="secondary" :why="op.reason" @click="cite(hit)">核对引用</Btn>
        </div>
        <p class="excerpt">{{ hit.text }}</p>
        <aside v-if="citation?.citationId === hit.citationId" class="source">
          <strong>已按当前权限回读</strong>
          <p>{{ citation.text }}</p>
          <div v-if="can('agents.available') && can('jobs.submit')" class="p-row">
            <select v-if="destinations.length" v-model="destination" aria-label="接收引用的助手">
              <option v-for="agent in destinations" :key="agent.basisId" :value="agent.basisId">
                {{ agent.title }} · 版本 {{ agent.version }} · {{ agent.target }}
              </option>
            </select>
            <Btn
              class="secondary"
              :why="
                op.reason || (!receiver && '当前没有获准接收知识引用的助手，请管理员开放相应版本的知识权限')
              "
              @click="useCitation"
              >带到对话</Btn
            >
          </div>
          <details>
            <summary>引用与来源位置</summary>
            文档 {{ citation.documentId }} · 片段 {{ citation.chunkId }}<br />引用 {{ citation.citationId }}
          </details>
        </aside>
      </article>
    </section>

    <section v-if="docs && !current" class="p-panel p-stack">
      <div class="p-row p-between">
        <h2>可见文档 · 第 {{ docs.page }} 页</h2>
        <div class="p-row">
          <Btn
            class="secondary"
            :why="op.reason || (docs.page === 1 && '当前已是第一页，向后翻页后可返回')"
            @click="list(docs.page - 1)"
            ><ArrowLeft :size="15" aria-hidden="true" />上一页</Btn
          >
          <Btn
            class="secondary"
            :why="op.reason || (!docs.more && '当前已是最后一页，来源更新后可重新浏览')"
            @click="list(docs.page + 1)"
            >下一页<ArrowRight :size="15" aria-hidden="true"
          /></Btn>
        </div>
      </div>
      <p v-if="!docs.items.length" class="p-muted">本页暂无可见文档。</p>
      <article v-for="doc of docs.items" :key="doc.id" class="p-row p-between doc">
        <strong>{{ doc.title }}</strong>
        <div class="p-row">
          <Btn
            v-if="can('knowledge.chunks')"
            class="secondary"
            :why="op.reason || (!doc.ready && '上游仍在编排文档，请稍后重新加载')"
            @click="read(doc, 1)"
            >阅读</Btn
          >
          <Btn
            v-if="can('knowledge.issue')"
            class="secondary"
            :why="op.reason || (!doc.documentVersion && '请等待文档版本就绪后刷新')"
            @click="issue(doc, true)"
            >授权本版</Btn
          >
          <Btn
            v-if="can('knowledge.withdraw')"
            class="secondary"
            :why="op.reason || (!doc.documentVersion && '请等待文档版本就绪后刷新')"
            @click="issue(doc, false)"
            >撤回授权</Btn
          >
        </div>
      </article>
    </section>
    <section v-if="current && parts" class="p-panel p-stack">
      <div class="p-row p-between">
        <h2>{{ current.title }}</h2>
        <Btn class="secondary" :why="op.reason" @click="closeDocument">返回文档列表</Btn>
      </div>
      <p v-if="!parts.items.length" class="p-muted">此页没有可阅读的片段。</p>
      <p v-for="part in parts.items" :key="part.id" class="excerpt">
        {{ part.text }}<small v-if="part.truncated">（内容较长，仅展示节选）</small>
      </p>
      <div class="p-actions">
        <Btn v-if="parts.page > 1" class="secondary" :why="op.reason" @click="read(current, parts.page - 1)"
          >上一页</Btn
        >
        <span>第 {{ parts.page }} 页</span>
        <Btn v-if="parts.more" class="secondary" :why="op.reason" @click="read(current, parts.page + 1)"
          >下一页</Btn
        >
      </div>
    </section>

    <details
      v-if="status && (manage || can('knowledge.disable'))"
      class="p-panel"
      :open="status.state !== 'ready'"
    >
      <summary>管理知识源</summary>
      <div class="p-stack manage">
        <template v-if="manage">
          <label v-if="status.state === 'unbound'" class="p-field"
            >可用来源
            <output v-if="op.reason">{{ source }} · {{ op.reason }}</output>
            <select v-else v-model="source">
              <option value="">请选择已授权的知识源</option>
              <option v-for="s in catalog" :key="s.sourceId" :value="s.sourceId">
                {{ s.title || s.sourceId }} · {{ products[s.provider] }}
              </option>
            </select></label
          >
          <p v-else class="p-muted">只能修复已锁定的知识源。验证会调用上游连接并按实际用量计费。</p>
          <p v-if="proof" role="status">
            {{ proof.title || proof.sourceId }} · {{ products[proof.provider] }}，确认有效至
            {{ new Date(proof.expiresMs).toLocaleString('zh-CN') }}
          </p>
        </template>
        <div class="p-row">
          <Btn
            v-if="manage"
            class="secondary"
            :why="op.reason || (!source && '请先配置并选择获准使用的知识源')"
            @click="probe"
            >验证连接（计费）</Btn
          >
          <Btn
            v-if="manage && can(status.revision ? 'knowledge.repair' : 'knowledge.bind')"
            class="primary"
            :why="verification"
            @click="enable"
            >{{ status.revision ? '修复同一来源' : '确认绑定' }}</Btn
          >
          <Btn
            v-if="status.state === 'ready' && can('knowledge.disable')"
            class="danger"
            :why="op.reason"
            @click="disable"
            >停用知识源</Btn
          >
        </div>
      </div>
    </details>
  </div>
</template>
<style scoped>
.search {
  display: flex;
  gap: 10px;
  align-items: stretch;
}
.search-box {
  min-width: 0;
  flex: 1;
  position: relative;
}
.search-box svg {
  position: absolute;
  left: 13px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--soft);
}
.search-box input {
  padding: 12px 14px 12px 40px;
}
.excerpt,
.source {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  line-height: 1.8;
}
.source {
  padding: 12px 16px;
  border-inline-start: 3px solid var(--purple);
  background: var(--muted);
}
.doc {
  padding-top: 14px;
  border-top: 1px solid var(--line);
}
.manage {
  padding-top: 14px;
}
summary {
  cursor: pointer;
  color: var(--text);
  font-weight: 550;
}
</style>
