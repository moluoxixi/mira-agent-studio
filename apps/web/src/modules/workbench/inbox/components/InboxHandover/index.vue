<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Download, FileSpreadsheet, Trash2, Upload } from '@lucide/vue'
import {
  handoverFields,
  handoverGaps,
  handoverSample,
  missingCell,
  type Handover,
  type HandoverField,
  type HandoverRow,
} from '@mira/domain/inbox'
import type { ResourceFile } from '@mira/contracts/files'
import { requestInbox } from '../../api'
import { data, state, team } from '../../../../../composables/useSession'
import { dateTime, now } from '../../../../../utils/time'
import { toast, ui } from '../../../../../composables/useUi'
import { csv, excel } from '../../../../../utils/files/download'
import { extractFile } from '../../../../../utils/files/extract'
import Modal from '../../../../../components/Modal/index.vue'

const props = defineProps<{ target: string }>()
const emit = defineEmits<{ close: []; changed: [completed?: boolean] }>()
const item = ref<Handover>(),
  error = ref(''),
  progress = ref(''),
  fileInput = ref<HTMLInputElement>()
const evidence = ref(false),
  gapsOnly = ref(false),
  index = ref(0)
const pageSize = 6
const actor = state.value.me.id,
  org = team.value.id,
  role = state.value.role
const identity = () => data.value?.me.id === actor && data.value.team.id === org && data.value.role === role
let disposed = false
const busy = computed(() => (progress.value ? progress.value + '，请等待完成后再试' : ''))
const fields = computed(() => item.value?.fields || [])
const gaps = computed(() => (item.value ? handoverGaps(item.value) : []))
const missing = computed(() =>
  gaps.value.filter((g) => missingCell(item.value!.rows[g.index].added[g.field])),
)
const invalid = computed(
  () =>
    busy.value || (missing.value.length ? '还有 ' + missing.value.length + ' 处缺项，补齐后可确认结果' : ''),
)
const indices = computed(() =>
  gapsOnly.value ? [...new Set(gaps.value.map((g) => g.index))] : item.value?.rows.map((_, i) => i) || [],
)
const page = computed(() => indices.value.slice(index.value, index.value + pageSize))
const label = computed(() =>
  item.value?.completed ? '交接表结果' : item.value ? '核对交接表' : '整理交接表',
)
const format = (row: HandoverRow, field: HandoverField) => row.added[field] || row.original[field] || '待补充'
const edits = computed(() =>
  gaps.value.map((g) => ({ ...g, value: item.value!.rows[g.index].added[g.field] || '' })),
)
const request = <T,>(op: string, x: Record<string, unknown> = {}) =>
  requestInbox<T>({ team: org, op: 'handover.' + op, ...x }, actor)
