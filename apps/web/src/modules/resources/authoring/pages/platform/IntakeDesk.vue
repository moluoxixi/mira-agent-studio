<script setup lang="ts">
import { NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import FilePicker from '../../../../../components/FilePicker/index.vue'
import { computed, onMounted, ref } from 'vue'
import { Check, Plus, RefreshCw, Upload } from '@lucide/vue'
import type { AgentPath } from '@mira/contracts/platform'
import { can, PlatformError } from '../../../../../utils/request/platform'
import { go } from '../../../../../router/navigation'
import { availableAgents } from '../../../../workbench/agent/public'
import { uploadJobFile } from '../../../../workbench/tasks/public'
import { useResourceAction } from '../../composables/useResourceAction'
import { useExpiration } from '../../composables/useExpiration'
import ResourceNotice from '../../components/ResourceNotice/index.vue'
import { prepareBatch, positions, splitSelection, type Intake, type SourceFile } from '../../manifest'
import {
  confirmIntake,
  createIntake,
  inspectIntake,
  inspectUpload,
  listIntakes,
  uploadBatch,
} from '../../client'

const rows = ref<Intake[]>([])
const agents = ref<AgentPath[]>([])
const selected = ref('')
const basis = ref('')
const instructions = ref('')
const current = computed(() => rows.value.find((row) => row.intakeId === selected.value))
const agent = computed(() => agents.value.find((a) => a.basisId === basis.value))
const staged = ref<File[]>([])
const deferred = ref(12)
const selection = computed(() => splitSelection(staged.value, deferred.value))
const progress = ref('')
const picker = ref(0)
const checked = ref('')
const op = useResourceAction(() => !!instructions.value.trim() || !!staged.value.length)
const expired = useExpiration(() => [current.value?.expiresAt, agent.value?.expiresMs])
const expiry = computed(
  () =>
    current.value && !current.value.jobId && expired(current.value.expiresAt) && '清单已过期，请重新创建清单',
)
const intakeStates = { preparing: '待补件', ready: '待确认', confirmed: '已提交' }
const size = (bytes: number) => (bytes < 1024 ? bytes + ' 字节' : (bytes / 1024).toFixed(1) + ' KiB')
const title = (intake: Intake) =>
  agents.value.find((a) => a.basisId === intake.basisId)?.title ?? intake.agentId
const createReason = computed(
  () =>
    op.reason ||
    (!agent.value && '请先选择已授权接收文件的助手') ||
    (agent.value && expired(agent.value.expiresMs) && '助手授权已到期，请刷新后选择有效授权') ||
    (!instructions.value.trim() && '请说明助手收齐原件后需要完成的任务'),
)
const uploadReason = computed(
  () =>
    op.reason ||
    expiry.value ||
    (!staged.value.length && '请先选择原件') ||
    (staged.value.length > (current.value?.missing.length ?? 0) && '文件超过剩余位置，请减少份数'),
)
const confirmReason = computed(
  () =>
    op.reason ||
    expiry.value ||
    (!can('jobs.read') && '请先申请任务查看权限，以便核对全部原件') ||
    (!can('models.use') && '请先申请模型使用权限，才能整理原件') ||
    (current.value?.state !== 'ready' && '请先补齐全部 13 份原件') ||
    (checked.value !== current.value?.manifestDigest && '请先核对本版清单，再确认提交'),
)
function clearBatch() {
  staged.value = []
  picker.value++
}
function reset() {
  instructions.value = ''
  clearBatch()
  checked.value = ''
  progress.value = ''
}
function checkFailure(error: unknown): never {
  checked.value = ''
  if (
    error instanceof PlatformError &&
    ([401, 403, 404].includes(error.status) ||
      ['NO_ROUTE', 'INTAKE_EXPIRED', 'INTAKE_SOURCE_CHANGED', 'STALE_SCOPE'].includes(error.code))
  ) {
    reset()
    rows.value = []
    agents.value = []
    selected.value = basis.value = ''
  }
  throw error
}
function select(id: string) {
  if (!op.discard()) return
  reset()
  selected.value = id
  op.error = op.success = ''
}
function refresh() {
  if (!op.discard()) return
  reset()
  return op.run(async () => {
    const prior = selected.value
    rows.value = []
    agents.value = []
    rows.value = await listIntakes()
    selected.value = rows.value.find((r) => r.intakeId === prior)?.intakeId ?? rows.value[0]?.intakeId ?? ''
    if (can('agents.available')) {
      const paths = await availableAgents()
      agents.value = paths.filter((a) => a.fields.includes('files'))
      basis.value = agents.value.length === 1 ? agents.value[0].basisId : ''
    }
  })
}
function update(row: Intake) {
  reset()
  rows.value = [row, ...rows.value.filter((x) => x.intakeId !== row.intakeId)]
  selected.value = row.intakeId
}
function create() {
  if (createReason.value || !agent.value) return
  const target = agent.value,
    text = instructions.value.trim()
  return op.submit(async ({ requestId, lookupOnly }) => {
    try {
      update(await createIntake(requestId, target, text, lookupOnly))
    } catch (error) {
      if (error instanceof PlatformError && error.code === 'CONTEXT_LIMIT')
        throw Error('当前模型没有足够空间接收 13 份原件，请精简要求或选择能接收更多内容的助手。')
      throw error
    }
  }, '清单已建立，收齐原件并确认前不会生成任务。')
}
function filesChanged(event: Event) {
  if (op.reason) return
  const files = Array.from((event.target as HTMLInputElement).files ?? [])
  op.error = op.success = ''
  if (files.length > (current.value?.missing.length ?? 0)) {
    clearBatch()
    op.error = '文件超过剩余位置，请重新选择需要补入的原件'
    return
  }
  deferred.value = 12
  staged.value = files
}
function upload() {
  if (!current.value || uploadReason.value) return
  const row = current.value,
    { batch: files, later } = selection.value
  const received: SourceFile[] = []
  let batch: Awaited<ReturnType<typeof prepareBatch>> | undefined
  let sendingBatch = false
  return op.submit(
    async ({ requestId: key, lookupOnly }) => {
      progress.value = '正在核对本批原件'
      try {
        if (lookupOnly && sendingBatch) {
          const saved = await inspectIntake(row)
          if (saved.revision === row.revision) throw new PlatformError(409, 'DELIVERY_UNKNOWN')
          update(saved)
          if (
            received.length !== files.length ||
            received.some(
              (file) =>
                !saved.items.some(
                  (item) =>
                    item.position === file.position &&
                    item.fileId === file.fileId &&
                    item.digest === file.digest,
                ),
            )
          )
            throw Error('清单已在别处更新，请核对现有原件后再补件')
          if (saved.count === 12) staged.value = later
          return
        }
        batch ??= await prepareBatch(row, files)
        let recover = !!lookupOnly
        for (const entry of batch.slice(received.length)) {
          op.guard()
          if (expired(row.expiresAt)) throw Error('清单已过期，请重新创建清单')
          progress.value = '上传第 ' + (received.length + 1) + ' 份，共 ' + batch.length + ' 份'
          const uploadId = key + '-' + entry.position
          const fileId = recover
            ? await inspectUpload(row.intakeId, uploadId, entry.digest)
            : await uploadJobFile(entry.file, uploadId, entry.digest)
          received.push({ position: entry.position, digest: entry.digest, fileId })
          recover = false
        }
        op.guard()
        sendingBatch = true
        update(await uploadBatch(key, row, received))
        if (current.value?.count === 12) staged.value = later
      } catch (error) {
        if (error instanceof PlatformError && error.code === 'CONTEXT_LIMIT')
          throw Error(
            '本批文本超过清单字符数或模型字节数上限，未入册。请精简内容或缩短文件名，之前的原件已保留。',
          )
        if (error instanceof PlatformError && error.code === 'TEXT_REQUIRED')
          throw Error('本批含无法读取的原件，未入册。请换用含可提取文本的文件，之前的原件已保留。')
        checkFailure(error)
      } finally {
        progress.value = ''
      }
    },
    later.length ? '已保存 12/13，还差 1 份。请确认后继续上传第 13 份。' : '本批原件已入册',
  )
}
function inspect() {
  const prior = current.value
  if (!prior || staged.value.length || op.reason) return
  return op.run(async () => {
    const row = await inspectIntake(prior).catch(checkFailure)
    update(row)
    if (row.state === 'ready') checked.value = row.manifestDigest
  }, '已核对原件、授权和文件摘要')
}
function confirm() {
  const row = current.value
  if (!row || confirmReason.value) return
  return op.submit(async ({ requestId, lookupOnly }) => {
    const saved = await (lookupOnly ? inspectIntake(row) : confirmIntake(requestId, row)).catch(checkFailure)
    if (!saved.jobId || saved.manifestDigest !== row.manifestDigest)
      throw new PlatformError(409, 'DELIVERY_UNKNOWN')
    update(saved)
  }, '清单已冻结并提交任务')
}
onMounted(refresh)
</script>
<template>
  <ResourceNotice :op="op" :retry-label="staged.length ? '按原号核对后继续本批上传' : undefined" />
  <div class="intakes">
    <section class="p-panel p-stack">
      <div class="p-row p-between">
        <h2>我的清单</h2>
        <div class="p-row">
          <Btn :why="op.reason" aria-label="刷新清单" @click="refresh"
            ><RefreshCw :size="16" aria-hidden="true"
          /></Btn>
          <Btn v-if="can('intakes.create')" :why="op.reason" @click="select('')"
            ><Plus :size="15" aria-hidden="true" />新建</Btn
          >
        </div>
      </div>
      <p v-if="!rows.length && !op.busy" class="p-muted">还没有清单。先选择助手并写下任务要求。</p>
      <Btn
        text
        v-for="row in rows"
        :key="row.intakeId"
        :aria-pressed="selected === row.intakeId"
        :why="op.reason"
        class="entry"
        @click="select(row.intakeId)"
      >
        <strong>{{ title(row) }} · 版本 {{ row.version }}</strong>
        <span>{{ intakeStates[row.state] }} · 已收 {{ row.count }} / 13</span>
        <small>{{ row.intakeId.slice(-8) }}</small>
      </Btn>
    </section>
    <section v-if="current" class="p-panel p-stack">
      <div class="p-row p-between">
        <div>
          <h2>{{ title(current) }} · 版本 {{ current.version }}</h2>
          <p class="p-muted">
            {{ expiry || intakeStates[current.state]
            }}<template v-if="!expiry && !current.jobId">
              · 请在 {{ new Date(current.expiresAt).toLocaleString('zh-CN') }} 前确认</template
            >
          </p>
        </div>
        <strong class="total">{{ current.count }} <small>/ 13 份</small></strong>
      </div>
      <ol class="slots" aria-label="13 份原件收集情况">
        <li v-for="n in positions" :key="n" :class="{ filled: !current.missing.includes(n) }">
          <span class="slot-number">{{ n }}</span>
          <span v-if="current.missing.includes(n)">待补</span
          ><span v-else><Check :size="14" aria-hidden="true" />已收</span>
        </li>
      </ol>
      <p v-if="current.count === 12 && current.missing[0] === 13" class="p-muted">
        已保存 12/13，还差 1 份。请继续上传第 13 份。
      </p>
      <p v-if="current.count === 13" class="p-success">第 1 批 12/12 · 第 2 批 1/1 · 已保存 13/13</p>
      <form
        v-if="!expiry && current.state === 'preparing' && can('intakes.upload') && can('jobs.upload')"
        class="p-stack upload"
        @submit.prevent="upload"
      >
        <label class="p-field"
          >按顺序补入空位
          <FilePicker
            :why="op.reason"
            :key="picker"
            multiple
            accept=".txt,.md,.csv,.tsv,.json,.log,.xlsx,.docx,.pdf"
            @change="filesChanged"
            >选择原件</FilePicker
          >
        </label>
        <span class="p-muted"
          >每批最多 12 份。一次选择 13 份时，先传 12 份，再单独确认第 13 份。每份不超过 10 MiB 且文本不超过 10
          万字符。支持 TXT、MD、CSV、TSV、JSON、LOG、PDF、XLSX 和 DOCX。</span
        >
        <span class="p-muted"
          >合计上限 12 万字符，还可用
          {{ current.contextRemaining.toLocaleString('zh-CN') }}
          个字符。当前模型还可接收 {{ current.modelRemainingBytes.toLocaleString('zh-CN') }} 个 UTF-8
          字节。文件名和分隔符也计入，文档按提取后的文本核对。</span
        >
        <label v-if="selection.later.length" class="p-field"
          >留到第 2 批的原件
          <Btn v-if="op.reason" :why="op.reason">{{ selection.later[0].name }}</Btn>
          <BaseSelect
            v-else
            v-model:value="deferred"
            :options="
              staged.map((file, i) => ({
                value: i,
                label: i + 1 + '. ' + file.name + ' · ' + size(file.size),
              }))
            "
          />
        </label>
        <ol v-if="staged.length" :start="current.missing[0]">
          <li v-for="(f, i) in selection.batch" :key="i">{{ f.name }} · {{ size(f.size) }}</li>
        </ol>
        <p v-if="selection.later.length">第 2 批 · {{ selection.later[0].name }} · 待确认</p>
        <div class="p-actions">
          <span role="status">{{ progress }}</span><Btn
            v-if="staged.length"
            :why="op.reason"
            @click="clearBatch"
            >清空本批</Btn
          ><Btn type="primary" attr-type="submit" :why="uploadReason"
            ><Upload :size="15" aria-hidden="true" />{{
              selection.later.length
                ? '上传第 1 批 12 份'
                : current.count === 12 && current.missing[0] === 13
                  ? '继续上传第 13 份'
                  : '上传本批' + (staged.length ? ' ' + staged.length + ' 份' : '')
            }}</Btn
          >
        </div>
      </form>
      <p v-else-if="!expiry && current.state === 'preparing'" class="p-muted">
        请联系管理员开通原件上传和清单补件权限。
      </p>
      <details v-for="file of current.items" :key="file.position">
        <summary>{{ file.position }}. {{ file.name }} · {{ size(file.size) }}</summary>
        <div>
          原件编号 {{ file.fileId }}<br />格式 {{ file.mediaType }}<br />SHA-256
          <code>{{ file.digest }}</code>
        </div>
      </details>
      <details>
        <summary>清单编号与摘要</summary>
        <p>{{ current.intakeId }} · 修订 {{ current.revision }}</p>
        <code>{{ current.manifestDigest }}</code>
      </details>
      <div class="p-actions">
        <Btn
          v-if="can('intakes.check')"
          :why="op.reason || expiry || (!!staged.length && '请先上传或清空本批原件')"
          @click="inspect"
          >核对清单</Btn
        >
        <Btn v-if="current.jobId && can('jobs.read')" type="primary" @click="go('tasks/' + current.jobId)"
          >查看任务</Btn
        >
        <Btn
          v-else-if="!current.jobId && can('intakes.confirm') && can('jobs.submit')"
          type="primary"
          :why="confirmReason"
          @click="confirm"
          >确认并提交任务</Btn
        >
      </div>
    </section>
    <form v-else-if="can('intakes.create')" class="p-panel p-stack" @submit.prevent="create">
      <h2>新建材料清单</h2>
      <label class="p-field"
        >处理助手
        <Btn v-if="op.reason" :why="op.reason">
          {{ agent ? agent.title + ' · 版本 ' + agent.version + ' · ' + agent.target : '选择处理助手' }}
        </Btn>
        <BaseSelect
          v-else
          v-model:value="basis"
          required
          :options="[
            { value: '', label: '选择能接收文件的助手' },
            ...agents.map((a) => ({
              value: a.basisId,
              label: a.title + ' · 版本 ' + a.version + ' · ' + a.target,
            })),
          ]"
      /></label>
      <p v-if="!agents.length && !op.busy" class="p-muted">
        当前空间没有获准接收文件的助手。请管理员为所需版本开放文件授权。
      </p>
      <label class="p-field"
        >任务要求<NInput
          type="textarea"
          v-model:value="instructions"
          :readonly="!!op.reason"
          :rows="6"
          maxlength="32000"
          placeholder="收齐原件后，需要助手核对哪些内容？"
          :input-props="{ required: true }"
        />
      </label>
      <p class="p-muted">建立清单后，请在 24 小时内收齐 13 份原件，每批最多 12 份。确认前不会创建任务。</p>
      <div class="p-actions"><Btn attr-type="submit" type="primary" :why="createReason">建立清单</Btn></div>
    </form>
  </div>
