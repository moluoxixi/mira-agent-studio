<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Cloud, FolderOpen, Upload } from '@lucide/vue'
import { importSkill } from '@mira/domain/skill'
import type { SkillDocument } from '@mira/contracts/skills'
import checkHandoff from '../../../../../../../../examples/shift-audit/scripts/check_handoff.py?raw'
import shiftForm from '../../../../../../../../examples/shift-audit/assets/forms/shift.json?raw'
import sampleSkill from '../../../../../../../../examples/shift-audit/SKILL.md?raw'
import sampleReference from '../../../../../../../../examples/shift-audit/references/交接示例.md?raw'
import { attempt, toast, ui } from '../../../../../composables/useUi'
import { state, team } from '../../../../../composables/useSession'
import { useLatest } from '../../../../../composables/useLatest'
import Modal from '../../../../../components/Modal/index.vue'
import { listSkillSources, loadSource } from '../../client'
import { openSkillFile, openSkillFolder, importResources, type SkillImport } from '../../skillDocuments'

const props = defineProps<{
  example: boolean
  lockedSlug?: string
  slug: string
  files: SkillDocument[]
  revision: number
}>()
const emit = defineEmits<{ imported: [incoming: SkillImport, files: SkillDocument[]] }>()
const upload = ref<HTMLInputElement>()
const folder = ref<HTMLInputElement>()
const sources = ref<{ id: string; kind: string; name: string }[]>()
const source = ref('')
const remote = ref<{ uri: string; slug: string; description: string }[]>([])
const busy = computed(() => (ui.pending ? '正在读取，请等待当前操作完成' : ''))
const latest = useLatest(() => [team.value.id, state.value.me.id, source.value].join('/'))
const pending = ref<{ incoming: SkillImport; files: SkillDocument[]; replaced: SkillDocument[] }>()

watch(
  () => [team.value.id, state.value.me.id, props.revision],
  () => {
    pending.value = undefined
  },
)
function accept(incoming: SkillImport, files: SkillDocument[]) {
  emit('imported', incoming, files)
  sources.value = undefined
  pending.value = undefined
}
function prepare(incoming: SkillImport) {
  if (props.lockedSlug && props.lockedSlug !== incoming.skill.slug)
    throw Error('更新已有技能时，请导入标识为 ' + props.lockedSlug + ' 的文件')
  const { files, replaced } = importResources(props.files, incoming, props.slug)
  if (replaced.length) pending.value = { incoming, files, replaced }
  else accept(incoming, files)
}
function exampleSkill() {
  prepare({
    skill: { ...importSkill(sampleSkill), name: '交接复核' },
    manifest: sampleSkill,
    files: [{ name: 'references/交接示例.md', text: sampleReference }],
    packageFiles: [
      { name: 'scripts/check_handoff.py', text: checkHandoff },
      { name: 'assets/forms/shift.json', text: shiftForm },
    ],
  })
}
async function importSource() {
  if (sources.value) {
    sources.value = undefined
    return
  }
  const current = latest.begin()
  const list = await attempt(listSkillSources)
  if (!current() || !list) return
  sources.value = list
  source.value = list[0]?.id || ''
  remote.value = []
}
function read(load: (current: () => boolean) => Promise<SkillImport | undefined>) {
  const current = latest.begin()
  const before = props.revision
  return attempt(async () => {
    const incoming = await load(current)
    if (!current() || !incoming) return
    if (props.revision !== before) return toast('读取期间草稿已有修改，已保留当前内容。请重新导入。', true)
    prepare(incoming)
  })
}
function readSource(uri?: string) {
  const id = source.value
  return read(async (current) => {
    const result = await loadSource(id, uri)
    if (!('list' in result)) return result
    if (current()) {
      remote.value = result.list
      if (!result.list.length) toast('未发现可导入的 Skill')
    }
  })
}
function readLocal(el?: HTMLInputElement) {
  if (!el) return
  const items = Array.from(el.files || [])
  el.value = ''
  if (items.length)
    return read(() => (el === folder.value ? openSkillFolder(items) : openSkillFile(items[0])))
}
</script>
<template>
  <div class="stack small">
    <div class="row wrap">
      <input hidden type="file" accept=".md,.zip" ref="upload" @change="readLocal(upload)" />
      <input hidden type="file" webkitdirectory multiple ref="folder" @change="readLocal(folder)" />
      <Btn class="secondary sm" :why="busy" @click="upload?.click()"><Upload />SKILL.md / ZIP</Btn>
      <Btn class="secondary sm" :why="busy" @click="folder?.click()"><FolderOpen />文件夹</Btn>
      <Btn class="secondary sm" :why="busy" @click="importSource"><Cloud />Git / MCP</Btn>
      <Btn v-if="example" class="text-btn" :why="busy" @click="exampleSkill">填入交接示例</Btn>
    </div>
    <p class="hint">单独导入 SKILL.md 会保留同一技能的文件。ZIP 和文件夹可包含脚本、配置和图片。</p>
    <div class="stack small" v-if="sources">
      <p class="hint">Git 读取登记的 SKILL.md，MCP 读取清单中获准的文字资料。完整目录请用 ZIP 或文件夹。</p>
      <div class="row" v-if="sources.length">
        <select aria-label="远程来源" v-model="source" @change="remote = []">
          <option v-for="s of sources" :key="s.id" :value="s.id">
            {{ s.kind === 'git' ? 'Git' : 'MCP' }} · {{ s.name }}
          </option>
        </select>
        <Btn class="secondary" :why="busy" @click="readSource()">读取来源</Btn>
      </div>
      <p class="info" v-else>请先由部署管理员登记 Git 原始文件地址，或接入支持 Skills 扩展的 MCP 服务。</p>
      <div class="pick-item" v-for="r in remote" :key="r.uri">
        <div class="grow">
          <strong>{{ r.slug }}</strong>
          <p class="hint">{{ r.description }}</p>
        </div>
        <Btn class="text-btn" :why="busy" @click="readSource(r.uri)">导入</Btn>
      </div>
    </div>
  </div>
  <Modal v-if="pending" title="确认替换配套文件" :exit="() => (pending = undefined)">
    <div class="stack small">
      <p>导入后，下列文件会被覆盖或移除。取消可保留当前草稿，已保存的历史版本不受影响。</p>
      <div v-for="file in pending.replaced" :key="file.name" class="row">
        <small>{{ pending.files.some((item) => item.name === file.name) ? '覆盖' : '移除' }}</small>
        <span class="grow">{{ file.name }}</span>
      </div>
    </div>
    <template #footer>
      <button class="secondary" @click="pending = undefined">取消</button>
      <Btn class="primary" :why="busy" @click="accept(pending.incoming, pending.files)">确认导入</Btn>
    </template>
  </Modal>
</template>
