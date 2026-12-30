<script setup lang="ts">
import { NInput } from 'naive-ui'
import FilePicker from '../../../../../components/FilePicker/index.vue'
import { computed, ref } from 'vue'
import { ChevronDown, ChevronRight, File, Folder, Plus, Save, Trash2 } from '@lucide/vue'
import { documentBytes, isReference, packagePath, skillFilesIssue } from '@mira/domain/skill-files'
import { isSkillRequirements } from '@mira/contracts/skills'
import type { CapabilityDescription } from '@mira/contracts/capabilities'
import type { SkillDraftPin } from '@mira/contracts/creation'
import { importSkill } from '@mira/domain/skill'
import { can, PlatformError, principal, requestId } from '../../../../../utils/request/platform'
import { go } from '../../../../../router/navigation'
import { useAssetDesk, download, resolveAsset } from '../../../catalog/public'
import { AssetShelf, CapabilitySearch } from '../../../catalog/ui'
import { CreationPanel, DependencyPanel } from '../../../../workbench/agent/ui'
import { fileTree, expandPath, formatName } from '../../skillTree'
import { fileIssue, fileSize } from '../../documentBytes'
import { addResources, importResources, openSkillFile, openSkillFolder } from '../../skillDocuments'
import RequirementEditor from '../../components/RequirementEditor/index.vue'
import SkillProposal from '../../components/SkillProposal/index.vue'
import { packSnapshot, pendingRequirements, publishIssue, type SkillSnapshot } from '../../platformFiles'
import { openPlatformSkill, savePlatformSkill } from '../../client'

