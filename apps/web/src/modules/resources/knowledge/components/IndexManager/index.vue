<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { RefreshCw, CloudUpload } from '@lucide/vue'
import type { IndexCopy } from '@mira/contracts/knowledge'
import type { Service } from '@mira/contracts/mcp'
import { searchableDocument } from '@mira/domain/knowledge'
import { requestKnowledge } from '../../api'
import { attempt, toast } from '../../../../../composables/useUi'
import { refresh } from '../../../../../composables/useWorkspace'
import { team, state } from '../../../../../composables/useSession'
import { go } from '../../../../../router/navigation'
import Modal from '../../../../../components/Modal/index.vue'
import { useLatest } from '../../../../../composables/useLatest'
const props = defineProps<{ library: Service }>()
const options = computed(() => state.value.sources.filter((s) => s.type === 'ragflow' && s.allowIndexing))
const target = ref(
  options.value.find((s) => s.id === props.library.index?.source)?.id || options.value[0]?.id || '',
)
const current = computed(() => options.value.find((s) => s.id === target.value))
const copies = computed(() => props.library.copies?.filter((c) => c.source === target.value) || [])
const docs = computed(() => props.library.documents?.filter(searchableDocument) || [])
const disabled = computed(() => !!props.library.index?.active)
const names = computed(() => new Map(props.library.documents?.map((d) => [d.id, d.name]) || []))
const lines = computed(() => [
  ...docs.value.map((d) => ({
    doc: d.id,
    v: d.v,
    copy: copies.value.find((c) => c.doc === d.id && c.v === d.v),
    old: false,
  })),
  ...copies.value
    .filter((c) => !docs.value.some((d) => c.doc === d.id && c.v === d.v))
    .map((c) => ({ doc: c.doc, v: c.v, copy: c, old: true })),
])
type Line = (typeof lines.value)[number]
const status = {
  sending: '等待上传回执',
  queued: '已上传',
  parsing: '正在解析',
  uncertain: '待核对回执',
  ready: '已核对',
  failed: '处理失败',
  removing: '正在清理',
}
const busy = ref(false),
  open = ref(false),
  approved = ref(false),
  paused = ref(false),
  message = ref('')
const pending = ref<Line[]>([]),
  action = ref<'stage' | 'unstage'>('stage')
const waiting = computed(() => lines.value.filter((l) => !l.copy && !l.old))
const ready = computed(() =>
  lines.value.filter((l) => !l.old && l.copy?.state === 'ready' && l.copy.sourceAt === current.value?.at),
)
const processing = computed(() =>
  lines.value.filter((l) => !l.old && l.copy && ['sending', 'queued', 'parsing'].includes(l.copy.state)),
)
const request = useLatest(() =>
  [
    team.value.id,
    props.library.id,
    props.library.at,
    props.library.knowledgeRevision,
    target.value,
    current.value?.at,
  ].join('/'),
)
const why = computed(() => (busy.value ? '正在处理，请稍候' : ''))
const confirmWhy = computed(() => why.value || (!approved.value ? '请先确认目标和文档范围' : ''))
const active = (l: Line) =>
  disabled.value &&
  props.library.index?.source === target.value &&
  props.library.index.documents.some((d) => d.remote === l.copy?.remote)
