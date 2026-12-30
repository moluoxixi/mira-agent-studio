<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, reactive, ref } from 'vue'
import { Check, CirclePlus, Cpu, Plug, RefreshCw, ShieldCheck } from '@lucide/vue'
import { ui } from '../../../../../composables/useUi.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { can, principal } from '../../../../../utils/request/platform.ts'
import { go, leave } from '../../../../../router/navigation.ts'
import { listConnections, purposes, type Connection } from '../../../connections/public.ts'
import { yuan } from '../../../../management/usage/public.ts'
import { changeModel, checkModel, listModels, modelImpact } from '../../client.ts'
import {
  sameVersion,
  latestRun,
  evidence,
  draftIssue,
  type ModelCatalog,
  type ModelVersion,
} from '../../readiness.ts'

type Task = 'probe' | 'impact' | 'disable' | 'publish' | 'enable' | 'setDefault' | 'draft'
const labels: Record<Task, string> = {
  probe: '试连模型',
  impact: '查看影响',
  disable: '停用版本',
  publish: '发布版本',
  enable: '启用模型',
  setDefault: '设为默认',
  draft: '保存草稿',
}
const states: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  enabled: '已启用',
  disabled: '已停用',
  verified: '试连通过',
  failed: '试连失败',
  pending: '结果待核对',
  unknown: '结果待核对',
  rejected: '授权变更，结果已拒收',
  sent: '已发送',
  done: '已完成',
}
const { busy, error, run, success } = useOperation()
const wait = computed(() => (busy.value ? '正在核对模型状态，完成后可继续' : ''))
const data = ref<ModelCatalog>({ items: [], runs: [], settingsRevision: 0, defaultModel: null })
const connections = ref<Connection[]>([])
const selected = ref<ModelVersion>()
const task = ref<Task>()
const issue = ref('')
const result = ref('')
const impact = ref<Awaited<ReturnType<typeof modelImpact>>>()
const affected = computed(() => impact.value?.dependencies)
const proof = computed(() => (selected.value ? evidence(selected.value, data.value.runs) : undefined))
const recent = computed(() => (selected.value ? latestRun(selected.value, data.value.runs) : undefined))
const draft = reactive({ id: '', model: '', connection: '', contextLimit: 8192, maxOutput: 256 })
const locked = ref(false)
const versionKey = (row: Connection) => row.id + '@' + row.version
const connection = computed(() => connections.value.find((c) => versionKey(c) === draft.connection))
const validation = computed(
  () =>
    wait.value ||
    (locked.value && '上次提交结果未确认，请先刷新核对') ||
    draftIssue(draft.id, draft.model, draft.contextLimit, draft.maxOutput) ||
    (!connection.value && '请选择已登记且可用的模型连接'),
)
const revision = computed(() =>
  Math.max(0, ...data.value.items.filter((r) => r.id === draft.id).map((r) => r.version)),
)
const currentDefault = (row: ModelVersion) => sameVersion(row, data.value.defaultModel)
function cancel() {
  ui.dirty = false
  task.value = undefined
  impact.value = undefined
}
function reset() {
  cancel()
  success.value = ''
  error.value = ''
  result.value = ''
  issue.value = ''
}
function choose(row: ModelVersion) {
  if (!leave()) return
  reset()
  selected.value = row
}
async function load(wanted = selected.value) {
  const loaded = await listModels()
  data.value = loaded
  selected.value =
    loaded.items.find((row) => sameVersion(row, wanted)) ??
    loaded.items.find(currentDefault) ??
    loaded.items[0]
  locked.value = false
}
async function refresh() {
  if (!leave()) return
  reset()
  await run(async () => {
    await load()
    if (can('connections.list')) {
      const rows = await listConnections()
      connections.value = rows.items.filter(
        (row) => row.state === 'active' && ['local', 'openai'].includes(row.kind),
      )
    }
  })
}
function start(row?: ModelVersion) {
  if (!leave() || busy.value) return
  reset()
  draft.id = row?.id ?? ''
  draft.model = row?.model ?? ''
  draft.connection = row ? row.connectionId + '@' + row.connectionRevision : ''
  draft.contextLimit = row?.contextLimit ?? 8192
  draft.maxOutput = row?.maxOutput ?? 256
  task.value = 'draft'
}
function begin(next: Task) {
  if (!selected.value || !leave() || busy.value) return
  reset()
  task.value = next
  if ((next === 'impact' || next === 'disable') && can('models.impact')) {
    const item = selected.value
    void run(async () => {
      impact.value = await modelImpact(item)
    })
  }
}
function check() {
  const row = selected.value
  if (!row) return
  reset()
  void run(
    async () => {
      await checkModel(row)
    },
    row.id + ' 第 ' + row.version + ' 版静态检查通过，本次未发出模型请求。',
  )
}
function save() {
  if (!connection.value || validation.value) return
  const body = {
    id: draft.id,
    expectedRevision: revision.value,
    connectionId: connection.value.id,
    connectionRevision: connection.value.version,
    model: draft.model,
    maxOutput: draft.maxOutput,
    contextLimit: draft.contextLimit,
  }
  void run(async () => {
    locked.value = true
    const saved = await changeModel('draft', body)
    cancel()
    await load({ ...body, version: saved.version, state: 'draft' })
  }, '已创建新草稿，请核对后试连。')
}
function execute() {
  const op = task.value,
    item = selected.value
  if (!item || !op || op === 'impact' || op === 'draft' || locked.value || (op === 'publish' && !proof.value))
    return
  const input = {
    id: item.id,
    expectedRevision: item.version,
    ...(op === 'publish' ? { runId: proof.value!.runId } : {}),
    ...(op === 'setDefault' ? { settingsRevision: data.value.settingsRevision } : {}),
  }
  void run(async () => {
    locked.value = true
    const value = await changeModel(op, input)
    cancel()
    if (op === 'probe') {
      if (value.state === 'verified') result.value = '试连通过。发布时会重新核对连接版本、授权和试连记录。'
      else
        issue.value =
          value.state === 'unknown'
            ? '试连结果待核对。请刷新查询原记录，避免重复发出付费请求。'
            : '试连未通过，请检查连接与试连授权。'
    } else result.value = labels[op] + '已完成。'
    await load(item)
  })
}
onMounted(refresh)
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>模型</h1>
        <p>选择连接，核对模型能力，再按版本发布。</p>
      </div>
      <div class="p-row">
        <Btn :why="wait" @click="refresh"><RefreshCw />刷新</Btn>
        <Btn v-if="can('connections.list')" @click="go('connections')"><Plug />系统连接</Btn>
        <Btn
          v-if="can('models.draft')"
          type="primary"
          :why="wait || (!connections.length && '请先登记一个可用的模型连接，或向管理员申请连接查看权限')"
          @click="start()"
          ><CirclePlus />新建模型</Btn
        >
      </div>
    </header>
    <p v-if="error || issue" class="p-error" role="alert">
      {{ error || issue }} <template v-if="locked">请先刷新核对结果。</template>
    </p>
    <p v-if="success || result" class="p-success" role="status">{{ success || result }}</p>
    <div class="board">
      <section class="p-panel p-stack">
        <h2>模型版本</h2>
        <p v-if="!data.items.length && !error" class="p-muted">
          {{ busy ? '正在读取模型…' : '尚未创建模型。请先在系统连接中登记服务并授予当前空间试连权限。' }}
        </p>
        <Btn
          text
          v-for="row in data.items"
          :key="row.id + '-' + row.version"
          class="choice"
          :why="wait"
          :aria-pressed="sameVersion(row, selected) && task !== 'draft'"
          @click="choose(row)"
        >
          <span
            ><strong>{{ row.id }}</strong
            ><small>第 {{ row.version }} 版 · {{ states[row.state] }}</small></span
          ><span v-if="currentDefault(row)" class="p-badge">默认</span>
        </Btn>
      </section>
      <div class="p-stack">
        <section v-if="task === 'draft'" class="p-panel p-stack" @input="ui.dirty = true">
          <h2>新建模型草稿</h2>
          <div class="p-form">
            <label class="p-field"
              >模型编号<TrimInput v-model="draft.id" maxlength="96" placeholder="工作空间内可识别的编号"
            /></label>
            <label class="p-field"
              >供应商模型标识<TrimInput
                v-model="draft.model"
                maxlength="128"
                placeholder="填写服务提供的模型标识"
            /></label>
          </div>
          <label class="p-field"
            >连接与版本<BaseSelect
              v-model:value="draft.connection"
              @update:value="ui.dirty = true"
              :options="[
                { value: '', label: '选择已登记连接' },
                ...connections.map((c) => ({
                  value: versionKey(c),
                  label:
                    c.id +
                    ' · 第 ' +
                    c.version +
                    ' 版 · ' +
                    (c.kind === 'local' ? '本地模型' : 'OpenAI 兼容'),
                })),
              ]"
          /></label>
          <div class="p-form">
            <label class="p-field"
              >上下文长度（词元）<BaseNumber :min="128" :max="1048576" v-model="draft.contextLimit"
            /></label>
            <label class="p-field"
              >输出上限（词元）<BaseNumber :min="1" :max="32768" v-model="draft.maxOutput"
            /></label>
          </div>
          <p class="p-muted">将创建第 {{ revision + 1 }} 版，既有模型和默认选择保持不变。</p>
          <div class="p-actions">
            <Btn :why="wait" @click="cancel">取消</Btn
            ><Btn type="primary" :why="validation" @click="save">保存草稿</Btn>
          </div>
        </section>
        <template v-else-if="selected">
          <section class="p-panel p-stack">
            <div class="p-between">
              <h2 class="p-row">
                <Cpu class="mark" />{{ selected.model
                }}<span class="p-badge">{{ states[selected.state] }}</span>
              </h2>
              <Btn
                v-if="can('models.draft')"
                :why="wait || (!connections.length && '请先登记有效的模型连接')"
                @click="start(selected)"
                >基于此版新建</Btn
              >
            </div>
            <dl class="p-form">
              <div>
                <dt>连接</dt>
                <dd>{{ selected.connectionId }} · 第 {{ selected.connectionRevision }} 版</dd>
              </div>
              <div>
                <dt>上下文长度</dt>
                <dd>{{ selected.contextLimit.toLocaleString() }}</dd>
              </div>
              <div>
                <dt>输出上限</dt>
                <dd>{{ selected.maxOutput.toLocaleString() }}</dd>
              </div>
            </dl>
            <div class="p-row">
              <Btn v-if="can('models.check')" :why="wait" @click="check"><Check />静态检查</Btn>
              <Btn v-if="can('models.impact')" :why="wait" @click="begin('impact')">查看影响</Btn>
              <Btn
                v-if="selected.state !== 'disabled' && can('models.disable')"
                type="error"
                ghost
                :why="wait"
                @click="begin('disable')"
                >停用</Btn
              >
            </div>
          </section>
          <section class="p-panel p-stack">
            <h2 class="p-row"><ShieldCheck class="mark" />试连与发布</h2>
            <template v-if="recent">
              <p>
                {{ states[recent.state] ?? '待核对' }} ·
                {{ new Date(recent.createdMs).toLocaleString('zh-CN') }}
              </p>
              <p class="p-muted">记录号 {{ recent.runId }}</p>
            </template>
            <p v-else class="p-muted">此版本暂无近期试连记录。发布前需用当前工作空间完成一次真实试连。</p>
            <div v-if="!task && !locked" class="p-row">
              <template v-if="selected.state === 'draft'">
                <Btn
                  v-if="can('models.probe')"
                  :why="
                    wait ||
                    (!principal?.space && '切换到业务空间后可试连') ||
                    (recent &&
                      ['unknown', 'pending'].includes(recent.state) &&
                      '仍有试连结果待核对，请先刷新确认')
                  "
                  @click="begin('probe')"
                  >试连模型</Btn
                >
                <Btn
                  v-if="can('models.publish')"
                  type="primary"
                  :why="
                    wait ||
                    (!proof && '请先通过此版本的试连') ||
                    (!principal?.space && '请切回试连所在的业务空间')
                  "
                  @click="begin('publish')"
                  >发布版本</Btn
                >
              </template>
              <Btn
                v-if="can('models.enable') && selected.state === 'published'"
                type="primary"
                :why="wait"
                @click="begin('enable')"
                >启用模型</Btn
              >
              <Btn
                v-if="can('models.setDefault') && selected.state === 'enabled' && !currentDefault(selected)"
                type="primary"
                :why="wait"
                @click="begin('setDefault')"
                >设为默认</Btn
              >
            </div>
            <template v-if="task">
              <strong>{{ labels[task] }} · {{ selected.id }} 第 {{ selected.version }} 版</strong>
              <p class="p-muted" v-if="task === 'probe'">
                将向已登记的供应商发送一段固定测试文本，输出最多 16
                个词元，可能产生费用。不会附带对话、文件或工具。
              </p>
              <p class="p-muted" v-if="task === 'publish'">
                仅使用当前版本与试连记录。发布后还需启用才可用于新任务。
              </p>
              <p class="p-muted" v-if="task === 'disable'">
                此版本将停止接收新调用，若它是默认模型，默认选择将一并清除。
              </p>
              <p class="p-muted" v-if="task === 'setDefault'">
                将替换企业的默认模型。助手已锁定的版本保持不变。
              </p>
              <div v-if="impact && affected" class="p-stack">
                <strong>当前影响范围</strong>
                <p v-if="affected.releases !== undefined">
                  使用此模型的助手发布版 {{ affected.releases }} 个，生效投放
                  {{ affected.deployments }} 项，试点 {{ affected.pilots }} 项。
                </p>
                <p v-if="affected.candidates !== undefined">
                  待审核或待发布的候选版本 {{ affected.candidates }} 个。
                </p>
                <p v-if="affected.plans !== undefined">已启用的岗位计划 {{ affected.plans }} 项。</p>
                <p v-if="affected.jobs !== undefined">
                  未完成任务 {{ affected.jobs }} 项，其中等待处理 {{ affected.waiting }} 项。
                </p>
                <p>
                  尚未结算 {{ affected.pending }} 笔<span v-if="affected.heldE8 !== undefined"
                    >，预留 {{ yuan(affected.heldE8) }} 元</span
                  >。
                </p>
                <strong>历史调用</strong>
                <p v-if="!impact.items.length">此版本尚无调用记录。</p>
                <p v-for="row in impact.items" :key="row.purpose + row.state">
                  {{ purposes[row.purpose] ?? row.purpose }} · {{ states[row.state] ?? '待核对' }} ·
                  {{ row.calls }} 次
                </p>
              </div>
              <div class="p-actions">
                <Btn :why="wait" @click="cancel">{{ task === 'impact' ? '关闭' : '取消' }}</Btn>
                <Btn
                  v-if="task !== 'impact'"
                  :type="task === 'disable' ? 'error' : 'primary'"
                  :why="
                    wait ||
                    (locked && '提交结果未确认，请先刷新核对') ||
                    (task === 'disable' &&
                      can('models.impact') &&
                      !impact &&
                      '影响范围未能加载，请取消后重新查看')
                  "
                  @click="execute"
                  >确认{{ labels[task] }}</Btn
                >
              </div>
            </template>
          </section>
        </template>
      </div>
    </div>
  </div>
</template>
<style scoped>
.board {
  display: grid;
  grid-template-columns: minmax(215px, 29%) minmax(0, 1fr);
  align-items: start;
  gap: 18px;
}
.mark {
  color: var(--purple);
}
:deep(.choice) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  text-align: left;
  width: 100%;
  white-space: normal;
  border-radius: 9px;
  padding: 12px;
  background: #f8f9fc;
}
:deep(.choice[aria-pressed='true']) {
  color: var(--accent);
  background: var(--lav);
}
.choice small,
dt {
  display: block;
  color: var(--soft);
  font-size: 13px;
  margin-top: 5px;
}
dd {
  margin: 6px 0 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 930px) {
  .board {
    grid-template-columns: 1fr;
  }
}
</style>