const blank = (): SkillSnapshot => ({ manifest: '', requirements: pendingRequirements(), files: [] })
const snapshot = ref<SkillSnapshot>(blank())
const saved = ref<SkillSnapshot>(blank())
const path = ref('SKILL.md')
const folded = ref(new Set<string>())
const newPath = ref('')
const folder = ref('')
const setup = ref(false)
const targeted = computed(() => snapshot.value.files.find((f) => f.name === path.value))
const editor = computed({
  get: () => (path.value === 'SKILL.md' ? snapshot.value.manifest : (targeted.value?.text ?? '')),
  set: (value: string) => {
    snapshot.value.requirements.confirmed = false
    const doc = targeted.value
    if (path.value === 'SKILL.md') snapshot.value.manifest = value
    else if (doc && !doc.encoding) doc.text = value
  },
})
const nodes = computed(() => fileTree(snapshot.value.files, folded.value))
const removed = computed(() =>
  saved.value.files
    .filter((old) => !snapshot.value.files.some((item) => item.name === old.name))
    .map((f) => f.name),
)
const changed = computed(() => JSON.stringify(snapshot.value) !== JSON.stringify(saved.value))
const desk = useAssetDesk('skill', {
  dirty: () => changed.value,
  reset: () => {
    snapshot.value = blank()
    saved.value = blank()
    path.value = 'SKILL.md'
    folded.value.clear()
    newPath.value = folder.value = ''
    setup.value = false
  },
  read: async (row) => {
    const result = await openPlatformSkill(row)
    snapshot.value = result
    saved.value = structuredClone(result)
  },
  export: async (row) => {
    const value = await openPlatformSkill(row, true)
    desk.op.guard()
    download(new Blob([packSnapshot(value)], { type: 'application/zip' }), 'skill-v' + row.revision + '.zip')
  },
})
const proposed = computed(() => newPath.value.trim())
const pin = computed<SkillDraftPin | undefined>(() => {
  const row = desk.selected
  if (row && row.state === 'draft' && !desk.readonly && desk.eligible && can('skills.draft'))
    return { id: row.id, revision: row.revision, digest: row.digest }
  return undefined
})
async function useExisting(item: CapabilityDescription, keep: () => boolean) {
  const space = principal.value?.space
  if (item.ref.kind !== 'skill' || !can('agents.save') || !can('catalog.resolve') || !space)
    throw new PlatformError(404, 'NOT_VISIBLE')
  const selected = await resolveAsset(item, space)
  if (keep() && principal.value?.space === space) go('agents/new/' + selected.id + '/' + selected.version)
  return '只引用此版，原始文件仍由来源方维护。'
}
function savedProposal(receipt: SkillDraftPin) {
  if (desk.changed || desk.selected?.id !== receipt.id || desk.op.reason) {
    desk.op.error = '技能已有新修订，当前编辑保持不变。请核对后刷新原稿。'
    return
  }
  return desk.op.run(async () => {
    await desk.reload(receipt.id)
    if (desk.selected?.revision !== receipt.revision || desk.selected.digest !== receipt.digest)
      throw Error('技能已再次更新，请核对当前修订。')
  }, '所选文件已保存到草稿，请检查业务依赖和试验示例。')
}
function outline() {
  if (desk.selected || desk.readonly || snapshot.value.manifest || !desk.title.trim()) return
  snapshot.value.manifest = [
    '---',
    'name: skill-' + requestId().toLowerCase(),
    'description: ' + JSON.stringify(desk.title.trim()),
    '---',
    '',
    desk.title.trim(),
  ].join('\n')
  snapshot.value.requirements.confirmed = false
  select('SKILL.md')
}
const addReason = computed(
  () =>
    desk.op.reason ||
    (!packagePath(proposed.value) && '请填写相对路径，最多 12 层，不能使用隐藏目录') ||
    skillFilesIssue([...snapshot.value.files, { name: proposed.value, text: '' }]) ||
    false,
)
const invalid = computed(
  () =>
    (!isSkillRequirements(snapshot.value.requirements) &&
      '请核对依赖清单。字段名需由字母开头、不可重复，来源和数量要完整。') ||
    fileIssue(snapshot.value.files) ||
    (new TextEncoder().encode(snapshot.value.manifest).length > 65536 && 'SKILL.md 最多 64 KiB'),
)
const saveReason = computed(
  () =>
    desk.op.reason ||
    (!desk.title.trim() && '请填写技能名称') ||
    (!snapshot.value.manifest.trim() && '请填写 SKILL.md 的说明与正文') ||
    invalid.value ||
    (!desk.changed && '修改内容后可保存草稿'),
)
function select(name: string, branch = false) {
  if (branch) {
    if (folded.value.has(name)) folded.value.delete(name)
    else folded.value.add(name)
  } else {
    expandPath(name, folded.value)
    path.value = name
  }
}
function create() {
  if (addReason.value) return
  snapshot.value.requirements.confirmed = false
  snapshot.value.files.push({ name: proposed.value, text: '' })
  select(proposed.value)
  newPath.value = ''
}
function remove() {
  const item = targeted.value
  if (!item || !window.confirm('从新草稿删除「' + item.name + '」吗？旧版本仍会保留它。')) return
  snapshot.value.requirements.confirmed = false
  snapshot.value.files = snapshot.value.files.filter((f) => f.name !== item.name)
  path.value = 'SKILL.md'
}
function upload(event: Event, mode: 'package' | 'folder' | 'files') {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length || desk.op.reason || desk.readonly) return
  const prefix = folder.value.trim()
  return desk.op.run(async () => {
    if (mode === 'files') {
      const additions = files.map((file) => ({ name: prefix ? prefix + '/' + file.name : file.name, file }))
      const result = await addResources(snapshot.value.files, additions)
      desk.op.guard()
      snapshot.value.requirements.confirmed = false
      snapshot.value.files = result
      select(additions[0].name)
      return
    }
    const source = mode === 'folder' ? await openSkillFolder(files) : await openSkillFile(files[0])
    desk.op.guard()
    if (source.ignored) throw Error('文件包中有 ' + source.ignored + ' 项路径不合规，请移除后再整体导入')
    let slug = ''
    try {
      slug = importSkill(snapshot.value.manifest).slug
    } catch {
      /* The open draft may be incomplete. */
    }
    const next = importResources(snapshot.value.files, source, slug)
    const affected = next.replaced.map((f) => f.name).join('\n')
    if (
      (snapshot.value.manifest || affected) &&
      !window.confirm(
        '将替换 SKILL.md' + (affected ? '，并覆盖或删除下列文件\n' + affected : '') + '。确认导入吗？',
      )
    )
      return
    const incoming =
      source.requirements ??
      (source.files === undefined && slug === source.skill.slug
        ? snapshot.value.requirements
        : pendingRequirements())
    snapshot.value = {
      manifest: source.manifest ?? '',
      requirements: { ...incoming, confirmed: false },
      files: next.files,
    }
    if (!desk.title) desk.title = source.skill.name
    folded.value.clear()
    select('SKILL.md')
    setup.value = false
  })
}
function save() {
  if (saveReason.value || desk.readonly) return
  const id = desk.selected?.id ?? requestId(),
    title = desk.title.trim(),
    revision = desk.selected?.revision ?? 0
  const prior = saved.value,
    current: SkillSnapshot = JSON.parse(JSON.stringify(snapshot.value))
  return desk.op.submit(async (command) => {
    await savePlatformSkill(command, id, title, revision, prior, current)
    await desk.reload(id)
  }, '已保存主文件和本批配套文件')
}
</script>

