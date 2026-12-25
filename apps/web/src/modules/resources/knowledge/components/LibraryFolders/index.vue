<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Archive,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  Pencil,
  Search,
  Trash2,
} from '@lucide/vue'
import type { Service } from '@mira/contracts/mcp'
import type { Node } from '../../folders'
import { withinFolder } from '../../folders'
import { act } from '../../../../../composables/useWorkspace'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{
  library: Service
  nodes: Node[]
  selected: string
  manage: boolean
  busy: string
}>()
const emit = defineEmits<{ pick: [value: string] }>()
const search = ref('')
const closed = ref<string[]>([])
const active = computed(() => props.nodes.find((n) => n.id === props.selected))
const visible = computed(() =>
  props.nodes.filter((n) =>
    search.value
      ? n.name.toLowerCase().includes(search.value.trim().toLowerCase())
      : !n.parents.some((id) => closed.value.includes(id)),
  ),
)
function toggle(node: Node) {
  if (!closed.value.includes(node.id)) closed.value.push(node.id)
  else closed.value = closed.value.filter((id) => id !== node.id)
}
const docs = computed(() => props.library.documents || [])
const count = (id: string) =>
  docs.value.filter((d) => !d.archivedAt && withinFolder(props.nodes, id, d.folder)).length
const recycled = computed(() => docs.value.filter((d) => d.archivedAt).length)
const dialog = ref<'' | 'add' | 'edit' | 'remove'>('')
const name = ref(''),
  parent = ref(''),
  snapshot = ref(0),
  folder = ref('')
function open(action: 'add' | 'edit' | 'remove') {
  snapshot.value = props.library.at
  folder.value = action === 'add' ? '' : active.value?.id || ''
  name.value = folder.value ? active.value!.name : ''
  parent.value = (action === 'add' ? active.value?.id : active.value?.parent) || ''
  dialog.value = action
}
async function submit() {
  const removing = dialog.value === 'remove'
  const target = await act(
    {
      op: 'kb.folder',
      id: props.library.id,
      at: snapshot.value,
      folder: folder.value || undefined,
      name: name.value,
      parent: parent.value,
      remove: removing,
    },
    removing ? '已删除空目录' : '目录已保存',
  )
  if (target) {
    closed.value = []
    search.value = ''
    dialog.value = ''
    emit('pick', removing ? parent.value : String(target))
  }
}
const empty = computed(
  () => !active.value?.expandable && !docs.value.some((d) => d.folder === active.value?.id),
)
</script>
<template>
  <aside class="folders">
    <div class="row section-label">
      <strong class="grow">文档目录</strong>
      <Btn v-if="manage" class="ico" :why="busy" tip="新建目录" @click="open('add')"><FolderPlus /></Btn>
    </div>
    <label v-if="nodes.length > 5" class="search"
      ><Search /><input type="search" v-model="search" aria-label="搜索目录" placeholder="搜索目录"
    /></label>
    <nav aria-label="文档目录">
      <button :class="{ on: !selected }" @click="emit('pick', '')">
        <FolderTree /><span>全部文档</span><small>{{ count('') }}</small>
      </button>
      <div
        v-for="n in visible"
        :key="n.id"
        class="folder"
        :class="{ on: n.id === selected }"
        :style="{ paddingLeft: Math.min(n.depth, 7) * 12 + 'px' }"
      >
        <button
          v-if="n.expandable && !search"
          class="chevron"
          :aria-label="(closed.includes(n.id) ? '展开' : '折叠') + n.name"
          :aria-expanded="!closed.includes(n.id)"
          @click="toggle(n)"
        >
          <ChevronRight :class="{ open: !closed.includes(n.id) }" />
        </button>
        <button :title="n.path" class="item" @click="emit('pick', n.id)">
          <component :is="selected === n.id ? FolderOpen : Folder" />
          <span class="ellipsis">{{ n.name }}</span><small>{{ count(n.id) }}</small>
        </button>
      </div>
      <p v-if="search && !visible.length" class="hint">没有匹配的目录</p>
      <button
        v-if="manage"
        class="trash"
        :class="{ on: selected === 'trash' }"
        @click="emit('pick', 'trash')"
      >
        <Archive /><span>回收站</span><small>{{ recycled }}</small>
      </button>
    </nav>
    <div v-if="manage && active" class="actions row wrap">
      <Btn class="text-btn" :why="busy" @click="open('edit')"><Pencil />编辑目录</Btn>
      <Btn
        class="ico push"
        tip="删除空目录"
        :why="busy || (!empty ? '请先移走文档、回收站中的文件和子目录' : '')"
        @click="open('remove')"
        ><Trash2
      /></Btn>
    </div>
    <Modal
      v-if="dialog"
      :title="dialog === 'add' ? '新建目录' : dialog === 'remove' ? '删除空目录' : '编辑目录'"
      :exit="() => (dialog = '')"
    >
      <p v-if="dialog === 'remove'">确认删除空目录「{{ name }}」？</p>
      <div class="stack" v-else>
        <label class="field"
          ><span>目录名称</span
          ><input
            v-model="name"
            maxlength="60"
            placeholder="例如，采购与库存"
            @keydown.enter="name.trim() && submit()"
        /></label>
        <label class="field"
          ><span>所在位置</span
          ><select v-model="parent">
            <option value="">根目录</option>
            <option
              v-for="n of nodes.filter((n) => !folder || (n.id !== folder && !n.parents.includes(folder)))"
              :key="n.id"
              :value="n.id"
            >
              {{ n.path }}
            </option>
          </select></label
        >
        <p class="hint">目录用于整理资料。移动目录不会更改文档的访问权限。</p>
      </div>
      <template #footer
        ><button class="secondary" @click="dialog = ''">取消</button
        ><Btn class="primary" :why="busy || (!name.trim() ? '请填写目录名称' : '')" @click="submit">{{
          dialog === 'remove' ? '确认删除' : '保存'
        }}</Btn></template
      >
    </Modal>
  </aside>
</template>
<style scoped>
.folders {
  min-width: 0;
  padding: 16px 12px;
  background: #fafafd;
  border-right: 1px solid var(--line);
}
.section-label {
  height: 32px;
  padding-left: 10px;
  margin-bottom: 10px;
}
nav {
  display: grid;
  gap: 4px;
  overflow: auto;
  max-height: 62vh;
  padding-top: 5px;
}
nav button,
.folder {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
  min-width: 0;
  border-radius: 7px;
  text-align: left;
  font-size: 13px;
}
nav button {
  padding: 9px 10px;
}
nav button:hover,
.folder:hover {
  background: #f1f0f7;
}
nav .on,
nav .on button {
  background: var(--lav);
  color: var(--dark);
  font-weight: 600;
}
nav span,
.item {
  flex: 1;
}
nav span {
  min-width: 0;
}
nav svg {
  flex: none;
  width: 16px;
  height: 16px;
}
.folder {
  gap: 0;
}
.chevron {
  padding: 10px 0 10px 3px;
}
.chevron + .item {
  padding-left: 1px;
}
.chevron svg {
  width: 14px;
}
.open {
  transform: rotate(90deg);
}
nav small {
  font-size: 12px;
  font-weight: 400;
  color: inherit;
  margin-left: auto;
}
.actions,
.trash {
  margin-top: 12px;
  border-top: 1px solid var(--line);
}
.actions {
  padding: 8px 0 0 10px;
}
@media (max-width: 850px) {
  .folders {
    border-right: 0;
    border-bottom: 1px solid var(--line);
    padding: 12px;
  }
  nav {
    max-height: 170px;
  }
}
</style>
