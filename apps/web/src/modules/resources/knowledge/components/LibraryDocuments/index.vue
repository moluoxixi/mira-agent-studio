<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { Plus, Upload, Trash2 } from '@lucide/vue'
import { libraryEpoch, type PolicyLibrary } from '@mira/domain/knowledge'
import type { DocumentMeta } from '@mira/contracts/knowledge'
import { team, state } from '../../../../../composables/useSession'
import { act } from '../../../../../composables/useWorkspace'
import { attempt, toast, ui } from '../../../../../composables/useUi'
import { extractFile, acceptFiles } from '../../../../../utils/files/extract'
import { useLatest } from '../../../../../composables/useLatest'
import { useDocumentBatch } from '../../composables/useDocumentBatch'
import DocumentExplorer from '../DocumentExplorer/index.vue'
import Modal from '../../../../../components/Modal/index.vue'

const props = defineProps<{
  library: PolicyLibrary
  organize: boolean
  maintain: boolean
  controlled: boolean
}>()
const emit = defineEmits<{ read: [doc: DocumentMeta]; create: [folder: string] }>()
const folder = ref('')
const library = computed(() => props.library)
const maintain = computed(() => props.maintain)
const selected = computed(() => props.library.id)
const modal = ref('')
const savingBatch = ref(false)
const lockedReason = '当前使用 RAGFlow 索引，请先在权限与设置中切回本地，再编辑文档并核对新版本。'
const batchIdentity = () => [team.value.id, state.value.me.id, selected.value, maintain.value].join('/')
const {
  file,
  pending,
  conflict,
  reading,
  prepare,
  failed,
  retry,
  progress,
  clear: clearBatch,
} = useDocumentBatch(library, batchIdentity, () => !!maintain.value, extractFile)
const uploading = computed(() => reading.value || savingBatch.value)
const batchRequest = useLatest(batchIdentity)
const busy = computed(() => (ui.pending || uploading.value ? '正在处理，请稍候' : ''))

function discard() {
  if (uploading.value) return
  modal.value = ''
  clearBatch()
}
watch(
  batchIdentity,
  () => {
    modal.value = ''
  },
  { flush: 'sync' },
)
watch(
  () => libraryEpoch(props.library),
  () => {
    if (!savingBatch.value) {
      modal.value = ''
      clearBatch()
    }
  },
)
function match(name: string) {
  return library.value?.documents?.find((d) => d.name === name.trim())
}
function chooseUpdate(i: number) {
  const f = pending.value[i]
  const d = match(f.name)
  if (!d) return
  f.replace = f.replace ? undefined : { id: d.id, v: d.v }
}

async function upload(list: File[]) {
  if (savingBatch.value) return
  batchStatus.value = ''
  await attempt(async () => {
    if (await prepare(list, true)) modal.value = 'batch'
  })
}
const batchStatus = ref('')
async function saveBatch() {
  if (!pending.value.length || failed.value.length || conflict.value || !maintain.value || uploading.value)
    return
  const active = batchRequest.begin()
  const count = pending.value.length
  savingBatch.value = true
  const target = selected.value
  try {
    while (pending.value.length) {
      if (!active() || !maintain.value) return
      const current = pending.value[0]!
      batchStatus.value =
        '正在保存 ' + (count - pending.value.length + 1) + ' / ' + count + ' · ' + current.name
      if (
        !(await act({
          op: 'kb.save',
          id: target,
          doc: current.replace?.id,
          v: current.replace?.v,
          folder: !current.replace ? folder.value : undefined,
          name: current.name,
          content: current.text,
          ...(state.value.originals ? { sourceFile: current } : {}),
        }))
      ) {
        batchStatus.value = '保存未完成。已保存的文件不会重复提交，请核对剩余文件后重试。'
        return
      }
      if (!active()) return
      pending.value.shift()
    }
    clearBatch()
    modal.value = ''
    toast(
      library.value?.policy?.formal
        ? '已导入制度草稿，请在「制度与核验」逐份送审'
        : '已导入文档并更新检索索引',
    )
  } finally {
    savingBatch.value = false
  }
}
</script>
<template>
  <p v-if="organize && !maintain" class="info">{{ lockedReason }} 停用或归档会立即停止检索。</p>
  <input
    hidden
    type="file"
    multiple
    :accept="acceptFiles"
    ref="file"
    @change="upload(Array.from(file?.files || []))"
  />
  <DocumentExplorer
    :library="library"
    :manage="!!organize"
    :busy="busy"
    :controlled="controlled"
    v-model="folder"
    @read="emit('read', $event)"
    @drop="upload"
  >
    <template #actions>
      <Btn class="secondary sm" :why="maintain ? busy : lockedReason" @click="emit('create', folder)"
        ><Plus />新建文档</Btn
      >
      <Btn class="primary sm" :why="maintain ? busy : lockedReason" @click="file?.click()"
        ><Upload />{{ progress || (uploading ? '正在处理' : '上传文档') }}</Btn
      >
    </template>
  </DocumentExplorer>

  <Modal v-if="modal" title="确认导入" :width="540" :exit="discard">
    <div class="stack">
      <p class="hint">
        <span v-if="state.originals">原件会加密保存，含隐藏内容。只有仍有权限的上传人可下载原件。</span>
        将向「{{ library?.name }}」添加
        {{ pending.length }} 份文档。只有在授权范围内的成员和数字员工能通过绑定的 Agent 检索。
      </p>
      <p v-if="!state.originals" class="info">当前只保存解析出的文字，原始附件请自行保留。</p>
      <p v-if="batchStatus" role="status" class="info">{{ batchStatus }}</p>
      <div v-for="(e, i) in failed" :key="i" class="row wrap info warn">
        <div class="grow">
          <strong>{{ e.file.name }}</strong>
          <p>{{ e.reason }}</p>
        </div>
        <Btn class="secondary sm" :why="busy" @click="retry(i)">重试</Btn>
        <Btn class="text-btn" :why="busy" @click="failed.splice(i, 1)">跳过</Btn>
      </div>
      <div class="row wrap" v-for="(f, i) of pending" :key="i">
        <input
          class="grow"
          :readonly="savingBatch || !!f.replace"
          aria-label="文件名"
          v-model="f.name"
          maxlength="120"
        /><span class="hint">{{ f.text.length }} 字</span
        ><Btn
          v-if="match(f.name)"
          class="text-btn"
          :why="busy || (match(f.name)?.archivedAt ? '回收站有同名文档，请先恢复或改名' : '')"
          @click="chooseUpdate(i)"
          >{{ f.replace ? '取消更新' : '更新 v' + match(f.name)?.v }}</Btn
        >
        <Btn class="ico" tip="移除此项" :why="busy" @click="pending.splice(i, 1)"><Trash2 /></Btn>
      </div>
      <p class="info warn" v-if="conflict">
        同名文件请改名另存，或选择「更新」以保留历史版本。文件名不能为空。
      </p>
    </div>
    <template #footer>
      <Btn class="secondary" :why="busy" @click="discard">关闭</Btn>
      <Btn
        class="primary"
        :why="
          busy ||
          (failed.length
            ? '请重试或跳过未能解析的文件'
            : conflict
              ? '请检查文档名称'
              : !pending.length
                ? '请重新选择文档'
                : '')
        "
        @click="saveBatch"
        >导入 {{ pending.length }} 份</Btn
      >
    </template>
  </Modal>
</template>