<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>Skills 中心</h1>
        <p>维护技能说明、参考资料和资源文件。整批保存，按版本发布。</p>
      </div>
    </header>
    <AssetShelf :desk="desk" :publish-issue="publishIssue(snapshot.requirements)">
      <div class="p-row p-between">
        <Btn
          v-if="!desk.selected && !desk.readonly && !snapshot.manifest"
          :why="desk.op.reason || (!desk.title.trim() && '请先填写独立技能的名称')"
          @click="outline"
        >
          仅用名称建立独立主文件
        </Btn>
        <span class="p-muted"
          >配套文件 {{ snapshot.files.length }} / 64 ·
          {{ fileSize(snapshot.files.reduce((n, f) => n + documentBytes(f), 0)) }} / 384 KB</span
        >
        <Btn v-if="!desk.readonly" :why="desk.op.reason" :aria-expanded="setup" @click="setup = !setup"
          ><Plus :size="15" aria-hidden="true" />添加与导入</Btn
        >
      </div>
      <section v-if="setup && !desk.readonly && !desk.op.reason" class="attachments p-stack">
        <form class="p-row" @submit.prevent="create">
          <NInput
            v-model:value="newPath"
            placeholder="如 references/盘点说明.md"
            :input-props="{ 'aria-label': '新建文件路径' }"
          />
          <Btn attr-type="submit" :why="addReason">新建文本文件</Btn>
        </form>
        <div class="p-form">
          <label class="p-field"
            >配套文件目录（可选）<NInput v-model:value="folder" placeholder="如 assets/templates"
          /></label>
          <label class="p-field">添加配套文件<FilePicker multiple @change="upload($event, 'files')" /></label>
        </div>
        <div class="p-form">
          <label class="p-field"
            >导入 SKILL.md 或 ZIP<FilePicker accept=".md,.zip" @change="upload($event, 'package')"
          /></label>
          <label class="p-field"
            >导入整个技能目录<FilePicker directory multiple @change="upload($event, 'folder')"
          /></label>
        </div>
      </section>
      <div class="workspace">
        <nav aria-label="技能文件树" class="tree">
          <Btn
            text
            v-for="node in nodes"
            :key="node.path"
            class="tree-node"
            :style="{ paddingLeft: (node.level - 1) * 13 + 9 + 'px' }"
            :aria-expanded="node.count !== undefined ? !folded.has(node.path) : undefined"
            :aria-pressed="node.count === undefined ? node.path === path : undefined"
            :aria-label="node.path"
            @click="select(node.path, node.count !== undefined)"
          >
            <template v-if="node.count !== undefined">
              <ChevronRight v-if="folded.has(node.path)" :size="13" aria-hidden="true" /><ChevronDown
                v-else
                :size="13"
                aria-hidden="true"
              />
              <Folder :size="15" aria-hidden="true" />
            </template>
            <File v-else :size="15" aria-hidden="true" /><span>{{ node.name }}</span>
          </Btn>
        </nav>
        <div class="p-stack editor">
          <div class="p-row p-between">
            <strong>{{ path }}</strong>
            <Btn v-if="targeted && !desk.readonly" type="error" ghost :why="desk.op.reason" @click="remove"
              ><Trash2 :size="14" aria-hidden="true" />删除文件</Btn
            >
          </div>
          <p class="p-muted">
            {{ formatName(path) }} ·
            {{ !targeted ? '技能入口' : isReference(targeted) ? '运行时参考资料' : '仅随技能包保存' }}
          </p>
          <p v-if="targeted?.encoding === 'base64'" class="p-muted">
            二进制文件 · {{ fileSize(documentBytes(targeted)) }}。发布后可按授权导出技能包。
          </p>
          <NInput
            type="textarea"
            v-else
            v-model:value="editor"
            :readonly="desk.readonly || !!desk.op.reason"
            :rows="16"
            :placeholder="
              path === 'SKILL.md'
                ? '请在 YAML 文件头填写 name 和 description，随后编写技能正文。'
                : '请输入文件正文'
            "
            :input-props="{ spellcheck: 'false', 'aria-label': '编辑 ' + path }"
          />
        </div>
      </div>
      <RequirementEditor
        v-model="snapshot.requirements"
        :readonly="desk.readonly || !!desk.op.reason"
        :previous="saved.requirements"
      />
      <p v-if="invalid" role="alert" class="p-error">{{ invalid }}</p>
      <div v-if="removed.length" class="p-stack">
        <strong>保存后将删除</strong>
        <ul>
          <li v-for="file in removed" :key="file">{{ file }}</li>
        </ul>
      </div>
      <div v-if="!desk.readonly" class="p-actions">
        <span v-if="desk.changed" class="p-muted">未保存</span>
        <Btn type="primary" :why="saveReason" @click="save"
          ><Save :size="15" aria-hidden="true" />保存全部文件</Btn
        >
      </div>
    </AssetShelf>
    <CreationPanel
      kind="skill"
      :skill-draft="pin"
      :blocked="desk.op.reason || (desk.changed && '请先保存或还原技能编辑，再比较建议')"
      @refresh="desk.refresh"
      @skill-saved="savedProposal"
    >
      <template #files="{ files, revision, decide, reason }">
        <SkillProposal :key="revision" :snapshot="saved" :files="files" :decide="decide" :reason="reason" />
      </template>
    </CreationPanel>
    <DependencyPanel kind="skill" />
    <CapabilitySearch
      purpose="author"
      kind="skill"
      select-label="引用此版起草助手"
      :select="can('agents.save') && can('catalog.resolve') ? useExisting : undefined"
    />
  </div>
