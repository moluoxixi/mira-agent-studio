<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, Trash2, History, Maximize2, Minimize2, ArrowRight } from '@lucide/vue'
import { act } from '../../../../../composables/useWorkspace'
import { attempt, ui } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { download, downloadFile } from '../../../../../utils/files/download'
import type { DocumentMeta } from '@mira/contracts/knowledge'
import { libraryEpoch, type PolicyLibrary } from '@mira/domain/knowledge'
import { useLatest } from '../../../../../composables/useLatest'
import Modal from '../../../../../components/Modal/index.vue'
import ChoiceBar from '../../../../../components/ChoiceBar/index.vue'
import { readVersion } from '../../client'

const props = defineProps<{
  library: PolicyLibrary
  target: { doc?: DocumentMeta; version?: number; folder?: string }
  maintain: boolean
  controlled: boolean
}>()
const emit = defineEmits<{ close: []; changed: [] }>()
const selected = computed(() => props.library.id)
const scope = () => [libraryEpoch(props.library), props.target.doc?.id, props.target.version].join('/')
const documentRequest = useLatest(scope)
const downloads = useLatest(scope)
const modal = ref<'doc' | 'remove'>('doc')
const loading = ref(false),
  problem = ref(''),
  requested = ref(0)
const busy = computed(() => (ui.pending ? '正在处理，请稍候' : ''))
const name = ref(''),
  body = ref('')
const contentTab = ref('正文'),
  parts = ref<string[]>([]),
  wide = ref(false)
const baseline = ref({ name: '', content: '' })
const modified = computed(() => name.value !== baseline.value.name || body.value !== baseline.value.content)
const view = ref<DocumentMeta>(),
  versions = ref<(DocumentMeta & { status?: string })[]>([]),
  snapshot = ref(0)
const original = ref(false),
  originalDenied = ref<string>()

function discard() {
  if (modal.value === 'remove') {
    modal.value = 'doc'
    return
  }
  if (modified.value && !confirm('放弃尚未保存的文档修改？')) return
  documentRequest.cancel()
  downloads.cancel()
  emit('close')
}
async function downloadOriginal() {
  const current = downloads.begin()
  const doc = view.value?.id,
    id = selected.value,
    v = snapshot.value
  if (doc)
    await downloadFile(
      'original',
      { kind: 'document', doc, id, v },
      () =>
        current() &&
        modal.value === 'doc' &&
        doc === view.value?.id &&
        id === selected.value &&
        v === snapshot.value,
    )
}

