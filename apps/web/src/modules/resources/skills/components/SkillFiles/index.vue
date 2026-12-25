<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, FileText, Plus, Trash2, Upload, FileBox, PencilLine, FileUp, Info } from '@lucide/vue'
import type { SkillDocument } from '@mira/contracts/skills'
import { documentBytes, isReference, maxSkillFiles } from '@mira/domain/skill-files'
import { ui } from '../../../../../composables/useUi'
import { download } from '../../../../../utils/files/download'
import Modal from '../../../../../components/Modal/index.vue'
import { fileIssue } from '../../skillDocuments'
import { asBytes, fileSize, previewImage } from '../../documentBytes'
import { formatName } from '../../skillTree'
import SkillPreview from '../SkillPreview/index.vue'
import SkillFileTree from '../SkillFileTree/index.vue'
import SkillFileAdd from '../SkillFileAdd/index.vue'

const props = defineProps<{
  files: SkillDocument[]
  edit: boolean
  downloadAllowed: boolean
  checkDownload: () => Promise<boolean>
  manifest: string
  slug: string
  writing?: boolean
  rawIssue?: string
}>()
const emit = defineEmits<{ change: [files: SkillDocument[]]; source: [value: string] }>()
const selection = ref('SKILL.md')
const view = ref<'preview' | 'edit' | 'raw'>(props.rawIssue ? 'raw' : props.writing ? 'edit' : 'preview')
const moving = ref(false),
  to = ref('')
