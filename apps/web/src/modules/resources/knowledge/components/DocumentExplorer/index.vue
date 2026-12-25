<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  FileText,
  Search,
  Filter,
  ArrowUpDown,
  FolderInput,
  Tags,
  Trash2,
  RotateCcw,
  RefreshCw,
  ChevronRight,
} from '@lucide/vue'
import { act } from '../../../../../composables/useWorkspace'
import { team, state } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { boundResources } from '@mira/domain/knowledge'
import type { Service } from '@mira/contracts/mcp'
import type { DocumentMeta } from '@mira/contracts/knowledge'
import { flattenFolders, withinFolder } from '../../folders'
import LibraryFolders from '../LibraryFolders/index.vue'
import Empty from '../../../../../components/Empty/index.vue'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ library: Service; manage: boolean; busy: string; controlled?: boolean }>()
const emit = defineEmits<{ read: [d: DocumentMeta]; drop: [files: File[]] }>()
const folder = defineModel<string>({ default: '' })
const nodes = computed(() => flattenFolders(props.library.folders || []))
const documents = computed(() => props.library.documents || [])
const key = ['mira.knowledge', state.value.me.id, team.value.id, props.library.id].join('.')
const term = ref(''),
  status = ref(''),
  format = ref(''),
  tag = ref(''),
  sort = ref('new'),
  filters = ref(false),
  selected = ref<string[]>([])
const trash = computed(() => folder.value === 'trash')
const location = computed(() => nodes.value.find((n) => n.id === folder.value))
const formats = computed(() => [...new Set(documents.value.map((d) => d.format || 'txt'))])
const tags = computed(() => [...new Set(documents.value.flatMap((d) => d.tags || []))])
const filtered = computed(() =>
  documents.value
    .filter(
      (d) =>
        !!d.archivedAt === trash.value &&
        (trash.value || withinFolder(nodes.value, folder.value, d.folder)) &&
        [d.name, d.by, ...(d.tags || [])].some((s) =>
          s.toLowerCase().includes(term.value.toLowerCase().trim()),
        ) &&
        (!status.value || (d.disabled ? 'off' : 'on') === status.value) &&
        (!format.value || (d.format || 'txt') === format.value) &&
        (!tag.value || d.tags?.includes(tag.value)),
    )
    .sort((a, b) => (sort.value === 'name' ? a.name.localeCompare(b.name, 'zh') : b.at - a.at)),
)
const everything = computed({
  get: () => !!filtered.value.length && selected.value.length === filtered.value.length,
  set: (checked: boolean) => (selected.value = checked ? filtered.value.map((d) => d.id) : []),
})
const activeFilters = computed(() => [status.value, format.value, tag.value].filter(Boolean).length)
function reset() {
  status.value = ''
  format.value = ''
  tag.value = ''
  term.value = ''
}
function choose(value: string) {
  folder.value = value
  reset()
}
try {
  const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
  if (saved) {
    if (nodes.value.some((n) => n.id === saved.folder)) folder.value = saved.folder
    if (['on', 'off'].includes(saved.status)) status.value = saved.status
    if (formats.value.includes(saved.format)) format.value = saved.format
    if (saved.sort === 'name') sort.value = saved.sort
    filters.value = !!activeFilters.value
  }
} catch {}
watch([folder, sort, status, format], () => {
  try {
    sessionStorage.setItem(
      key,
      JSON.stringify({ folder: folder.value, sort: sort.value, status: status.value, format: format.value }),
    )
  } catch {}
})
watch(filtered, () => {
  selected.value = []
})
watch(nodes, () => {
  if (!trash.value && !location.value) folder.value = ''
})
const labels = {
  move: '移动文档',
  tags: '设置标签',
  enable: '启用检索',
  disable: '停用检索',
  archive: '移入回收站',
  restore: '恢复文档',
  rebuild: '重建索引',
}
const action = ref<keyof typeof labels>(),
  target = ref(''),
  tagInput = ref('')
const snapshot = ref(0),
  pending = ref<DocumentMeta[]>([])
