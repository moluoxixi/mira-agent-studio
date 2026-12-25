<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Layers, Plus, ShieldCheck, CirclePlay, History, Copy } from '@lucide/vue'
import {
  businessEngines,
  environmentsOf,
  standardEnvironment,
  harnessNames,
  sandboxNames,
  runtimeVersion,
} from '@mira/domain/execution'
import type { Environment, EnvironmentCheckRecord } from '@mira/contracts/execution'
import { team, state } from '../../../../../composables/useSession'
import { admin } from '../../../../../permissions/access'
import { dateTime } from '../../../../../utils/time'
import { attempt, toast, ui } from '../../../../../composables/useUi'
import { requestEnvironments } from '../../api'
import { refresh } from '../../../../../composables/useWorkspace'
import { clone } from '../../../../../utils/clone'
import { liveOf } from '@mira/domain/types'
import { useLatest } from '../../../../../composables/useLatest'
import EnvironmentCheck from '../EnvironmentCheck/index.vue'
import Modal from '../../../../../components/Modal/index.vue'

const all = computed(() => environmentsOf(team.value))
const canConfigureSandbox = computed(() => admin.value && state.value.me.operator)
const checkEnvironment = ref<Environment>()
const history = ref<Environment>()
const reports = ref<EnvironmentCheckRecord[]>([])
const query = () =>
  [team.value.id, state.value.me.id, admin.value, ...all.value.map((e) => e.id + '@' + e.revision)].join('/')
const reads = useLatest(query)
const reportError = ref(false)
const statuses = { done: '通过', error: '未通过', cancelled: '已停止' }
function latest(e: Environment) {
  return reports.value.filter((r) => r.id === e.id && r.revision === e.revision).slice(0, 3)
}
async function loadReports() {
  const current = reads.begin()
  reportError.value = false
  if (!admin.value) return
  try {
    const value = await requestEnvironments<EnvironmentCheckRecord[]>({ op: 'reports', team: team.value.id })
    if (current()) reports.value = value
  } catch {
    if (current()) {
      reportError.value = true
      reports.value = []
    }
  }
}
watch(
  query,
  () => {
    reports.value = []
    checkEnvironment.value = undefined
    void loadReports()
  },
  { immediate: true },
)
function endCheck() {
  checkEnvironment.value = undefined
  void loadReports()
}
const previous = (env: Environment) =>
  team.value.environmentHistory?.filter((item) => item.id === env.id).reverse() || []
