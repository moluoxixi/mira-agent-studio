<script setup lang="ts">
import {
  isLibrary,
  searchable,
  libraryLevels,
  libraryEpoch,
  type PolicyLibrary,
} from '../../shared/knowledge'
import PolicyDocPanel from '../components/PolicyDocPanel.vue'
import PolicyDocGrants from '../components/PolicyDocGrants.vue'
import Btn from '../components/PolicyDocButton.vue'
import LibrarySettings from '../components/LibrarySettings.vue'
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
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
import {
  team,
  admin,
  edit,
  show,
  go,
  ui,
  act,
  api,
  attempt,
  dateTime,
  toast,
  state,
  current,
  refresh,
} from '../studio'
import { acceptFiles, extractFile, download, downloadFile } from '../web'
import type { DocumentMeta, Excerpt, ResourceFile } from '../../shared/web'
import Modal from '../components/Modal.vue'
import Empty from '../components/Empty.vue'
const libraries = computed<PolicyLibrary[]>(() =>
  team.value.services.filter((s) => isLibrary(s) && (admin.value || s.knowledgeAccess !== 'none')),
)
const selected = ref(libraries.value[0]?.id || '')
const library = computed(() => libraries.value.find((s) => s.id === selected.value))
const controlled = computed(() => !!(library.value?.sourceState || library.value?.policy?.custody))
const formal = ref(false),
  custodyReason = ref('missing'),
  custodyRecord = ref('')
const sourceLabels = { active: '已联验 · 只读', pending: '待接入', paused: '已暂停', revoked: '已停止' }
const status = (s: PolicyLibrary) =>
  s.sourceState && s.sourceState !== 'active'
    ? sourceLabels[s.sourceState]
    : !s.enabled || !s.allowed.length
      ? '未授权'
      : s.sourceState
        ? sourceLabels[s.sourceState]
        : s.type === 'ragflow'
          ? '普通检索 · 未联验'
          : '已启用'
const canRead = computed(() => library.value?.knowledgeAccess === 'read' && !!library.value.documents)
const maintain = computed(
  () =>
    admin.value &&
    canRead.value &&
    library.value?.type === 'knowledge' &&
    !library.value.sourceState &&
    library.value.enabled &&
    !!library.value.allowed.length &&
    !library.value?.index?.active &&
    !library.value?.policy?.grants.find((g) => g.id === state.value.me.id)?.docs,
)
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
  versions = ref<(DocumentMeta & { status?: string })[]>([]),
  snapshot = ref(0)
const query = ref(''),
  hits = ref<Excerpt[]>(),
  tab = ref(!canRead.value ? '检索测试' : '文档')
const busy = computed(() => (ui.pending || uploading.value ? '正在处理，请稍候' : ''))
const tabs = computed(() => [
  ...(canRead.value ? ['文档'] : []),
  '检索测试',
  ...(library.value?.type === 'knowledge' && !library.value.index?.active ? ['制度与核验'] : []),
  '复核待办',
  '原库接入',
])
const searchWhy = computed(
  () =>
    busy.value ||
    (library.value?.sourceState && library.value.sourceState !== 'active'
      ? '原库未联验或已暂停，请到原库接入完成双方核对'
      : !searchable(library.value?.knowledgeAccess)
        ? '当前没有检索权限，请管理员授权检索'
        : !query.value.trim()
          ? '请先输入问题'
          : !library.value?.enabled || !library.value.allowed.length
            ? '请管理员先授权检索'
            : ''),
)
const bound = computed(
  () => team.value.agents.filter((a) => a.draft.services.some((s) => s.id === selected.value)).length,
)
function pick(id: string) {
  selected.value = id
  hits.value = undefined
  query.value = ''
  keyword.value = ''
  tab.value = library.value?.sourceState === 'pending' ? '原库接入' : !canRead.value ? '检索测试' : '文档'
}
watch(
  () => libraries.value.map((s) => s.id).join('/'),
  () => {
    if (!library.value && libraries.value[0]) pick(libraries.value[0].id)
  },
)
watch(
  current,
  () => {
    const [, id, section] = current.value.split('/')
    if (id && libraries.value.some((s) => s.id === id)) {
      pick(id)
      tab.value = section === 'issues' ? '复核待办' : '制度与核验'
    } else if (section === 'issues') tab.value = '复核待办'
  },
  { immediate: true },
)
const accessStamp = computed(() => [state.value.me.id, team.value.id, libraryEpoch(library.value)].join('/'))
const panelVersion = ref(0)
let checking = false,
  disposed = false,
  timer = 0