function close() {
  if (busy.value) return toast(busy.value)
  if (ui.dirty && !window.confirm('还有未保存的补充内容。放弃这些修改并关闭吗？')) return
  ui.dirty = false
  emit('close')
}
function revoke() {
  item.value = undefined
  ui.dirty = false
  emit('close')
  toast('当前无法验证交接表的访问权限，已关闭内容。请刷新首页后重新打开。', true)
}
async function run(text: string, work: () => Promise<void>) {
  if (disposed || progress.value || !identity()) return
  progress.value = text
  error.value = ''
  try {
    await work()
  } catch (e) {
    if (disposed) return
    const status = (e as { status?: number }).status
    if (!identity() || [401, 403, 404, 409].includes(status || 0)) return revoke()
    error.value = e instanceof Error && status !== 500 ? e.message : '处理失败，请稍后重试'
  } finally {
    progress.value = ''
  }
}
function apply(value: Handover) {
  if (disposed || !identity()) return
  item.value = value
  ui.dirty = false
  if (item.value.completed) {
    gapsOnly.value = false
    evidence.value = true
    index.value = 0
  }
}
const sampleNonce = crypto.randomUUID()
let previous: { key: string; nonce: string } | undefined
async function create(file?: ResourceFile) {
  const next = await request<Handover>('create', {
    nonce: file ? previous!.nonce : sampleNonce,
    ...(file ? { file } : { sample: true }),
  })
  apply(next)
  if (!disposed) emit('changed')
}
function upload() {
  const file = fileInput.value?.files?.[0]
  if (!file) return
  fileInput.value!.value = ''
  void run('正在读取表格', async () => {
    if (!/\.(csv|tsv|xlsx)$/i.test(file.name)) throw Error('请选择 CSV、TSV 或 Excel 工作簿（.xlsx）')
    const key = [file.name, file.size, file.lastModified].join('/')
    if (previous?.key !== key) previous = { key, nonce: crypto.randomUUID() }
    const parsed = await extractFile(file)
    if (!disposed && identity()) await create(parsed)
  })
}
function practice() {
  void run('正在准备示例', () => create())
}
function save(complete = false) {
  const current = item.value
  if (!current) return
  void run('正在保存', async () => {
    const result = await request<Handover>(complete ? 'complete' : 'save', {
      id: current.id,
      rev: current.rev,
      edits: edits.value,
    })
    if (disposed || !identity()) return
    apply(result)
    emit('changed', complete)
    toast(complete ? '结果已保存，可从首页「已办结」打开' : '已保存，稍后可从首页待办继续')
  })
}
function remove() {
  const current = item.value
  if (!current || !window.confirm('删除这张交接表及补充记录？删除后无法恢复。')) return
  void run('正在删除', async () => {
    await request('delete', { id: current.id, rev: current.rev })
    if (!disposed) {
      ui.dirty = false
      item.value = undefined
      emit('close')
    }
  })
}
function download(kind: 'csv' | 'xlsx') {
  const current = item.value
  if (!current) return
  void run('正在复核导出权限', async () => {
    const saved = await request<Handover>('export', { id: current.id, rev: current.rev })
    if (disposed || !identity()) return
    const title = (saved.sample ? '示例' : '') + '交接表-' + saved.id.slice(-5)
    const table = [
      saved.fields.map((f) => handoverFields[f]),
      ...saved.rows.map((row) => saved.fields.map((f) => format(row, f))),
    ]
    if (kind === 'csv') csv(title, table)
    else await excel(title, table)
  })
}
function toggleFilter() {
  index.value = 0
  gapsOnly.value = !gapsOnly.value
}
async function firstMissing() {
  const first = missing.value[0]
  if (!first) return
  index.value = Math.floor(indices.value.indexOf(first.index) / pageSize) * pageSize
  await nextTick()
  if (!disposed) document.getElementById('handover-' + first.index + '-' + first.field)?.focus()
}
// Recheck even while a modal is open and the normal workspace sync is paused.
async function verify() {
  const current = item.value
  if (!current || disposed || progress.value || document.hidden) return
  try {
    const latest = await request<Pick<Handover, 'rev'>>('verify', { id: current.id })
    if (!disposed && item.value === current && !progress.value && (!identity() || latest.rev !== current.rev))
      revoke()
  } catch {
    if (!disposed && item.value === current && !progress.value) revoke()
  }
}
watch(now, verify)
onMounted(() => {
  if (props.target === 'sample') practice()
  else if (props.target !== 'new')
    void run('正在读取交接表', async () => apply(await request<Handover>('get', { id: props.target })))
  document.addEventListener('visibilitychange', verify)
})
onBeforeUnmount(() => {
  disposed = true
  ui.dirty = false
  document.removeEventListener('visibilitychange', verify)
})
</script>
<template>
  <Modal :title="label" :exit="close" :width="720">
    <div class="sheet stack">
      <p v-if="error" role="alert" class="info warn">{{ error }}</p>
      <p v-if="progress" role="status" class="hint">{{ progress }}…</p>
      <template v-if="!item">
        <p>
          上传带表头的 CSV、TSV 或
          Excel（.xlsx）。识别事项、负责人、时间和可选的复核人，其余列不保留。每次最多 1,000 条、10 万字。
        </p>
        <input
          hidden
          ref="fileInput"
          type="file"
          accept=".csv,.tsv,.xlsx"
          aria-label="选择交接表"
          @change="upload"
        />
        <div class="upload stack">
          <FileSpreadsheet :size="32" />
          <strong>按行整理，空白处由你补充</strong>
          <Btn class="primary" :why="busy" @click="fileInput?.click()"><Upload :size="16" />选择交接表</Btn>
          <div class="row wrap">
            <button class="text-btn" @click="csv('交接表示例', handoverSample)">下载示例表</button>
            <Btn class="text-btn" :why="busy" @click="practice">用示例练习</Btn>
          </div>
        </div>
        <p class="hint">
          选择文件后会上传提取的表格文字。仅本人可在当前团队查看，保存 30
          天，可提前删除。本站直接整理，不调用模型或外部工具。请勿上传凭据。导出时记录操作人、时间和条数，不记录文件名或表格内容。
        </p>
      </template>
      <template v-else>
        <div class="stack small">
          <strong
            >{{ item.sample ? '示例练习 · ' : '' }}{{ item.name }} · {{ item.rows.length }} 条事项</strong
          >
          <p v-if="item.completed" class="info">
            已确认，可导出交接表。下次打开首页，在「已办结」查找编号 {{ item.id.slice(-5) }}。
          </p>
          <p v-else-if="missing.length">
            还需补充 {{ missing.length }} 处。只修改缺项，原表数据会保留。<button
              class="text-btn"
              @click="firstMissing"
            >
              定位第一处
            </button>
          </p>
          <p v-else>已补齐全部字段。请查看原表依据，确认无误后保存结果。</p>
          <div class="row wrap">
            <button class="text-btn" @click="evidence = !evidence" :aria-pressed="evidence">
              {{ evidence ? '收起依据' : '查看依据' }}
            </button>
            <button v-if="gaps.length && !item.completed" class="text-btn" @click="toggleFilter">
              {{ gapsOnly ? '显示全部' : '只看原表缺项' }}
            </button>
            <span class="hint push">保留至 {{ dateTime(item.expires) }}</span>
          </div>
        </div>
        <div v-for="i in page" :key="i" class="record">
          <div class="position">
            第 {{ i + 1 }} 条<span>表 {{ item.rows[i].sheet }} · 第 {{ item.rows[i].line }} 行</span>
          </div>
          <div class="cells">
            <label v-for="f in fields" :key="f" :class="{ amended: missingCell(item.rows[i].original[f]) }">
              <span>{{ handoverFields[f] }}</span>
              <input
                v-if="!item.completed && missingCell(item.rows[i].original[f])"
                v-model="item.rows[i].added[f]"
                :id="'handover-' + i + '-' + f"
                :readonly="!!busy"
                :title="busy"
                maxlength="500"
                :placeholder="'补充' + handoverFields[f]"
                :aria-label="'第' + (i + 1) + '条' + handoverFields[f]"
                @input="ui.dirty = true"
              />
              <strong v-else>{{ format(item.rows[i], f) }}</strong>
              <small v-if="evidence"
                >原表 · {{ item.rows[i].original[f] || '空白'
                }}<template v-if="item.rows[i].added[f]"> → 本人补充</template></small
              >
            </label>
          </div>
        </div>
        <div class="row wrap" v-if="indices.length > pageSize">
          <Btn
            class="secondary sm"
            :why="index === 0 ? '已在第一页，翻到后面才能返回上一页' : ''"
            @click="index -= pageSize"
            >上一页</Btn
          >
          <small>{{ index + 1 }}–{{ index + page.length }} / {{ indices.length }}</small>
          <Btn
            class="secondary sm"
            :why="index + pageSize >= indices.length ? '已在最后一页，返回前一页后可继续翻页' : ''"
            @click="index += pageSize"
            >下一页</Btn
          >
        </div>
      </template>
    </div>
    <template #footer>
      <div class="row wrap footer">
        <Btn v-if="item" class="ico danger-text" tip="删除交接表" :why="busy" @click="remove"><Trash2 /></Btn>
        <div class="grow" />
        <button v-if="!item" class="secondary" @click="close">关闭</button>
        <template v-else-if="item.completed">
          <Btn class="secondary" :why="busy" @click="download('csv')">导出 CSV</Btn>
          <Btn class="primary" :why="busy" @click="download('xlsx')"><Download :size="15" />导出 Excel</Btn>
        </template>
        <template v-else>
          <Btn
            class="secondary"
            :why="busy || (!ui.dirty ? '当前内容已保存，修改缺项后可再次保存' : '')"
            @click="save()"
            >保存进度</Btn
          >
          <Btn class="primary" :why="invalid" @click="save(true)">确认结果</Btn>
        </template>
      </div>
    </template>
  </Modal>