function prompt(op: 'stage' | 'unstage', rows: Line[]) {
  action.value = op
  message.value = ''
  approved.value = false
  pending.value = rows
  open.value = true
}
function reset() {
  paused.value = false
  message.value = ''
  busy.value = false
  open.value = false
  pending.value = []
}
watch(() => [target.value, current.value?.at].join('/'), reset)
async function run(op: 'stage' | 'unstage' | 'inspectIndex', rows: Line[], silent = false) {
  if (busy.value || !rows.length || !current.value) return
  const valid = request.begin(),
    space = team.value.id
  const basis = {
    id: props.library.id,
    team: space,
    at: props.library.at,
    revision: props.library.knowledgeRevision,
    source: target.value,
    sourceAt: current.value.at,
  }
  busy.value = true
  paused.value = false
  message.value = ''
  try {
    for (const [i, row] of rows.entries()) {
      if (!valid()) return
      if (!silent) message.value = '正在处理 ' + (i + 1) + ' / ' + rows.length
      const result = await requestKnowledge<IndexCopy | { removed: true }>({
        op,
        ...basis,
        doc: row.doc,
        v: row.v,
        copy: row.copy?.id,
        copyAt: row.copy?.at,
        confirmed: op !== 'inspectIndex' && approved.value,
      })
      if (!valid()) return
      if ('state' in result && (result.state === 'uncertain' || result.state === 'failed')) {
        message.value = result.reason || '处理未完成，请核对'
        break
      }
      message.value = ''
    }
    if (valid()) {
      open.value = false
      if (!silent && !message.value)
        toast(
          op === 'unstage'
            ? '已清理索引副本'
            : op === 'stage'
              ? '已提交解析，核对完成前仍用原索引'
              : '已核对索引状态',
        )
    }
  } catch (e) {
    if (valid()) {
      paused.value = true
      message.value = (e instanceof Error ? e.message : '暂时无法核对状态') + '。请刷新后再核对。'
      open.value = false
    }
  } finally {
    if (valid()) {
      busy.value = false
      await attempt(() => refresh(space), { background: true })
    }
  }
}
let timer = 0
onMounted(() => {
  timer = window.setInterval(() => {
    if (!document.hidden && !busy.value && !open.value && !paused.value && processing.value.length)
      void run('inspectIndex', processing.value.slice(0, 4), true)
  }, 4000)
})
onBeforeUnmount(() => window.clearInterval(timer))
</script>
<template>
  <section class="web-card stack">
    <div class="row wrap">
      <h3 class="grow">RAGFlow 专用索引</h3>
      <button class="text-btn" @click="go('connections')">管理连接</button>
    </div>
    <p v-if="!options.length" class="hint">
      需要语义检索时，可登记一个专用的空数据集并允许写入。接入已有只读库无需此步骤。
    </p>
    <template v-else>
      <p class="hint">
        只发送已启用文档的文字，不发送原始附件、授权名单或历史版本。核对后可在上方切换检索方式。
      </p>
      <div class="row wrap">
        <select v-model="target" class="auto" aria-label="专用数据集">
          <option v-for="s of options" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
        <span class="hint grow">已核对 {{ ready.length }} / {{ docs.length }} 份</span>
        <Btn
          class="secondary sm"
          :why="why || (!processing.length ? '暂无正在处理的文档' : '')"
          @click="run('inspectIndex', processing)"
          ><RefreshCw />更新进度</Btn
        >
        <Btn
          class="secondary sm"
          :why="
            why ||
            (disabled
              ? '请先切回本地再准备新版本'
              : !waiting.length
                ? '没有待上传的文档，请先添加或启用文档'
                : '')
          "
          @click="prompt('stage', waiting)"
          ><CloudUpload />准备索引{{ waiting.length ? ' · ' + waiting.length : '' }}</Btn
        >
      </div>
      <p v-if="message" role="status" class="info">{{ message }}</p>
      <ul v-if="lines.length" class="copies">
        <li v-for="l in lines" :key="l.doc + l.v" class="row wrap">
          <div class="grow">
            <strong>{{ names.get(l.doc) || '已移除文档' }} · v{{ l.v }}</strong>
            <p class="hint" v-if="l.copy?.reason">{{ l.copy.reason }}</p>
          </div>
          <small v-if="l.old">已过期或未启用</small>
          <small v-else-if="l.copy"
            >{{ l.copy.sourceAt !== current?.at ? '连接已变更，需复核' : status[l.copy.state]
            }}{{
              l.copy.state === 'parsing' && l.copy.progress
                ? ' · ' + Math.round(l.copy.progress * 100) + '%'
                : ''
            }}</small
          >
          <small v-else>尚未发送</small>
          <Btn class="secondary sm" v-if="l.copy && !l.old" :why="why" @click="run('inspectIndex', [l])"
            >核对</Btn
          >
          <Btn
            class="secondary sm"
            v-if="!l.old && (!l.copy || (l.copy.state === 'failed' && l.copy.remote))"
            :why="why || (disabled ? '请先切回本地检索' : '')"
            @click="prompt('stage', [l])"
            >{{ l.copy ? '重试解析' : '上传' }}</Btn
          >
          <Btn
            v-if="l.copy"
            class="text-btn"
            :why="why || (active(l) ? '正在使用该副本，请先切回本地' : '')"
            @click="prompt('unstage', [l])"
            >清理副本</Btn
          >
        </li>
      </ul>
    </template>
    <Modal
      v-if="open"
      :title="action === 'stage' ? '确认建立索引' : '确认清理索引副本'"
      :exit="
        () => {
          if (!busy) open = false
        }
      "
      :width="580"
    >
      <div class="stack">
        <strong>{{ current?.name }} · {{ pending.length }} 份</strong>
        <p class="info warn">
          {{
            action === 'stage'
              ? '文字将离开 Mira，由所选 RAGFlow 数据集保存和解析。请确认该数据集的管理员有权处理这些资料。'
              : '此操作会移除专用数据集中的对应副本，保留 Mira 本地文档和版本。'
          }}
        </p>
        <ul class="copies">
          <li v-for="l in pending" :key="l.doc">{{ names.get(l.doc) || '已移除文档' }} · v{{ l.v }}</li>
        </ul>
        <label class="row"
          ><input type="checkbox" v-model="approved" />我已核对来源、文档版本和处理范围。</label
        >
        <p role="status" v-if="message">{{ message }}</p>
      </div>
      <template #footer>
        <Btn class="secondary" :why="why" @click="open = false">取消</Btn>
        <Btn class="primary" :why="confirmWhy" @click="run(action, pending)">{{
          action === 'stage' ? '确认处理' : '确认清理'
        }}</Btn>
      </template>
    </Modal>
  </section>
</template>
<style scoped>
.copies {
  max-height: 23rem;
  overflow: auto;
  padding: 0;
  margin: 0;
  list-style: none;
}
.copies li {
  padding: 12px 2px;
  border-top: 1px solid var(--line);
  overflow-wrap: anywhere;
}
</style>