</template>
<style scoped>
.intakes {
  display: grid;
  grid-template-columns: minmax(235px, 27%) minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}
:deep(.entry) {
  display: grid;
  text-align: left;
  justify-content: start;
  height: auto;
  gap: 3px;
  padding: 12px 14px;
  white-space: normal;
  overflow-wrap: anywhere;
  background: var(--muted);
}
:deep(.entry[aria-pressed='true']) {
  color: var(--dark);
  background: var(--lav);
}
.entry span,
.entry small {
  font-weight: 400;
}
.slots {
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(49px, 1fr));
  gap: 6px;
}
.slots li {
  display: grid;
  gap: 3px;
  text-align: center;
  border: 1px dashed var(--line);
  border-radius: 8px;
  color: var(--text);
  padding: 8px 0;
  font-size: 12px;
}
.slots span {
  display: flex;
  align-items: center;
  justify-content: center;
}
.slots .filled {
  color: var(--dark);
  background: var(--lav);
  border-style: solid;
  border-color: var(--lav);
}
.slot-number,
.total {
  font:
    600 17px ui-monospace,
    Menlo,
    monospace;
}
.total {
  font-size: 30px;
  color: var(--purple);
}
.total small {
  font-size: 14px;
  font-weight: 500;
  color: var(--text);
}
.upload {
  border-radius: 12px;
  background: var(--muted);
  padding: 16px;
}
details {
  padding: 9px 0;
  border-bottom: 1px solid var(--line);
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
}
@media (max-width: 850px) {
  .intakes {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
