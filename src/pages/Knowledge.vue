<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Plus,
  FolderOpen,
  FileText,
  Search,
  Upload,
  Cable,
  BookOpenText,
  Download,
  Trash2,
  History,
  ArrowRight,
  Cloud,
} from '@lucide/vue'
import { team, admin, show, go, ui, act, api, attempt, dateTime, toast } from '../studio'
import { acceptFiles, extractFile, download } from '../web'
import type { DocumentMeta, Excerpt, ResourceFile } from '../../shared/web'
import Modal from '../components/Modal.vue'
import Empty from '../components/Empty.vue'
const libraries = computed(() => team.value.services.filter((s) => ['knowledge', 'ragflow'].includes(s.type)))
const selected = ref(libraries.value[0]?.id || '')
const library = computed(() => libraries.value.find((s) => s.id === selected.value))
const modal = ref(''),
  name = ref(''),
  description = ref(''),
  body = ref(''),
  keyword = ref('')
const file = ref<HTMLInputElement>(),
  uploading = ref(false),
  pending = ref<ResourceFile[]>([])
const docs = computed(
  () =>
    library.value?.documents?.filter((d) =>
      d.name.toLowerCase().includes(keyword.value.trim().toLowerCase()),
    ) || [],
)
const view = ref<DocumentMeta>(),
  versions = ref<DocumentMeta[]>([]),
  snapshot = ref(0)
const query = ref(''),
  hits = ref<Excerpt[]>(),
  tab = ref(library.value?.type === 'ragflow' ? '检索测试' : '文档')