async function read(doc: DocumentMeta, v = doc.v) {
  const active = documentRequest.begin()
  downloads.cancel()
  requested.value = v
  loading.value = true
  problem.value = ''
  view.value = undefined
  parts.value = []
  versions.value = []
  body.value = ''
  name.value = ''
  baseline.value = { name: '', content: '' }
  const result = await attempt(() => readVersion(selected.value, doc.id, v))
  if (!active()) return
  loading.value = false
  const current = result?.versions.find((item) => item.v === v)
  if (!current || !result) {
    problem.value = '未能读取 v' + v + '。请核对资料状态和阅读权限后重试。'
    return
  }
  original.value = !!result.original
  originalDenied.value = result.originalDenied
  view.value = doc
  versions.value = result.versions
  snapshot.value = v
  body.value = result.content
  name.value = current.name
  baseline.value = { name: name.value, content: body.value }
  parts.value = result.parts || []
  contentTab.value = '正文'
}
watch(
  () => props.target,
  (t) => {
    if (t.doc) void read(t.doc, t.version)
  },
  { immediate: true },
)
async function downloadDocument() {
  const active = downloads.begin()
  if (!view.value) return
  const doc = view.value.id,
    id = selected.value,
    v = snapshot.value
  await attempt(async () => {
    const fresh = await readVersion(id, doc, v)
    if (
      active() &&
      modal.value === 'doc' &&
      view.value?.id === doc &&
      v === snapshot.value &&
      id === selected.value
    )
      download((fresh.versions.find((d) => d.v === v)?.name || '文档') + '-v' + v + '.txt', fresh.content)
  })
}
function changeVersion(v: number) {
  if (modified.value && !confirm('切换版本会放弃未保存的修改，确认切换？')) return
  if (view.value) read(view.value, v)
}
async function save() {
  if (loading.value || problem.value || !props.maintain || (props.target.doc && !view.value)) return
  const doc = view.value
  if (
    doc &&
    snapshot.value !== doc.v &&
    !confirm('将历史正文另存为新版本？不会恢复历史权限，当前版本仍可查阅。')
  )
    return
  if (
    await act(
      {
        op: 'kb.save',
        id: selected.value,
        doc: doc?.id,
        v: doc?.v,
        folder: !doc ? props.target.folder : undefined,
        name: name.value,
        content: body.value,
      },
      props.controlled ? '已保存草稿，请到「制度与核验」提交审批' : '已保存并更新检索索引',
    )
  ) {
    emit('changed')
  }
}
async function remove() {
  if (!props.maintain || !view.value?.archivedAt || modal.value !== 'remove') return
  if (
    await act(
      { op: 'kb.remove', id: selected.value, doc: view.value?.id, v: view.value?.v },
      '已删除文档和检索索引',
    )
  ) {
    emit('changed')
  }
}
</script>
<template>
  <Modal
    :title="modal === 'remove' ? '删除文档' : target.doc ? '文档与版本' : '写文档'"
    :exit="discard"
    :side="modal === 'doc' && !wide"
    :width="modal === 'doc' ? (wide ? 1060 : 725) : 540"
  >
    <div class="stack">
      <p v-if="loading" role="status">正在加载 v{{ requested }} 正文及版本记录…</p>
      <div v-else-if="problem" role="alert" class="stack">
        <p>{{ problem }}</p>
        <button v-if="target.doc" class="secondary" @click="read(target.doc, requested)">重新读取</button>
      </div>
      <p v-else-if="modal === 'remove'">
        「{{ view?.name }}」的所有版本和检索索引都将被删除。含有相关引用的历史回答会隐藏。
      </p>
      <template v-else>
        <div class="row wrap">
          <Btn class="ico" :tip="wide ? '收起阅读区' : '展开阅读区'" @click="wide = !wide"
            ><component :is="wide ? Minimize2 : Maximize2"
          /></Btn>
          <strong v-if="view" class="grow">{{ baseline.name }} · v{{ snapshot }}</strong>
          <Btn v-if="original" class="secondary sm" :why="originalDenied" @click="downloadOriginal"
            ><Download />下载原件</Btn
          >
          <Btn v-if="view" class="ico" tip="下载已保存的文字" @click="downloadDocument"><Download /></Btn>
          <Btn
            v-if="maintain && view?.archivedAt"
            class="ico danger-text"
            tip="彻底删除所有版本"
            @click="modal = 'remove'"
            ><Trash2
          /></Btn>
        </div>
        <ChoiceBar
          v-if="view"
          label="文档内容"
          :options="['正文', '解析片段', '版本记录']"
          :selected="contentTab"
          @select="contentTab = $event"
        />
        <div class="stack small" v-if="view && contentTab === '解析片段'">
          <p class="hint">当前查看 v{{ snapshot }} 的本地文字切分结果，共 {{ parts.length }} 段。</p>
          <div class="web-card" v-for="(part, i) in parts" :key="i">
            <small>片段 {{ i + 1 }} · {{ part.length }} 字</small>
            <p class="excerpt">{{ part }}</p>
          </div>
        </div>
        <div class="stack" v-else-if="view && contentTab === '版本记录'">
          <button class="row version" v-for="v of versions" :key="v.v" @click="changeVersion(v.v)">
            <History :size="17" />
            <span class="grow"
              >v{{ v.v }} · {{ v.name }} · {{ v.by
              }}<small>{{ v.status || '' }} {{ dateTime(v.at) }}</small></span
            >
            {{ v.v === snapshot ? '当前查看' : '打开' }}<ArrowRight :size="16" />
          </button>
        </div>
        <template v-else>
          <label class="field"
            ><span>文档名</span
            ><input v-model="name" maxlength="120" :readonly="!maintain || !!view?.archivedAt"
          /></label>
          <label class="field"
            ><span
              >{{ original ? '提取正文' : '正文' }}<b>{{ body.length }} / 100000</b></span
            >
            <textarea
              class="reader"
              v-model="body"
              :readonly="!maintain || !!view?.archivedAt"
              maxlength="100000"
              rows="15"
            />
          </label>
          <p class="hint">
            按段切分并索引，只将匹配的文字交给模型。{{
              view && maintain && !view.archivedAt
                ? '保存后将生成 v' + (view.v + 1) + '，旧版本仍可查看。'
                : ''
            }}
          </p>
        </template>
      </template>
    </div>

    <template #footer>
      <button class="secondary" @click="discard">{{ modal === 'remove' ? '返回' : '关闭' }}</button>
      <Btn
        v-if="
          modal === 'doc' && !loading && !problem && maintain && !view?.archivedAt && contentTab === '正文'
        "
        class="primary"
        :why="
          busy ||
          (!modified && view && snapshot === view.v ? '修改文档名或正文后可保存新版本' : '') ||
          (!name.trim() || !body.trim() ? '请填写文档名与正文' : '')
        "
        @click="save"
        >{{
          library?.policy?.formal
            ? '保存制度草稿'
            : view
              ? view.v === snapshot
                ? '保存新版本'
                : '以此版本另存新版'
              : '保存并建立索引'
        }}</Btn
      >
      <Btn v-if="modal === 'remove'" class="primary" :why="busy" @click="remove">确认删除</Btn>
    </template>
  </Modal>
</template>

<style scoped>
.reader {
  min-height: 40vh;
  line-height: 1.85;
}
.version {
  text-align: left;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
}
.version small {
  display: block;
  margin-top: 5px;
}
.excerpt {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.version {
  width: 100%;
  overflow-wrap: anywhere;
}
.version .grow {
  min-width: 0;
}
</style>