// Workspace polling deliberately pauses while a dialog is open. Recheck the
// displayed grant separately, including upstream revocations in another team.
async function checkPreview() {
  if (checking || disposed || document.hidden || uploading.value) return
  if (!library.value && !['复核待办', '原库接入'].includes(tab.value)) return
  if (
    !library.value?.sourceState &&
    !view.value &&
    !hits.value &&
    !ui.modalCount &&
    ['文档', '检索测试'].includes(tab.value) &&
    !library.value?.nextPolicyChange
  )
    return
  checking = true
  const stamp = accessStamp.value,
    space = team.value.id
  try {
    const result = await api<{ epoch: string; changed: boolean }>('policyDoc', {
      op: 'access',
      team: space,
      id: selected.value,
      stamp: state.value.stamp,
    })
    if (disposed || stamp !== accessStamp.value) return
    const revoked = result.epoch !== libraryEpoch(library.value)
    if (revoked || result.changed) {
      if (revoked) {
        modal.value = ''
        view.value = undefined
        hits.value = undefined
        body.value = ''
        versions.value = []
      }
      if (revoked || tab.value === '复核待办' || tab.value === '原库接入') panelVersion.value++
      await refresh(space)
    }
  } catch {
    if (!disposed && stamp === accessStamp.value) {
      if (view.value) {
        view.value = undefined
        modal.value = ''
        body.value = ''
        versions.value = []
      }
      hits.value = undefined
      panelVersion.value++
    }
  } finally {
    checking = false
  }
}
onMounted(() => {
  timer = window.setInterval(checkPreview, 5000)
  document.addEventListener('visibilitychange', checkPreview)
})
onBeforeUnmount(() => {
  disposed = true
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', checkPreview)
})
watch(accessStamp, () => {
  hits.value = undefined
  view.value = undefined
  versions.value = []
  body.value = ''
  modal.value = ''
  if (!library.value && libraries.value[0]) pick(libraries.value[0].id)
  if (!tabs.value.includes(tab.value)) tab.value = '检索测试'
})
const initialScope = ref<'selected' | 'team'>('selected')
function create() {
  initialScope.value = 'selected'
  formal.value = false
  custodyRecord.value = ''
  custodyReason.value = 'missing'
  name.value = ''
  description.value = ''
  modal.value = 'create'
}
async function createLibrary() {
  const id = await act(
    {
      op: 'kb.create',
      name: name.value,
      description: description.value,
      scope: initialScope.value,
      formal: formal.value,
      reason: custodyReason.value,
      record: custodyRecord.value,
    },
    '已创建知识库，可在 Agent 的 MCP 服务中选择',
  )
  if (id) {
    modal.value = ''
    pick(id)
  }
}
const original = ref(false),
  originalDenied = ref<string>()