</template>
<style scoped>
.sheet {
  overflow-wrap: anywhere;
}
.upload {
  align-items: center;
  border-radius: 12px;
  border: 1px dashed #b5abfa;
  padding: 30px 16px;
  text-align: center;
  background: #f8f7ff;
}
.upload > svg,
.amended > span {
  color: var(--dark);
}
.upload > .row {
  justify-content: center;
  gap: 18px;
}
.record {
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  min-width: 0;
}
.position {
  font-size: 12px;
  color: var(--text);
  font-weight: 600;
}
.position span {
  margin-left: 12px;
  color: var(--soft);
  font-weight: 400;
}
.cells {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(130px, 100%), 1fr));
  gap: 12px;
  margin-top: 12px;
}
.cells label {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  font-size: 12px;
  color: var(--text);
}
.cells strong,
.cells input {
  font-size: 14px;
  color: var(--ink);
  font-weight: 500;
  white-space: pre-wrap;
  max-width: 100%;
}
.cells small {
  white-space: pre-wrap;
  max-width: 100%;
  font-size: 12px;
}
.footer {
  width: 100%;
  gap: 8px;
}
@media (max-width: 520px) {
  .record {
    padding: 12px;
  }
  .cells {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px 10px;
  }
  .cells label:first-child {
    grid-column: 1/-1;
  }
  .cells input {
    font-size: 16px;
    padding-inline: 7px;
  }
  .footer {
    gap: 5px;
  }
  .footer :deep(.primary),
  .footer :deep(.secondary) {
    padding-inline: 8px;
  }
}
</style>