const references = computed(() =>
  team.value.agents
    .filter((a) =>
      [a.draft, ...a.releases.filter((r) => r.v === a.live || r.v === a.pilot?.v).map((r) => r.config)].some(
        (c) => boundResources(c).some((b) => b.id === props.library.id),
      ),
    )
    .map((a) => a.draft.name),
)
function begin(
  kind: keyof typeof labels,
  docs = filtered.value.filter((d) => selected.value.includes(d.id)),
) {
  if (!docs.length) return
  pending.value = docs
  snapshot.value = props.library.at
  target.value = location.value?.id || ''
  tagInput.value = docs.length === 1 ? (docs[0].tags || []).join('，') : ''
  action.value = kind
}
async function apply() {
  const kind = action.value
  if (!kind) return
  const data = {
    op: 'kb.documents',
    id: props.library.id,
    at: snapshot.value,
    action: kind,
    docs: pending.value.map(({ id, v }) => ({ id, v })),
    folder: target.value,
    tags: [
      ...new Set(
        tagInput.value
          .split(/[,，、]/)
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    ],
    confirmed: true,
  }
  if (await act(data, labels[kind] + '已完成')) {
    action.value = undefined
    selected.value = []
  }
}
function filterTag(t: string) {
  tag.value = t
  filters.value = true
}
</script>
<template>
  <div class="workspace">
    <LibraryFolders
      :library="library"
      :nodes="nodes"
      :selected="folder"
      :manage="manage"
      :busy="busy"
      @pick="choose"
    />
    <section
      class="files"
      @dragover.prevent
      @drop.prevent="manage && !trash && emit('drop', Array.from($event.dataTransfer?.files || []))"
    >
      <div class="row wrap">
        <div class="crumbs grow row wrap">
          <button class="text-btn" @click="choose('')">{{ library.name }}</button><ChevronRight :size="14" />
          <strong>{{ trash ? '回收站' : location?.path || '全部文档' }}</strong>
          <small>{{ filtered.length }} 份</small>
        </div>
        <slot v-if="manage && !trash" name="actions" />
      </div>
      <div class="row wrap filters">
        <label class="search grow"
          ><Search /><input
            v-model="term"
            type="search"
            placeholder="搜索名称、标签或更新人"
            aria-label="搜索文档"
        /></label>
        <button class="secondary sm" :aria-expanded="filters" @click="filters = !filters">
          <Filter />筛选{{ activeFilters ? ' · ' + activeFilters : '' }}
        </button>
        <button class="text-btn" @click="sort = sort === 'new' ? 'name' : 'new'">
          <ArrowUpDown />{{ sort === 'new' ? '最近更新' : '名称排序' }}
        </button>
      </div>
      <div v-if="filters" class="row wrap controls">
        <select v-model="status" aria-label="检索状态">
          <option value="">全部状态</option>
          <option value="on">已启用</option>
          <option value="off">已停用</option>
        </select>
        <select v-model="format" aria-label="文件类型">
          <option value="">全部类型</option>
          <option v-for="f of formats" :value="f" :key="f">{{ f.toUpperCase() }}</option>
        </select>
        <select v-model="tag" aria-label="标签">
          <option value="">全部标签</option>
          <option v-for="t of tags" :key="t">{{ t }}</option>
        </select>
        <button class="text-btn" @click="reset">清空筛选</button>
      </div>
      <p v-if="trash" class="info">回收站中的资料不再参与检索。恢复后需手动启用，原有授权不会扩大。</p>
      <div class="row wrap bulk" v-if="manage && selected.length">
        <strong>已选 {{ selected.length }} 份</strong>
        <template v-if="!trash">
          <button class="text-btn" @click="begin('move')"><FolderInput />移动</button>
          <button class="text-btn" @click="begin('tags')"><Tags />标签</button>
          <button class="text-btn" @click="begin('enable')">启用</button>
          <button class="text-btn" @click="begin('disable')">停用</button>
          <button v-if="!library.index?.active" class="text-btn" @click="begin('rebuild')">
            <RefreshCw />重建索引
          </button>
          <button class="text-btn danger-text" @click="begin('archive')"><Trash2 />移入回收站</button>
        </template>
        <button v-else class="text-btn" @click="begin('restore')"><RotateCcw />恢复</button>
        <button class="text-btn push" @click="selected = []">取消</button>
      </div>
      <div v-if="filtered.length" class="table-scroll">
        <table>
          <thead>
            <tr>
              <th v-if="manage" class="tick">
                <input
                  type="checkbox"
                  aria-label="选择全部可见文件"
                  v-model="everything"
                  :indeterminate="!!selected.length && !everything"
                />
              </th>
              <th>文档名称</th>
              <th>检索状态</th>
              <th>更新人</th>
              <th>更新时间</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="d of filtered" :key="d.id" :class="{ selected: selected.includes(d.id) }">
              <td v-if="manage" class="tick">
                <input type="checkbox" :value="d.id" v-model="selected" :aria-label="'选择 ' + d.name" />
              </td>
              <td class="main-file">
                <button class="file" @click="emit('read', d)">
                  <FileText /><span
                    ><strong>{{ d.name }}</strong
                    ><small
                      >{{ (d.format || 'txt').toUpperCase() }} · v{{ d.v }} · {{ d.chunks }} 段</small
                    ></span
                  >
                </button>
                <div class="tags" v-if="d.tags?.length">
                  <button v-for="t of d.tags" :key="t" @click="filterTag(t)">
                    {{ t }}
                  </button>
                </div>
              </td>
              <td>
                <button
                  v-if="manage && !trash"
                  class="state"
                  :class="{ green: !d.disabled }"
                  :title="d.disabled ? '启用检索' : '停用检索'"
                  @click="begin(d.disabled ? 'enable' : 'disable', [d])"
                >
                  {{ d.disabled ? '已停用' : controlled ? '按生效版本' : '已启用' }}
                </button>
                <span v-else>{{
                  trash ? '已归档' : d.disabled ? '已停用' : controlled ? '按生效版本' : '已启用'
                }}</span>
              </td>
              <td>{{ d.by }}</td>
              <td>{{ dateTime(d.at) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <Empty
        v-else
        :title="trash ? '回收站为空' : term || activeFilters ? '没有匹配的文档' : '目录中还没有文档'"
        :detail="
          term || activeFilters
            ? '试试其他关键词或清空筛选。'
            : manage && !trash
              ? '可以在线新建，或拖入 TXT、Markdown、PDF、Word 和 Excel 文档。'
              : '当前没有可查看的文件。'
        "
      >
        <button v-if="term || activeFilters" class="secondary sm" @click="reset">清空筛选</button>
      </Empty>
      <p v-if="manage && !trash" class="hint">
        可以将文件拖到这里。{{
          state.originals ? '原件加密保存，仅索引提取文字。' : '此部署未配置原件存储，导入仅保存提取的文字。'
        }}
      </p>
    </section>
  </div>
  <Modal v-if="action" :title="labels[action]" :exit="() => (action = undefined)">
    <div class="stack">
      <p>
        {{
          pending
            .slice(0, 4)
            .map((d) => d.name)
            .join('、')
        }}{{ pending.length > 4 ? ' 等' : '' }} · 共 {{ pending.length }} 份
      </p>
      <label v-if="action === 'move'" class="field"
        ><span>目标目录</span
        ><select v-model="target">
          <option value="">根目录</option>
          <option v-for="node in nodes" :value="node.id" :key="node.id">{{ node.path }}</option>
        </select></label
      >
      <label v-else-if="action === 'tags'" class="field"
        ><span>覆盖所选文档的标签，逗号分隔，留空清除</span
        ><input v-model="tagInput" placeholder="采购，库存"
      /></label>
      <p v-else-if="action === 'rebuild'" class="hint">
        用当前版本文字重建本地索引。不会修改原件、正文或授权。
      </p>
      <p v-else-if="action === 'restore'" class="info">
        恢复到原目录，默认停用检索。请核对权限和版本后重新启用。
      </p>
      <template v-else>
        <p class="info">
          {{
            action === 'enable'
              ? '已获授权的人员和岗位将能检索生效的内容。'
              : '所选文档会立即退出检索，正在办理的关联任务需要重新核对。'
          }}
        </p>
        <p>本团队关联的 Agent · {{ references.join('、') || '无' }}</p>
        <p class="hint">此变更也影响获准使用这些资料的其他团队和数字员工。可在「权限与设置」核对范围。</p>
      </template>
    </div>
    <template #footer
      ><button class="secondary" @click="action = undefined">取消</button
      ><Btn class="primary" :why="busy" @click="apply">确认{{ labels[action] }}</Btn></template
    >
  </Modal>
</template>
<style scoped>
.workspace {
  display: grid;
  grid-template-columns: clamp(175px, 19%, 260px) minmax(0, 1fr);
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
  min-height: 380px;
}
.files {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.crumbs {
  min-width: 0;
  overflow-wrap: anywhere;
  gap: 5px;
}
.filters .search {
  min-width: 165px;
  max-width: 510px;
}
.controls select {
  width: auto;
  max-width: 180px;
  height: 34px;
  padding-block: 4px;
  font-size: 13px;
}
.bulk {
  font-size: 13px;
  background: var(--lav);
  padding: 10px 12px;
  border-radius: 9px;
}
.bulk .text-btn {
  font-size: 12px;
}
.table-scroll {
  overflow: auto;
}
table {
  border-collapse: collapse;
  width: 100%;
  text-align: left;
  font-size: 13px;
  white-space: nowrap;
  color: var(--text);
}
th,
td {
  padding: 13px 11px;
  border-bottom: 1px solid var(--line);
}
th {
  font-weight: 500;
  color: var(--soft);
  background: #f8f8fb;
  font-size: 12px;
  padding-block: 10px;
}
tr.selected,
tr:hover {
  background: #f9f8ff;
}
.tick {
  width: 36px;
  padding-right: 3px;
}
.tick input {
  accent-color: var(--purple);
  cursor: pointer;
  display: block;
  width: 15px;
  height: 15px;
}
.main-file {
  width: 52%;
  white-space: normal;
  min-width: 185px;
}
.file {
  display: flex;
  gap: 10px;
  align-items: center;
  text-align: left;
  color: var(--ink);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.file:hover strong {
  color: var(--purple);
}
.file small {
  display: block;
  margin-top: 2px;
}
.file svg {
  color: #6857c6;
  flex: none;
  width: 21px;
  height: 23px;
}
.tags {
  padding-left: 31px;
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.tags button {
  color: var(--soft);
  font-size: 11px;
  background: var(--muted);
  padding: 1px 5px;
  border-radius: 4px;
  margin-top: 4px;
}
.state {
  font-size: 12px;
  color: var(--soft);
  padding: 3px 7px;
  border-radius: 6px;
  background: #f4f5f7;
}
.state.green {
  background: #edf9f3;
  color: #087b56;
}
.state:hover {
  box-shadow: inset 0 0 0 1px currentColor;
}
@media (max-width: 850px) {
  .workspace {
    grid-template-columns: minmax(0, 1fr);
  }
  .files {
    padding: 14px;
  }
}
</style>