function refs(env: Environment) {
  return team.value.agents.filter((a) =>
    [a.draft, liveOf(a)?.config, a.releases.find((r) => r.v === a.pilot?.v)?.config].some(
      (c) => c && (c.environment || 'standard') === env.id,
    ),
  )
}
function useVersion(current: Environment, source: Environment) {
  history.value = undefined
  open({
    ...source,
    id: current.id,
    revision: current.revision,
    checked: undefined,
    enabled: current.enabled,
    sandbox: canConfigureSandbox.value ? source.sandbox : current.sandbox,
  })
}
function duplicate(source: Environment) {
  open({ ...source, id: '', revision: 0, checked: undefined, name: source.name.slice(0, 32) + ' 副本' })
}
const edit = ref<Environment>()
const busy = ref(false)
function open(e?: Environment) {
  edit.value = e ? clone(e) : { ...standardEnvironment, id: '', name: '', revision: 0 }
}
function close() {
  if (!busy.value) edit.value = undefined
}
const why = computed(() => {
  const e = edit.value
  if (!e) return ''
  if (ui.pending || busy.value) return '正在检查工作区，请等待回收完成'
  if (!e.name.trim()) return '请填写环境名称'
  if (!Number.isInteger(e.steps) || e.steps < 2 || e.steps > 9) return '每次执行允许 2 到 9 轮，请调整轮次'
  if (all.value.some((a) => a.id !== e.id && a.name === e.name.trim())) return '已有同名环境，请换一个名称'
  return ''
})
async function save(enabled = true) {
  const e = edit.value
  if (!e || why.value) return
  if (!enabled && !confirm('停用后，使用这一环境的任务会停止。确认停用吗？')) return
  const id = team.value.id
  busy.value = true
  await attempt(async () => {
    await requestEnvironments({
      ...e,
      op: 'save',
      team: id,
      enabled,
      sandbox: canConfigureSandbox.value ? e.sandbox : undefined,
    })
    if (id !== team.value.id) return
    await refresh(id)
    edit.value = undefined
    toast(enabled ? '环境检查通过，已启用' : '已停用运行环境')
  })
  busy.value = false
}
</script>
<template>
  <section class="box environment-list">
    <div class="row wrap">
      <span class="tile"><Layers /></span>
      <div class="grow">
        <h3>团队环境 · {{ all.length }}</h3>
        <small>按任务分配独立工作区</small>
      </div>
      <Btn
        v-if="admin"
        class="secondary sm"
        :why="all.length >= 12 ? '已有 12 套环境，请修改现有配置' : ''"
        @click="open()"
        ><Plus />新建环境</Btn
      >
    </div>
    <p v-if="reportError" class="info warn" role="alert">
      联验记录暂时无法读取。<button class="text-btn" @click="loadReports">重试</button>
    </p>
    <div class="environment-row stack small" v-for="e in all" :key="e.id">
      <div class="grow">
        <div class="row wrap">
          <strong>{{ e.name }}</strong><span v-if="e.id === 'standard'" class="chip purple">团队默认</span>
          <small class="state-dot" :class="{ live: e.enabled }">{{ e.enabled ? '已启用' : '已停用' }}</small>
        </div>
        <p>
          {{ e.sandbox ? sandboxNames[e.sandbox] : '团队沙箱' }} · {{ harnessNames[e.engine] }}
          {{ runtimeVersion[e.engine] }} · v{{ e.revision }} · 最多 {{ e.steps }} 轮
        </p>
        <p>
          {{ e.enforceAll ? '全部调用' : '自动调用' }} ·
          {{ e.allowTools ? '可申请 MCP 操作' : '禁用 MCP 操作' }} ·
          {{ e.allowExternal ? '允许已登记的外部连接' : '仅使用本地资源' }}
        </p>
        <small v-if="!e.enforceAll"
          >沿用旧版规则。手动调用按已授权资源执行。保存配置后，限制会覆盖全部调用。</small
        >
        <p class="hint">
          {{
            e.checked
              ? '隔离和通信已验证 · ' + new Date(e.checked).toLocaleString('zh-CN')
              : '沿用部署配置，尚未单独执行启用检查'
          }}
        </p>
        <details v-if="admin && latest(e).length" class="check-history">
          <summary>最近联验{{ statuses[latest(e)[0].status] }} · {{ dateTime(latest(e)[0].at) }}</summary>
          <p class="hint">从团队最近 100 次联验中显示该版本最近 3 条。记录仅说明当次结果。</p>
          <p v-for="item in latest(e)" :key="item.run" class="check-record">
            {{ dateTime(item.at) }} · {{ item.model }} · {{ statuses[item.status] }} ·
            {{ (item.ms / 1000).toFixed(1) }} 秒
            <span v-if="item.chunks"> · {{ item.chunks }} 个片段</span>
            <span v-if="item.tool"> · {{ item.tool }}</span>
          </p>
        </details>
        <details v-if="refs(e).length">
          <summary>{{ refs(e).length }} 个 Agent 引用，含草稿和试点</summary>
          <p>
            {{
              refs(e)
                .map((a) => a.draft.name)
                .join('、')
            }}
          </p>
        </details>
      </div>
      <div class="row wrap" v-if="admin">
        <button class="secondary sm" :aria-label="'配置 ' + e.name" @click="open(e)">配置</button>
        <Btn class="secondary sm" :why="!e.enabled && '请先验证并启用环境'" @click="checkEnvironment = e"
          ><CirclePlay />本机联验</Btn
        >
        <Btn
          class="text-btn"
          :why="all.length >= 12 && '已有 12 套环境，请修改现有配置'"
          @click="duplicate(e)"
          ><Copy />复制</Btn
        >
        <button v-if="previous(e).length" class="text-btn" @click="history = e"><History />历史版本</button>
      </div>
    </div>
    <EnvironmentCheck v-if="checkEnvironment && admin" :env="checkEnvironment" @close="endCheck" />
    <Modal v-if="history && admin" title="历史版本" :exit="() => (history = undefined)" :width="540">
      <div class="stack">
        <p>最近 10 次旧配置。载入后需重新验证，并作为新版本启用。旧版仅约束自动调用的规则不会恢复。</p>
        <div class="web-card stack small" v-for="old in previous(history)" :key="old.revision">
          <div class="row wrap">
            <strong>v{{ old.revision }} · {{ old.name }}</strong>
            <button class="text-btn push" @click="useVersion(history, old)">载入配置</button>
          </div>
          <p class="hint">
            {{ old.sandbox ? sandboxNames[old.sandbox] : '沿用当前沙箱' }} · {{ harnessNames[old.engine] }} ·
            {{ old.steps }} 轮 · {{ old.allowTools ? '工具开放' : '工具受限' }} ·
            {{ old.allowExternal ? '允许外连' : '仅本地' }}
          </p>
        </div>
      </div>
    </Modal>
    <Modal v-if="edit && admin" :width="535" :title="edit.id ? '配置运行环境' : '新建运行环境'" :exit="close">
      <div class="stack">
        <label class="field"
          ><span>环境名称</span><input v-model="edit.name" maxlength="36" placeholder="例如，采购复核"
        /></label>
        <div class="pair">
          <label class="field"
            ><span>执行程序 · Harness</span
            ><select v-model="edit.engine">
              <option v-for="(name, id) in businessEngines" :value="id" :key="id">
                {{ name }} {{ runtimeVersion[id] }}
              </option>
            </select></label
          >
          <label class="field"
            ><span>单个 Agent 最多调用模型几轮</span
            ><input type="number" min="2" max="9" v-model.number="edit.steps"
          /></label>
        </div>
        <label class="field" v-if="canConfigureSandbox">
          <span>沙箱</span>
          <select v-model="edit.sandbox">
            <option v-for="(name, id) in sandboxNames" :key="id" :value="id">{{ name }}</option>
          </select>
        </label>
        <p class="hint">
          {{
            canConfigureSandbox
              ? '验证后固定所用沙箱。Docker 直连仅建议用于开发或排查。'
              : '沙箱由平台管理员指定。'
          }}
        </p>
        <p class="info warn" v-if="edit.id && refs(edit).length">
          当前引用 ·
          {{
            refs(edit)
              .map((a) => a.draft.name)
              .join('、')
          }}。权限收紧后不符合条件的绑定会停止运行。
        </p>
        <div class="stack small">
          <strong>所有调用的权限上限</strong>
          <label class="row"
            ><input type="checkbox" v-model="edit.allowTools" />允许申请已绑定的 MCP 操作</label
          >
          <label class="row"
            ><input type="checkbox" v-model="edit.allowExternal" />允许使用已登记的外部模型和服务</label
          >
          <small>外部工具操作还需另一位有权成员核对参数。沙箱本身保持断网。</small>
        </div>
        <p class="info" aria-live="polite">
          {{
            busy
              ? '正在启动执行程序、核验通信并回收测试工作区…'
              : '检查只使用测试消息。更换执行程序对新任务生效，收紧权限会中止不再符合条件的任务。'
          }}
        </p>
        <small v-if="edit.checked"
          >上次验证于 {{ new Date(edit.checked).toLocaleString('zh-CN') }} · 配置 v{{ edit.revision }}</small
        >
      </div>
      <template #footer>
        <Btn v-if="edit.enabled && edit.id" class="text-btn danger-text" :why="why" @click="save(false)"
          >停用</Btn
        >
        <Btn class="secondary" :why="busy ? '请等待检查和回收完成' : ''" @click="close">取消</Btn>
        <Btn class="primary" :why="why" @click="save()"
          ><ShieldCheck />{{ busy ? '正在检查' : '验证并启用' }}</Btn
        >
      </template>
    </Modal>
  </section>
</template>
<style scoped>
.check-history {
  margin-top: 6px;
  overflow-wrap: anywhere;
}
.check-record {
  margin-top: 6px;
  padding-left: 12px;
  border-left: 2px solid var(--line);
}
summary {
  cursor: pointer;
  font-weight: 500;
  color: var(--purple);
  font-size: 13px;
}
.environment-list {
  min-width: 0;
  overflow-wrap: anywhere;
}
.environment-row {
  padding: 15px 0 0;
  border-top: 1px solid var(--line);
  font-size: 14px;
}
.environment-row strong {
  overflow-wrap: anywhere;
}
.environment-row p {
  font-size: 13px;
  margin: 6px 0;
  color: var(--ink);
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 470px) {
  .pair {
    grid-template-columns: 1fr;
  }
}
</style>