const busy = computed(() => (ui.pending || uploading.value ? '正在处理，请稍候' : ''))
const bound = computed(
  () => team.value.agents.filter((a) => a.draft.services.some((s) => s.id === selected.value)).length,
)
function pick(id: string) {
  selected.value = id
  hits.value = undefined
  query.value = ''
  keyword.value = ''
  tab.value = library.value?.type === 'ragflow' ? '检索测试' : '文档'
}
function create() {
  name.value = ''
  description.value = ''
  modal.value = 'create'
}
async function createLibrary() {
  const id = await act(
    { op: 'kb.create', name: name.value, description: description.value },
    '已创建知识库，可在 Agent 的 MCP 服务中选择',
  )
  if (id) {
    modal.value = ''
    pick(id)
  }
}
function write() {
  view.value = undefined
  snapshot.value = 0
  versions.value = []
  name.value = ''
  body.value = ''
  modal.value = 'doc'
}
async function read(doc: DocumentMeta, v = doc.v) {
  await attempt(async () => {
    const result = await api<{ content: string; versions: DocumentMeta[] }>('knowledge', {
      team: team.value.id,
      id: selected.value,
      doc: doc.id,
      v,
      op: 'read',
    })
    view.value = doc
    versions.value = result.versions
    snapshot.value = v
    body.value = result.content
    name.value = result.versions.find((t) => t.v === v)!.name
    modal.value = 'doc'
  })
}
function changeVersion(e: Event) {
  if (view.value) read(view.value, Number((e.target as HTMLSelectElement).value))
}
async function save() {
  const doc = view.value
  if (
    await act(
      { op: 'kb.save', id: selected.value, doc: doc?.id, v: doc?.v, name: name.value, content: body.value },
      '已保存并更新检索索引',
    )
  ) {
    modal.value = ''
    hits.value = undefined
  }
}
async function remove() {
  if (
    await act(
      { op: 'kb.remove', id: selected.value, doc: view.value?.id, v: view.value?.v },
      '已删除文档和检索索引',
    )
  ) {
    modal.value = ''
    hits.value = undefined
  }
}
async function upload(list: File[]) {
  if (file.value) file.value.value = ''
  if (!list.length || !admin.value || uploading.value) return
  uploading.value = true
  await attempt(async () => {
    if (list.length > 16) throw Error('每次最多选择 16 份文档')
    const next: ResourceFile[] = []
    for (const f of list) next.push(await extractFile(f))
    pending.value = next
    modal.value = 'batch'
  })
  uploading.value = false
}
const conflict = computed(() =>
  pending.value.find(
    (f, i, arr) =>
      !f.name.trim() ||
      arr.some((x, j) => i !== j && x.name.trim() === f.name.trim()) ||
      library.value?.documents?.some((d) => d.name === f.name.trim()),
  ),
)
async function saveBatch() {
  if (conflict.value) return
  uploading.value = true
  const target = selected.value
  try {
    while (pending.value.length) {
      const current = pending.value[0]!
      if (!(await act({ op: 'kb.save', id: target, name: current.name, content: current.text }))) return
      pending.value.shift()
    }
    hits.value = undefined
    modal.value = ''
    toast('已导入文档并更新检索索引')
  } finally {
    uploading.value = false
  }
}
async function search() {
  if (!query.value.trim() || busy.value) return
  const at = selected.value,
    q = query.value
  const result = await attempt(() =>
    api<Excerpt[]>('knowledge', { op: 'search', team: team.value.id, id: at, question: q }),
  )
  if (result && at === selected.value && q === query.value) hits.value = result
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>知识库</h1>
      <p>集中维护业务资料，让 Agent 通过 MCP 检索和引用相关段落。</p>
    </div>
    <div class="row wrap" v-if="admin">
      <button class="secondary" @click="go('mcp')"><Cable />接入 RAGFlow</button
      ><button class="primary" @click="create"><Plus />新建知识库</button>
    </div>
  </header>
  <Empty
    v-if="!libraries.length"
    title="还没有团队知识库"
    :detail="
      admin
        ? '从一份交接制度或常见问题开始，支持 PDF、Word、Excel 和文本资料。'
        : '请联系管理员创建或接入知识库。'
    "
  >
    <button class="primary" v-if="admin" @click="create"><BookOpenText />创建第一个知识库</button>
  </Empty>
  <div class="web-split" v-else-if="library">
    <div class="web-options">
      <button v-for="s in libraries" :key="s.id" :class="{ selected: s.id === selected }" @click="pick(s.id)">
        <span class="row"
          ><component :is="s.type === 'ragflow' ? Cloud : FolderOpen" :size="17" /><strong
            class="ellipsis grow"
            >{{ s.name }}</strong
          ></span
        >
        <span class="hint"
          >{{ s.type === 'ragflow' ? 'RAGFlow' : (s.documents?.length || 0) + ' 份文档' }} ·
          {{ s.enabled && s.allowed.length ? '已启用' : '未授权' }}</span
        >
      </button>
    </div>
    <div class="stack">
      <div class="web-card stack">
        <div class="row wrap">
          <div class="grow">
            <h2>{{ library.name }}</h2>
            <p class="hint">{{ library.description }} · {{ bound }} 个草稿正在使用</p>
          </div>
          <button class="text-btn" @click="show('connect', { id: selected })">
            {{ admin ? '管理授权' : '查看授权' }}<ArrowRight />
          </button>
        </div>
        <p class="role-note">
          在编辑页的「MCP 服务」中选择「{{ library.name }} · 检索相关片段」。每次提问最多召回 4
          段，更新内容会使旧对话和试跑记录失效。
        </p>
      </div>
      <div class="row wrap">
        <div class="tabs slim">
          <button
            v-for="t of library.type === 'ragflow' ? ['检索测试'] : ['文档', '检索测试']"
            @click="tab = t"
            :class="{ active: tab === t }"
          >
            {{ t }}
          </button>
        </div>
        <div class="push row wrap" v-if="admin && tab === '文档'">
          <input
            hidden
            type="file"
            multiple
            :accept="acceptFiles"
            ref="file"
            @change="upload(Array.from(file?.files || []))"
          />
          <button class="secondary sm" @click="write"><Plus />写文档</button>
          <Btn class="primary sm" :why="busy" @click="file?.click()"
            ><Upload />{{ uploading ? '处理中' : '导入文档' }}</Btn
          >
        </div>
      </div>
      <template v-if="tab === '文档'">
        <div
          v-if="admin"
          @dragover.prevent
          @drop.prevent="upload(Array.from($event.dataTransfer?.files || []))"
          class="role-note drop-note"
        >
          <Upload :size="16" />可将 PDF、DOCX、XLSX、TXT、Markdown 或 CSV
          文件拖到这里。只保存提取后的文字，每份最多 10 万字。
        </div>
        <label class="search" v-if="(library.documents?.length || 0) > 3"
          ><Search /><input v-model="keyword" placeholder="按文档名搜索"
        /></label>
        <div v-if="docs.length" class="web-list">
          <div class="entry" v-for="d in docs" :key="d.id">
            <span class="icon-sq teal"><FileText /></span>
            <div class="grow">
              <strong>{{ d.name }}</strong>
              <p class="hint">
                v{{ d.v }} · {{ d.chars.toLocaleString() }} 字 · {{ d.chunks }} 段 · {{ d.by }} ·
                {{ dateTime(d.at) }}
              </p>
            </div>
            <button class="text-btn" @click="read(d)">
              {{ admin ? '查看与编辑' : '查看' }}<ArrowRight />
            </button>
          </div>
        </div>
        <Empty
          v-else
          title="这里还没有匹配的文档"
          :detail="keyword ? '试试其他文档名。' : '添加一份文档后，可以在检索测试中验证效果。'"
        />
      </template>
      <template v-else>
        <div class="row">
          <input
            class="grow"
            v-model="query"
            maxlength="5000"
            @keydown.enter="search"
            placeholder="输入实际业务问题，如交接记录需要哪些信息？"
            aria-label="检索问题"
          />
          <Btn
            class="primary"
            @click="search"
            :why="
              busy ||
              (!query.trim()
                ? '请先输入问题'
                : !library.enabled || !library.allowed.length
                  ? '请管理员先授权检索'
                  : '')
            "
            ><Search />检索</Btn
          >
        </div>
        <div v-if="hits" class="stack">
          <p class="hint">命中 {{ hits.length }} 段 · 按相关性排序 · 不消耗模型用量</p>
          <div class="web-card stack small" v-for="(hit, i) in hits">
            <strong>{{ i + 1 }}. {{ hit.name }}</strong>
            <p class="excerpt">{{ hit.text }}</p>
          </div>
          <Empty
            v-if="!hits.length"
            title="未找到相关片段"
            detail="可尝试更具体的关键词，或检查资料是否完整。"
          />
        </div>
      </template>
    </div>
  </div>
  <Modal
    v-if="modal"
    :title="
      modal === 'create'
        ? '新建知识库'
        : modal === 'batch'
          ? '确认导入'
          : modal === 'remove'
            ? '删除文档'
            : view
              ? '文档与版本'
              : '写文档'
    "
    :exit="
      () => {
        if (!uploading) modal = ''
      }
    "
    :width="modal === 'doc' ? 680 : 520"
  >
    <div class="stack">
      <template v-if="modal === 'create'">
        <label class="field"
          ><span>知识库名称</span><input v-model="name" maxlength="40" placeholder="如，门店制度"
        /></label>
        <label class="field"
          ><span>用途说明</span
          ><textarea
            rows="3"
            v-model="description"
            maxlength="140"
            placeholder="让业务团队知道何时使用这份资料"
          />
        </label>
      </template>
      <template v-if="modal === 'batch'">
        <p class="hint">
          将向「{{ library?.name }}」添加 {{ pending.length }} 份文档。团队编辑者可查看原文，绑定的 Agent
          可读取相关片段。
        </p>
        <div class="row" v-for="(f, i) of pending">
          <input class="grow" aria-label="文件名" v-model="f.name" maxlength="120" /><span class="hint"
            >{{ f.text.length }} 字</span
          ><Btn class="ico" tip="移除此项" :why="busy" @click="pending.splice(i, 1)"><Trash2 /></Btn>
        </div>
        <p class="info warn" v-if="conflict">
          名称重复或为空，请更名。需要更新原文档时请在文档列表中点击「查看与编辑」。
        </p>
      </template>
      <p v-if="modal === 'remove'">
        「{{ view?.name }}」的所有版本和检索索引都将被删除。已完成的历史回答会保留。
      </p>
      <template v-if="modal === 'doc'">
        <div v-if="view" class="row wrap">
          <History :size="17" /><select
            class="auto"
            :value="snapshot"
            @change="changeVersion"
            aria-label="历史版本"
          >
            <option v-for="v of versions" :value="v.v">v{{ v.v }} · {{ dateTime(v.at) }} · {{ v.by }}</option>
          </select>
          <Btn class="ico push" tip="下载文字" @click="download(name + '-v' + snapshot + '.txt', body)"
            ><Download
          /></Btn>
          <Btn v-if="admin" class="ico danger-text" tip="删除所有版本" @click="modal = 'remove'"
            ><Trash2
          /></Btn>
        </div>
        <label class="field"
          ><span>文档名</span><input v-model="name" maxlength="120" :readonly="!admin"
        /></label>
        <label class="field"
          ><span
            >正文<b>{{ body.length }} / 100000</b></span
          ><textarea v-model="body" :readonly="!admin" maxlength="100000" rows="14" />
        </label>
        <p class="hint">
          按段切分并索引，只将匹配的文字交给模型。{{
            view && admin ? '保存后将生成 v' + (view.v + 1) + '，旧版本仍可查看。' : ''
          }}
        </p>
      </template>
    </div>
    <template #footer>
      <Btn class="secondary" :why="busy" @click="modal = modal === 'remove' ? 'doc' : ''">{{
        modal === 'remove' ? '返回' : '关闭'
      }}</Btn>
      <Btn
        v-if="modal === 'create'"
        class="primary"
        :why="busy || (!name.trim() ? '请填写知识库名称' : '')"
        @click="createLibrary"
        >创建</Btn
      >
      <Btn
        v-if="modal === 'batch'"
        class="primary"
        :why="busy || (conflict ? '请检查文档名称' : !pending.length ? '请重新选择文档' : '')"
        @click="saveBatch"
        >导入 {{ pending.length }} 份</Btn
      >
      <Btn
        v-if="modal === 'doc' && admin"
        class="primary"
        :why="busy || (!name.trim() || !body.trim() ? '请填写文档名与正文' : '')"
        @click="save"
        >{{ view ? '保存新版本' : '保存并建立索引' }}</Btn
      >
      <Btn v-if="modal === 'remove'" class="primary" :why="busy" @click="remove">确认删除</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.drop-note {
  display: flex;
  gap: 8px;
  align-items: center;
  border: 1px dashed #d5d7ed;
  background: #fafaff;
}
.excerpt {
  white-space: pre-wrap;
}
.web-card .hint {
  margin-top: 5px;
}
</style>