async function downloadOriginal() {
  const doc = view.value?.id,
    id = selected.value,
    v = snapshot.value
  if (doc)
    await downloadFile(
      'original',
      { kind: 'document', doc, id, v },
      () => modal.value === 'doc' && doc === view.value?.id && id === selected.value && v === snapshot.value,
    )
}
function write() {
  original.value = false
  view.value = undefined
  snapshot.value = 0
  versions.value = []
  name.value = ''
  body.value = ''
  modal.value = 'doc'
}
async function read(doc: DocumentMeta, v = doc.v) {
  const stamp = accessStamp.value
  await attempt(async () => {
    const result = await api<{
      content: string
      versions: DocumentMeta[]
      original?: boolean
      originalDenied?: string
    }>('knowledge', {
      team: team.value.id,
      id: selected.value,
      doc: doc.id,
      v,
      op: 'read',
    })
    if (stamp !== accessStamp.value) return
    original.value = !!result.original
    originalDenied.value = result.originalDenied
    view.value = doc
    versions.value = result.versions
    snapshot.value = v
    body.value = result.content
    name.value = result.versions.find((t) => t.v === v)!.name
    modal.value = 'doc'
  })
}
async function downloadDocument() {
  if (!view.value) return
  const doc = view.value.id,
    id = selected.value,
    v = snapshot.value
  await attempt(async () => {
    const fresh = await api<{ content: string; versions: DocumentMeta[] }>('knowledge', {
      op: 'read',
      team: team.value.id,
      id,
      doc,
      v,
    })
    if (view.value?.id === doc && v === snapshot.value && id === selected.value)
      download((fresh.versions.find((d) => d.v === v)?.name || '文档') + '-v' + v + '.txt', fresh.content)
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
      controlled.value ? '已保存草稿，请到「制度与核验」提交审批' : '已保存并更新检索索引',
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
      if (
        !(await act({
          op: 'kb.save',
          id: target,
          name: current.name,
          content: current.text,
          ...(state.value.originals ? { sourceFile: current } : {}),
        }))
      )
        return
      pending.value.shift()
    }
    hits.value = undefined
    modal.value = ''
    toast(
      library.value?.policy?.formal
        ? '已导入制度草稿，请在「制度与核验」逐份送审'
        : '已导入文档并更新检索索引',
    )
  } finally {
    uploading.value = false
  }
}
async function search() {
  if (searchWhy.value) return
  const stamp = accessStamp.value,
    at = selected.value,
    q = query.value
  const result = await attempt(() =>
    api<Excerpt[]>('knowledge', { op: 'search', team: team.value.id, id: at, question: q }),
  )
  if (result && stamp === accessStamp.value && at === selected.value && q === query.value) hits.value = result
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>知识库</h1>
      <p>查看获准使用的资料，按问题查找对应原文片段。</p>
    </div>
    <div class="row wrap" v-if="admin || !library">
      <button class="secondary" v-if="!library" @click="tab = '复核待办'">复核待办</button>
      <template v-if="admin">
        <button class="secondary" @click="tab = '原库接入'"><BookOpenText />原库接入</button>
        <button class="secondary" @click="go('mcp')"><Cable />接入 RAGFlow</button
        ><button class="primary" @click="create"><Plus />新建知识库</button>
      </template>
    </div>
  </header>
  <PolicyDocPanel
    v-if="!library && (tab === '原库接入' || tab === '复核待办')"
    :area="tab"
    :key="accessStamp + panelVersion"
  />
  <Empty
    v-else-if="!libraries.length"
    title="还没有团队知识库"
    :detail="
      admin
        ? '优先从「原库接入」接收权威资料。缺少资料或原库长期无法满足时，可登记独立保管授权后自建制度库。'
        : '请联系管理员创建或接入知识库。'
    "
  >
    <button class="primary" v-if="admin" @click="create"><BookOpenText />创建第一个知识库</button>
  </Empty>
  <div class="web-split" v-else-if="library">
    <div class="web-options">
      <button v-for="s in libraries" :key="s.id" :class="{ selected: s.id === selected }" @click="pick(s.id)">
        <span class="row"
          ><component :is="s.remoteIndex ? Cloud : FolderOpen" :size="17" /><strong class="ellipsis grow">{{
            s.name
          }}</strong></span
        >
        <span class="hint"
          >{{
            s.sourceState
              ? '跨团队原库'
              : s.remoteIndex
                ? 'RAGFlow'
                : s.documents
                  ? s.documents.length + ' 份文档'
                  : '本地'
          }}
          · {{ status(s) }}</span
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
          <button v-if="edit" class="text-btn" @click="show('connect', { id: selected })">
            {{ admin ? '管理授权' : '查看授权' }}<ArrowRight />
          </button>
        </div>
        <PolicyDocGrants v-if="admin && controlled" :library="library" :key="accessStamp" />
        <LibrarySettings v-else-if="admin" :library="library" :key="library.id" @changed="pick(selected)" />
        <p v-if="!admin" class="hint">当前权限 · {{ libraryLevels[library.knowledgeAccess || 'none'] }}</p>
        <p class="role-note" v-if="library.sourceState">
          原库状态 · {{ status(library) }}。每次查阅同时核对原库与当前团队授权，不在本地保存原文副本。
        </p>
        <p class="role-note" v-else-if="library.type === 'ragflow'">
          该连接用于普通资料检索，尚未联验为正式制度来源。
        </p>
        <p class="role-note" v-else-if="library.policy?.formal">
          制度新稿须经指定审批人确认并到达生效时间后才可检索。旧版只供历史查阅。
        </p>
        <p class="role-note" v-else-if="edit">
          在编辑页的「MCP 服务」中选择「{{ library.name }} · 检索相关片段」。每次检索最多返回 4
          段。更新内容后要重新试跑，旧对话请从新会话继续。
        </p>
      </div>
      <div class="row wrap">
        <div class="tabs slim">
          <button v-for="t of tabs" :key="t" @click="tab = t" :class="{ active: tab === t }">
            {{ t }}
          </button>
        </div>
        <div class="push row wrap" v-if="maintain && tab === '文档'">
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
          v-if="maintain"
          @dragover.prevent
          @drop.prevent="upload(Array.from($event.dataTransfer?.files || []))"
          class="role-note drop-note"
        >
          <Upload :size="16" />可将 PDF、DOCX、XLSX、TXT、Markdown 或 CSV 文件拖到这里。{{
            state.originals
              ? '导入时加密保存原件，含隐藏内容。只索引提取文字，每份最多 10 万字。'
              : '只保存提取后的文字，每份最多 10 万字。'
          }}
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
              {{ maintain ? '查看与编辑' : '查看' }}<ArrowRight />
            </button>
          </div>
        </div>
        <Empty
          v-else
          title="这里还没有匹配的文档"
          :detail="keyword ? '试试其他文档名。' : '添加一份文档后，可以在检索测试中验证效果。'"
        />
      </template>
      <template v-else-if="tab === '检索测试'">
        <div class="row wrap">
          <input
            class="grow"
            v-model="query"
            maxlength="5000"
            @keydown.enter="search"
            placeholder="输入实际业务问题，如交接记录需要哪些信息？"
            aria-label="检索问题"
          />
          <Btn class="primary" @click="search" :why="searchWhy"><Search />检索</Btn>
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
      <PolicyDocPanel v-else :library="library" :area="tab" :key="accessStamp + panelVersion" />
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
        <p class="role-note">有权威原库时请优先选择只读接入。普通知识库用于一般参考，正式制度须经过审批。</p>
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
        <label class="field">
          <span>谁能使用这个库</span>
          <select v-model="initialScope">
            <option value="selected">先只给我，建好后再指定人员与岗位</option>
            <option value="team">全团队和数字员工都能检索</option>
          </select>
        </label>
        <label class="row"><input type="checkbox" v-model="formal" />自建正式制度库，所有新稿均需审批</label>
        <template v-if="formal">
          <label class="field"
            ><span>独立保管原因</span
            ><select v-model="custodyReason">
              <option value="missing">原库缺少资料</option>
              <option value="unavailable">原库长期无法满足</option>
            </select></label
          >
          <label class="field"
            ><span>独立保管批准编号</span
            ><input v-model="custodyRecord" maxlength="80" placeholder="仅填已获批准的记录编号"
          /></label>
        </template>
        <p class="hint">
          {{
            initialScope === 'selected'
              ? '可在「人员与岗位」按文档授权。发布 Agent 不会自动开放此库。'
              : '所有成员可检索片段，编辑者、发布人和管理员可查看原文。'
          }}
        </p>
      </template>
      <template v-if="modal === 'batch'">
        <p class="hint">
          <span v-if="state.originals">原件会加密保存，含隐藏内容。只有仍有权限的上传人可下载原件。</span>
          将向「{{ library?.name }}」添加
          {{ pending.length }} 份文档。只有在授权范围内的成员和数字员工能通过绑定的 Agent 检索。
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
        「{{ view?.name }}」的所有版本和检索索引都将被删除。含有相关引用的历史回答会隐藏。
      </p>
      <template v-if="modal === 'doc'">
        <div v-if="view" class="row wrap">
          <History :size="17" /><select
            class="auto"
            :value="snapshot"
            @change="changeVersion"
            aria-label="历史版本"
          >
            <option v-for="v of versions" :value="v.v">
              v{{ v.v }} · {{ v.status ? v.status + ' · ' : '' }}{{ dateTime(v.at) }} · {{ v.by }}
            </option>
          </select>
          <Btn v-if="original" class="secondary sm push" :why="originalDenied" @click="downloadOriginal"
            ><Download />下载原件</Btn
          >
          <Btn class="ico" :class="{ push: !original }" tip="下载文字" @click="downloadDocument"
            ><Download
          /></Btn>
          <Btn v-if="maintain" class="ico danger-text" tip="删除所有版本" @click="modal = 'remove'"
            ><Trash2
          /></Btn>
        </div>
        <label class="field"
          ><span>文档名</span><input v-model="name" maxlength="120" :readonly="!maintain"
        /></label>
        <label class="field"
          ><span
            >正文<b>{{ body.length }} / 100000</b></span
          ><textarea v-model="body" :readonly="!maintain" maxlength="100000" rows="14" />
        </label>
        <p class="hint">
          按段切分并索引，只将匹配的文字交给模型。{{
            view && maintain ? '保存后将生成 v' + (view.v + 1) + '，旧版本仍可查看。' : ''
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
        :why="
          busy ||
          (!name.trim()
            ? '请填写知识库名称'
            : formal && !custodyRecord.trim()
              ? '请先登记独立保管批准编号'
              : '')
        "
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
        v-if="modal === 'doc' && maintain"
        class="primary"
        :why="busy || (!name.trim() || !body.trim() ? '请填写文档名与正文' : '')"
        @click="save"
        >{{ library?.policy?.formal ? '保存制度草稿' : view ? '保存新版本' : '保存并建立索引' }}</Btn
      >
      <Btn v-if="modal === 'remove'" class="primary" :why="busy" @click="remove">确认删除</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.page-head.web-header {
  margin-bottom: 24px;
}
.web-split > .stack,
.web-split .grow {
  min-width: 0;
}
input[type='checkbox'] {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  accent-color: var(--purple);
}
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