const renamed = computed(() =>
  props.files.map((file) => (file.name === path.value ? { ...file, name: to.value.trim() } : file)),
)
const renameIssue = computed(() =>
  to.value.trim() === path.value ? '请填写新的路径或文件名' : fileIssue(renamed.value),
)
const script = computed(() =>
  /^(scripts\/)|\.(py|m?js|ts|sh|sql|rs|ps1|cjs|rb|java|go|lua|cmd|bat)$/i.test(path.value),
)
function beginMove() {
  to.value = path.value
  moving.value = true
}
function rename() {
  if (!active.value || !props.edit || renameIssue.value) return
  emit('change', renamed.value)
  selection.value = to.value.trim()
  moving.value = false
}
const adding = ref<'new' | 'upload' | 'replace'>()
const confirming = ref(false)
const active = computed(() => props.files.find((file) => file.name === selection.value))
const path = computed(() => active.value?.name || 'SKILL.md')
const text = computed(() => (active.value ? (active.value.text ?? '') : props.manifest))
const binary = computed(() => active.value?.encoding === 'base64')
const image = computed(() => (active.value ? previewImage(active.value) : ''))
const size = computed(() => props.files.reduce((n, f) => n + documentBytes(f), 0))
const hex = computed(() => {
  if (!binary.value || !active.value) return ''
  const bytes = asBytes(active.value).subarray(0, 96)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ')
})
const issue = computed(() => fileIssue(props.files))
const limit = computed(() =>
  ui.pending
    ? '请等待当前操作完成'
    : props.files.length >= maxSkillFiles
      ? '已达 64 份上限，移除文件后可继续添加'
      : '',
)
watch(path, () => {
  view.value = !active.value && props.rawIssue ? 'raw' : 'preview'
})
watch(
  () => props.files,
  () => {
    if (!active.value) selection.value = 'SKILL.md'
  },
)
function add(next: SkillDocument[], name: string) {
  if (!props.edit) return
  emit('change', next)
  selection.value = name
  adding.value = undefined
}
const verifying = ref(false)
async function saveFile() {
  if (verifying.value || !props.downloadAllowed) return
  const file = active.value
  const snapshot = text.value
  verifying.value = true
  try {
    if (!(await props.checkDownload()) || active.value !== file || text.value !== snapshot) return
  } finally {
    verifying.value = false
  }
  download(
    path.value.split('/').at(-1)!,
    file ? new Blob([asBytes(file)], { type: 'application/octet-stream' }) : text.value,
  )
}
function update(name: string, event: Event) {
  if (!props.edit) return
  const text = (event.target as HTMLTextAreaElement).value
  emit(
    'change',
    props.files.map((file) => (file.name === name && !file.encoding ? { ...file, text } : file)),
  )
}
function remove(name: string) {
  if (!props.edit) return
  emit(
    'change',
    props.files.filter((file) => file.name !== name),
  )
  if (selection.value === name) selection.value = 'SKILL.md'
  confirming.value = false
}
</script>
<template>
  <section class="explorer" aria-label="技能文件">
    <aside class="file-sidebar">
      <div class="tree-head row">
        <strong class="grow">文件</strong><small>{{ files.length + 1 }} 个</small>
        <template v-if="edit"
          ><Btn class="ico" tip="新建文件" :why="limit" @click="adding = 'new'"><Plus :size="16" /></Btn
          ><Btn class="ico" tip="上传文件" :why="limit" @click="adding = 'upload'"><Upload :size="16" /></Btn
        ></template>
      </div>
      <SkillFileTree
        :label="(slug || '新技能') + ' 文件树'"
        :files="files"
        :current="path"
        @select="selection = $event"
      />
      <div class="quota">
        <small>配套文件 {{ files.length }} / {{ maxSkillFiles }} · {{ fileSize(size) }} / 384 KB</small>
      </div>
    </aside>
    <section class="viewer" :aria-label="path + ' 文件内容'">
      <div class="file-head row wrap">
        <span class="row grow filepath"
          ><FileText :size="16" /><strong>{{ path }}</strong></span
        >
        <div class="row modes" v-if="!binary" role="group" aria-label="查看模式">
          <button :aria-pressed="view === 'preview'" @click="view = 'preview'">预览</button>
          <Btn
            v-if="edit"
            :aria-pressed="view === 'edit'"
            :why="!active && rawIssue ? '请先在源码中修正 SKILL.md，修正后可切换表单编辑' : ''"
            @click="view = 'edit'"
            >编辑</Btn
          >
          <button
            v-if="!active || /\.(md|[ct]sv)$/i.test(path)"
            :aria-pressed="view === 'raw'"
            @click="view = 'raw'"
          >
            源码
          </button>
        </div>
        <div class="row file-actions">
          <template v-if="edit && active">
            <Btn class="ico" tip="重命名或移动" @click="beginMove"><PencilLine :size="16" /></Btn>
            <Btn class="ico" tip="替换文件" @click="adding = 'replace'"><FileUp :size="16" /></Btn>
          </template>
          <Btn
            v-if="downloadAllowed"
            class="ico"
            :aria-label="'下载 ' + path"
            tip="下载文件"
            :why="verifying ? '正在核实导出权限，通过后将自动下载' : ''"
            @click="saveFile"
            ><Download :size="16"
          /></Btn>
          <Btn
            v-if="edit && active"
            class="ico"
            :aria-label="'移除 ' + path"
            tip="从草稿移除"
            @click="confirming = true"
            ><Trash2 :size="16"
          /></Btn>
        </div>
      </div>
      <p v-if="script" class="script row">
        <Info :size="16" />仅保存源码。Agent 不会执行脚本，源码也不会发给模型。
      </p>
      <div :key="path + view" class="file-body" :class="{ editing: view === 'edit' || view === 'raw' }">
        <div v-if="!active && edit && view === 'edit'" class="main-edit stack"><slot /></div>
        <div v-else-if="binary" class="binary">
          <img v-if="image" :src="image" :alt="path" />
          <template v-else
            ><FileBox :size="28" /><strong
              >{{ formatName(path) }} · {{ fileSize(documentBytes(active!)) }}</strong
            >
            <p class="hint">二进制文件 · 显示前 {{ Math.min(documentBytes(active!), 96) }} 字节</p>
            <pre>{{ hex }}</pre>
          </template>
        </div>
        <SkillPreview
          v-else-if="view === 'preview'"
          :path="path"
          :text="text"
          :files="files"
          @pick="selection = $event"
        />
        <textarea
          v-else-if="edit && view === 'edit' && active"
          spellcheck="false"
          :aria-label="'编辑 ' + path"
          :value="active.text"
          :maxlength="isReference(active) ? 12000 : undefined"
          @input="update(path, $event)"
        />
        <textarea
          v-else-if="edit && !active && view === 'raw'"
          spellcheck="false"
          aria-label="编辑 SKILL.md 源码"
          :value="manifest"
          @input="emit('source', ($event.target as HTMLTextAreaElement).value)"
        />
        <pre v-else tabindex="0">{{ text }}</pre>
      </div>
      <div class="file-foot row wrap">
        <small class="grow">{{ formatName(path) }}</small>
        <small v-if="active"
          >{{ isReference(active) ? '模型参考资料' : '仅保存在技能包' }} ·
          {{ fileSize(documentBytes(active)) }}</small
        >
        <small v-else>主说明 · {{ text.length }} 字</small>
      </div>
      <p v-if="edit && (issue || rawIssue)" class="info warn" role="status">{{ issue || rawIssue }}</p>
    </section>
  </section>
  <template v-if="edit">
    <SkillFileAdd
      v-if="adding"
      :files="files"
      :kind="adding"
      :replace="adding === 'replace' ? path : undefined"
      :folder="path.split('/').slice(0, -1).join('/')"
      @add="add"
      @close="adding = undefined"
    />
    <Modal title="重命名或移动文件" v-if="active && moving" :exit="() => (moving = false)">
      <div class="stack">
        <label class="field"><span>文件路径</span><input v-model="to" maxlength="200" /></label>
        <p class="hint">
          可输入多层目录。请同时更新 SKILL.md 中的链接。移到 references 或 assets 根目录的 Markdown、TXT、CSV
          文字会作为模型参考资料。
        </p>
        <p v-if="renameIssue" class="hint">{{ renameIssue }}</p>
      </div>
      <template #footer
        ><button class="secondary" @click="moving = false">取消</button
        ><Btn class="primary" :why="renameIssue" @click="rename">更新路径</Btn></template
      >
    </Modal>
    <Modal v-if="confirming && active" title="从草稿移除文件" :exit="() => (confirming = false)"
      ><p>移除「{{ path }}」后，已发布的历史版本仍保留原文件。</p>
      <template #footer
        ><button class="secondary" @click="confirming = false">取消</button
        ><button class="primary" @click="remove(path)">确认移除</button></template
      >
    </Modal>
  </template>