</template>
<style scoped>
.workspace {
  display: grid;
  grid-template-columns: minmax(130px, 28%) minmax(0, 1fr);
  gap: 15px;
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
}
.tree {
  min-width: 0;
  overflow: auto;
  border-right: 1px solid var(--line);
  background: var(--muted);
  padding: 8px;
  max-height: 570px;
}
:deep(.tree-node) {
  width: 100%;
  justify-content: start;
  text-align: left;
  gap: 5px;
  display: flex;
  align-items: center;
  min-height: 34px;
  padding: 5px;
  color: var(--text);
  font:
    13px ui-monospace,
    Menlo,
    monospace;
  border-radius: 7px;
}
.tree-node svg {
  flex: none;
}
.tree-node span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
:deep(.tree-node[aria-pressed='true']) {
  background: var(--lav);
  color: var(--dark);
}
.editor {
  min-width: 0;
  padding: 14px 14px 14px 0;
  overflow-wrap: anywhere;
}
.editor :deep(textarea) {
  font:
    13px/1.7 ui-monospace,
    Menlo,
    monospace;
}
.attachments {
  background: var(--muted);
  border-radius: 10px;
  padding: 14px;
}
@media (max-width: 1040px) {
  .workspace {
    grid-template-columns: 1fr;
    gap: 0;
  }
  .tree {
    max-height: 200px;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }
  .editor {
    padding-left: 14px;
  }
}
</style>
