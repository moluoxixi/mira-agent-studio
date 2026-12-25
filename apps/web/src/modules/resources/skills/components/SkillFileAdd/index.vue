<script setup lang="ts">
import { computed, ref } from 'vue'
import type { SkillDocument } from '@mira/contracts/skills'
import { packagePath } from '@mira/domain/skill-files'
import { attempt, ui } from '../../../../../composables/useUi'
import { state, team } from '../../../../../composables/useSession'
import { useLatest } from '../../../../../composables/useLatest'
import Modal from '../../../../../components/Modal/index.vue'
import { addResources, fileIssue } from '../../skillDocuments'
import { fileSize } from '../../documentBytes'

const props = defineProps<{
  files: SkillDocument[]
  kind: 'new' | 'upload' | 'replace'
  folder: string
  replace?: string
}>()
const emit = defineEmits<{ close: []; add: [files: SkillDocument[], selected: string] }>()
const path = ref(props.kind === 'new' && props.folder ? props.folder + '/' : '')
const folder = ref(props.folder)
const choices = computed(() => [
  ...new Set([
    '',
    'scripts',
    'references',
    'assets',
    ...props.files.map((f) => f.name.split('/').slice(0, -1).join('/')),
  ]),
])
const content = ref('')
const incoming = ref<File[]>([])
const picker = ref<HTMLInputElement>()
const read = useLatest(() => [team.value.id, state.value.me.id].join('/'))
const destination = computed(() => folder.value.trim().replace(/\/+$/, ''))
const why = computed(() => {
  if (ui.pending) return '请等待当前文件读取完成'
  if (props.kind === 'new') {
    const name = path.value.trim()
    if (!name || name.endsWith('/')) return '请填写文件名，可以包含多层目录'
    if (!packagePath(name)) return '请使用有效的相对路径。SKILL.md 已在根目录，不能重复新建'
    return fileIssue([...props.files, { name, text: content.value }])
  }
  if (props.kind === 'replace' && (!props.replace || !props.files.some((f) => f.name === props.replace)))
    return '文件已更改，请重新选择'
  if (!incoming.value.length) return '请先选择需要上传的文件'
  if (destination.value && !packagePath(destination.value)) return '请填写正确的相对目录或留空放到根目录'
  return ''
})
function choose() {
  const el = picker.value
  if (!el) return
  incoming.value = Array.from(el.files || [])
  el.value = ''
}
async function confirm() {
  if (why.value) return
  if (props.kind === 'new') {
    const name = path.value.trim()
    emit('add', [...props.files, { name, text: content.value }], name)
    return
  }
  const current = read.begin()
  const uploads = incoming.value.map((file) => ({
    file,
    name: props.replace || (destination.value ? destination.value + '/' : '') + file.name,
  }))
  const before = props.files
  const result = await attempt(() =>
    addResources(
      before.filter((f) => f.name !== props.replace),
      uploads,
    ),
  )
  if (current() && result && props.files === before) emit('add', result, uploads[0].name)
}
</script>
<template>
  <Modal
    :title="kind === 'new' ? '新建文件' : kind === 'replace' ? '替换文件' : '上传文件'"
    :exit="() => emit('close')"
    :width="520"
  >
    <div class="stack">
      <template v-if="kind === 'new'">
        <label class="field"
          ><span>文件路径</span
          ><input v-model="path" maxlength="200" placeholder="例如 scripts/check.py 或 config.yaml"
        /></label>
        <label class="field"
          ><span>文件内容</span
          ><textarea
            rows="9"
            spellcheck="false"
            v-model="content"
            placeholder="输入文字或代码，保存后可在文件树中查看"
          />
        </label>
      </template>
      <template v-else>
        <p v-if="replace" class="info">将替换 {{ replace }} 的内容，文件路径保持不变。历史版本不受影响。</p>
        <template v-else
          ><label class="field"
            ><span>目标目录</span>
            <input list="skill-folders" v-model="folder" placeholder="留空放入根目录，也可输入多层目录" />
            <datalist id="skill-folders"><option v-for="dir of choices" :key="dir" :value="dir" /></datalist>
          </label>
          <div class="row wrap">
            <button
              type="button"
              class="secondary sm"
              v-for="dir in ['', 'scripts', 'references', 'assets']"
              :key="dir"
              :aria-pressed="dir === destination"
              @click="folder = dir"
            >
              {{ dir ? dir + '/' : '根目录' }}
            </button>
          </div> </template
        ><input hidden type="file" ref="picker" :multiple="!replace" @change="choose" />
        <Btn
          class="secondary"
          :why="ui.pending ? '正在读取，完成后可以重新选择文件' : ''"
          @click="picker?.click()"
          >{{ incoming.length ? '重新选择文件' : '选择文件' }}</Btn
        >
        <div v-for="file in incoming" :key="file.name" class="row">
          <span class="grow">{{ destination ? destination + '/' : '' }}{{ file.name }}</span
          ><small>{{ fileSize(file.size) }}</small>
        </div>
      </template>
      <p class="hint">仅保存文件。脚本不会在导入、查看或 Agent 对话中自动执行。</p>
      <p v-if="why && (path || incoming.length)" class="hint" role="status">{{ why }}</p>
    </div>
    <template #footer>
      <button class="secondary" @click="emit('close')">取消</button>
      <Btn class="primary" :why="why" @click="confirm">加入草稿</Btn>
    </template>
  </Modal>
</template>
<style scoped>
[aria-pressed='true'] {
  background: var(--lav);
  color: var(--dark);
  border-color: #cfc8f6;
}
.grow {
  overflow-wrap: anywhere;
}
textarea {
  font:
    13px/1.75 ui-monospace,
    Menlo,
    monospace;
}
</style>