</template>
<style scoped>
.explorer {
  display: grid;
  grid-template-columns: clamp(222px, 23%, 336px) minmax(0, 1fr);
  background: white;
  flex: 1;
  min-height: 380px;
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
}
.file-sidebar,
.viewer {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.file-sidebar {
  background: #fbfbfd;
  border-right: 1px solid var(--line);
}
.file-sidebar :deep(.skill-tree) {
  max-height: none;
  min-height: 0;
  flex: auto;
  padding: 12px;
  overflow: auto;
}
.tree-head,
.file-head {
  padding: 11px 17px;
  min-height: 60px;
  border-bottom: 1px solid var(--line);
}
.tree-head {
  gap: 6px;
}
.filepath {
  font-size: 14px;
  overflow-wrap: anywhere;
  min-width: 85px;
}
.file-head svg {
  flex: none;
}
.file-actions,
.modes {
  gap: 2px;
}
.modes {
  padding: 3px;
  border-radius: 9px;
  background: #f1f2f6;
}
.modes :deep(button) {
  font-size: 13px;
  height: 27px;
  padding: 0 12px;
  color: var(--sub);
  border-radius: 6px;
}
.modes :deep(button[aria-pressed='true']) {
  background: white;
  color: var(--dark);
  box-shadow: 0 1px 3px #25236b1f;
  font-weight: 600;
}
.script {
  padding: 10px 19px;
  font-size: 13px;
  line-height: 1.65;
  background: #fff8e9;
  color: #7e5014;
}
.file-body {
  overflow: auto;
  padding: clamp(18px, 2.3vw, 36px);
  min-height: 0;
  flex: auto;
}
.editing {
  display: flex;
  flex-direction: column;
}
.main-edit {
  flex: 1;
  max-width: 940px;
  width: 100%;
  margin: 0 auto;
}
.file-body > textarea,
pre {
  flex: auto;
  min-height: 190px;
  resize: none;
  tab-size: 4;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font:
    13px/1.85 ui-monospace,
    Menlo,
    monospace;
}
.file-body > textarea {
  padding: 10px 14px;
}
.binary {
  display: grid;
  justify-items: center;
  text-align: center;
  gap: 14px;
  padding: 24px 0;
}
.binary img {
  max-width: 100%;
  max-height: 55vh;
  object-fit: contain;
}
.binary pre {
  max-width: 460px;
  width: 100%;
  min-height: auto;
  padding: 16px;
  border-radius: 10px;
  background: var(--muted);
}
.quota,
.file-foot {
  padding: 10px 17px;
  border-top: 1px solid var(--line);
  min-height: 42px;
}
.quota small,
.file-foot small {
  font-size: 12px;
}
@media (max-width: 850px) {
  .explorer {
    grid-template-columns: 198px minmax(0, 1fr);
  }
  .file-head,
  .tree-head {
    padding: 9px 12px;
  }
  .modes :deep(button) {
    padding: 0 8px;
  }
}
@media (max-width: 630px) {
  .explorer {
    display: flex;
    flex-direction: column;
    min-height: 580px;
  }
  .file-sidebar {
    max-height: 202px;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }
  .viewer {
    flex: 1;
  }
  .quota {
    display: none;
  }
  .tree-head {
    min-height: 44px;
    padding: 5px 12px;
  }
  .filepath {
    flex-basis: 100%;
  }
}
</style>
