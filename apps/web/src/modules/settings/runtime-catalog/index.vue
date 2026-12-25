<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Plus, RefreshCw, Server, Bot } from '@lucide/vue'
import { confirmAction, toast } from '../../../composables/useUi'
import { go, page } from '../../../router/navigation'
import { environmentPaths } from './api'
import { useEnterprise } from '../../../utils/request/session'
import Empty from '../../../components/Empty/index.vue'

type Suite = {
  suiteId: string
  suiteVersion: string
  sandbox: string
  harness: string
  storageMode: string
  maxSteps: number
}
type Environment = {
  environmentId: string
  environmentVersion: number
  name: string
  sandbox: string
  harness: string
  stepLimit: number
  storageMode: string
  usable: boolean
  revision: number
  state: string
  isDefault: boolean
}
type Link = { agentId: string; agentVersion: number }
type Draft = {
  name: string
  environmentId?: string
  environmentVersion?: number
  collaborators: Link[]
  useKnowledge: boolean
}
type Agent = {
  agentId: string
  revision: number
  draft: Draft | null
  releases: (Draft & { agentVersion: number })[]
}
type Catalog = { suites: Suite[]; environments: Environment[]; agents: Agent[] }

const call = useEnterprise()
const data = ref<Catalog>(),
  busy = ref(false),
  error = ref(''),
  editing = ref(false)
const managingAgents = computed(() => page.value === 'agents')
const available = computed(() => data.value?.environments.filter((e) => e.usable) ?? [])
const wait = computed(() => (busy.value ? '正在更新目录，请等待完成' : ''))
const name = ref(''),
  id = ref(''),
  original = ref(''),
  revision = ref(0)
const suiteIndex = ref(0),
  steps = ref(1),
  bound = ref(''),
  knowledge = ref(false),
  collaborators = ref<string[]>([])
const suite = computed(() => data.value?.suites[suiteIndex.value])
const key = (e: { environmentId?: string; environmentVersion?: number }) =>
  e.environmentId + '@' + e.environmentVersion
const display = (e: Environment | Suite) =>
  (e.sandbox === 'aliyun' ? '阿里云' : e.sandbox === 'opensandbox' ? 'OpenSandbox' : e.sandbox) +
  ' / ' +
  (e.harness === 'codex' ? 'Codex' : e.harness.toUpperCase())
const binding = (v: Pick<Draft, 'environmentId' | 'environmentVersion'>) =>
  data.value?.environments.find((e) => key(v) === key(e))
const description = (v: Pick<Draft, 'environmentId' | 'environmentVersion'>) => {
  const match = binding(v)
  return match
    ? match.name +
        ' v' +
        match.environmentVersion +
        ' · ' +
        display(match) +
        (match.usable ? '' : ' · 已不可用')
    : '请绑定可用环境'
}
const options = computed(
  () =>
    data.value?.agents
      .filter((a) => a.agentId !== id.value)
      .flatMap((a) =>
        a.releases.map((r) => ({
          label: r.name + ' v' + r.agentVersion,
          value: a.agentId + '@' + r.agentVersion,
        })),
      ) ?? [],
)
const selected = computed(() => available.value.find((e) => key(e) === bound.value))
const why = computed(() => {
  if (wait.value) return wait.value
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id.value)) return '请填写不超过 64 位的英文、数字、下划线或短横线标识'
  if (!name.value.trim()) return '请输入名称'
  if (managingAgents.value) {
    if (!original.value && data.value?.agents.some((a) => a.agentId === id.value))
      return '标识已存在，请编辑现有 Agent 或换一个标识'
    if (!selected.value) return '请先在运行环境中创建可用版本，再选择绑定'
    const ids = collaborators.value.map((k) => k.split('@')[0])
    if (ids.length > 16 || new Set(ids).size !== ids.length || ids.includes(id.value))
      return '最多选择 16 位协作者，每位仅可选择一个版本，不能选择自己'
  } else {
    if (!original.value && data.value?.environments.some((e) => e.environmentId === id.value))
      return '标识已存在，请在已有环境中创建新版本'
    if (!suite.value) return '请先在部署端登记通过验证的沙箱和 Harness 组合'
    if (!Number.isInteger(steps.value) || steps.value < 1 || steps.value > suite.value.maxSteps)
      return '请填写 1 到 ' + suite.value.maxSteps + ' 之间的整数'
  }
  return ''
})
function envEditor(e?: Environment) {
  original.value = id.value = e?.environmentId ?? ''
  name.value = e?.name ?? ''
  revision.value = e?.environmentVersion ?? 0
  suiteIndex.value = 0
  steps.value = e?.stepLimit ?? Math.min(suite.value?.maxSteps ?? 1, 12)
  editing.value = true
}
function agentEditor(a?: Agent) {
  const draft = a?.draft ?? a?.releases[0]
  original.value = id.value = a?.agentId ?? ''
  revision.value = a?.revision ?? 0
  name.value = draft?.name ?? ''
  knowledge.value = !!draft?.useKnowledge
  bound.value = draft ? key(draft) : ''
  collaborators.value = draft?.collaborators.map((x) => x.agentId + '@' + x.agentVersion) ?? []
  editing.value = true
}
async function run(op?: Exclude<keyof typeof environmentPaths, 'catalog'>, body?: Record<string, unknown>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (op) {
      await call(environmentPaths[op], body)
      editing.value = false
      toast(op === 'draft' ? '草稿已保存，发布后生效' : op === 'publish' ? '新版本已发布' : '运行环境已更新')
    }
    data.value = await call<Catalog>(environmentPaths.catalog)
  } catch (e) {
    const code = (e as { status?: number }).status
    if (!op || [401, 403].includes(code ?? 0)) {
      data.value = undefined
      editing.value = false
    }
    error.value =
      code === 409
        ? '版本或依赖已变更。请关闭编辑并刷新，再核对绑定。'
        : code === 403
          ? '当前权限无法管理该资源，请联系企业管理员。'
          : code === 400
            ? '配置未通过检查，请核对标识、执行步数和协作关系。'
            : '请检查环境、模型和知识库是否就绪，再刷新目录核对结果。'
  } finally {
    busy.value = false
  }
}
function closeEditor() {
  editing.value = false
  error.value = ''
}
async function save() {
  if (why.value) return
  if (managingAgents.value && selected.value) {
    const collaboratorsList = collaborators.value.map((link) => {
      const [agentId, v] = link.split('@')
      return { agentId, agentVersion: Number(v) }
    })
    await run('draft', {
      agentId: id.value,
      revision: revision.value,
      name: name.value.trim(),
      environmentId: selected.value.environmentId,
      environmentVersion: selected.value.environmentVersion,
      useKnowledge: knowledge.value,
      collaborators: collaboratorsList,
    })
  } else if (suite.value)
    await run('create', {
      environmentId: id.value,
      name: name.value.trim(),
      expectedVersion: revision.value,
      suiteId: suite.value.suiteId,
      suiteVersion: suite.value.suiteVersion,
      stepLimit: steps.value,
    })
}
function change(e: Environment, op: 'retire' | 'revoke') {
  const label = op === 'retire' ? '停用' : '撤销'
  confirmAction(
    label + '运行环境？',
    e.name + ' v' + e.environmentVersion + ' 将不再可用。依赖该版本的 Agent 需重新绑定并发布。',
    () =>
      run(op, {
        environmentId: e.environmentId,
        environmentVersion: e.environmentVersion,
        revision: e.revision,
      }),
    label,
    true,
  )
}
function publish(a: Agent) {
  confirmAction(
    '发布 Agent？',
    a.draft!.name + ' · ' + description(a.draft!) + '。新对话将使用这个版本。',
    () => run('publish', { agentId: a.agentId, revision: a.revision }),
    '发布',
  )
}
onMounted(() => run())
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>{{ managingAgents ? 'Agent 中心' : '运行环境' }}</h1>
      <p>
        {{
          managingAgents
            ? '每个 Agent 独立绑定环境。发布后，新对话直接使用所选版本。'
            : '把沙箱和 Harness 保存为一个可复用的环境版本。'
        }}
      </p>
    </div>
    <div class="row wrap" v-if="!editing">
      <Btn class="secondary" :why="wait" @click="run()"><RefreshCw />刷新</Btn>
      <Btn
        v-if="data"
        class="primary"
        :why="
          wait ||
          (managingAgents
            ? available.length
              ? ''
              : '先在运行环境中创建可用版本'
            : data.suites.length
              ? ''
              : '请在部署端登记通过验证的环境组合')
        "
        @click="managingAgents ? agentEditor() : envEditor()"
        ><Plus />{{ managingAgents ? '新建 Agent' : '新建环境' }}</Btn
      >
    </div>
  </header>
  <p v-if="error" role="alert" class="info warn">{{ error }}</p>
  <template v-if="data">
    <form v-if="editing" class="web-card stack" @submit.prevent="save">
      <h2>
        {{
          original
            ? managingAgents
              ? '编辑草稿'
              : '新建环境版本'
            : managingAgents
              ? '新建 Agent'
              : '新建环境'
        }}
      </h2>
      <div class="inputs">
        <label class="field"
          ><span>标识</span
          ><input
            v-model.trim="id"
            :readonly="!!original"
            maxlength="64"
            :placeholder="managingAgents ? '例如 stock_helper' : '例如 stock_runtime'"
        /></label>
        <label class="field"
          ><span>名称</span
          ><input
            v-model="name"
            maxlength="36"
            :placeholder="managingAgents ? '例如 库存助手' : '例如 门店业务环境'"
        /></label>
      </div>
      <template v-if="managingAgents">
        <label class="field"
          ><span>运行环境</span>
          <select v-model="bound">
            <option value="">选择已验证的环境版本</option>
            <option v-for="e in available" :key="key(e)" :value="key(e)">{{ description(e) }}</option>
          </select>
        </label>
        <label class="row"><input type="checkbox" v-model="knowledge" />允许检索当前租户已绑定的知识库</label>
        <fieldset v-if="options.length">
          <legend>协作 Agent</legend>
          <p>协作者使用各自绑定的环境。每位仅可选择一个已发布版本。</p>
          <div class="row wrap">
            <label v-for="a in options" :key="a.value" class="row"
              ><input type="checkbox" v-model="collaborators" :value="a.value" />{{ a.label }}</label
            >
          </div>
        </fieldset>
      </template>
      <template v-else>
        <div class="inputs">
          <label class="field"
            ><span>沙箱 / Harness</span
            ><select v-model="suiteIndex">
              <option
                v-for="(s, index) in data.suites"
                :key="s.suiteId + '@' + s.suiteVersion"
                :value="index"
              >
                {{ display(s) }} · {{ s.suiteVersion }} · {{ s.storageMode }}
              </option>
            </select></label
          >
          <label v-if="suite" class="field"
            ><span>最多执行步数（上限 {{ suite.maxSteps }}）</span
            ><input type="number" v-model.number="steps" min="1" :max="suite.maxSteps"
          /></label>
        </div>
        <p>仅显示当前租户已获准的组合。新版本不会替换已发布 Agent 的绑定。</p>
      </template>
      <div class="row">
        <Btn type="submit" class="primary" :why="why">{{ managingAgents ? '保存草稿' : '创建版本' }}</Btn>
        <Btn type="button" class="secondary" :why="wait" @click="closeEditor">取消</Btn>
      </div>
    </form>
    <div class="stack" v-else-if="managingAgents">
      <Empty
        v-if="!data.agents.length"
        title="尚未创建 Agent"
        :detail="available.length ? '新建 Agent，选择运行环境并保存草稿。' : '请先配置运行环境。'"
      >
        <button v-if="!available.length" class="secondary" @click="go('environments')">查看运行环境</button>
      </Empty>
      <article v-for="a in data.agents" :key="a.agentId" class="web-card stack">
        <div class="row wrap">
          <Bot class="purple" />
          <h2>{{ a.draft?.name || a.releases[0]?.name }}</h2>
          <small>{{ a.agentId }}</small><Btn class="secondary push" :why="wait" @click="agentEditor(a)"
            >编辑草稿</Btn
          >
          <Btn
            v-if="a.draft"
            class="primary"
            :why="wait || (binding(a.draft)?.usable ? '' : '请在草稿中重新绑定可用的环境版本')"
            @click="publish(a)"
            >发布草稿</Btn
          >
        </div>
        <p v-if="a.draft">
          草稿 · {{ description(a.draft) }} · {{ a.draft.useKnowledge ? '使用知识库' : '不使用知识库' }} ·
          {{ a.draft.collaborators.length }} 位协作者
        </p>
        <p v-for="v in a.releases" :key="v.agentVersion">
          已发布 v{{ v.agentVersion }} · {{ v.name }} · {{ description(v) }}
          <span v-if="v.collaborators.length"
            >· 协作 {{ v.collaborators.map((c) => c.agentId + ' v' + c.agentVersion).join('、') }}</span
          >
        </p>
      </article>
    </div>
    <div class="stack" v-else>
      <Empty
        v-if="!data.environments.length"
        title="暂无运行环境"
        :detail="
          data.suites.length
            ? '选择沙箱和 Harness 组合，创建第一个版本。'
            : '当前部署没有通过验证的组合。请联系部署管理员登记沙箱、Harness 和持久化能力。'
        "
      />
      <article v-for="e in data.environments" :key="key(e)" class="web-card stack">
        <div class="row wrap">
          <Server class="purple" />
          <h2>{{ e.name }} v{{ e.environmentVersion }}</h2>
          <small>{{
            e.usable
              ? '可用'
              : e.state === 'retired'
                ? '已停用'
                : e.state === 'revoked'
                  ? '已撤销'
                  : '等待验证'
          }}</small>
          <Btn
            v-if="
              e.environmentVersion ===
              Math.max(
                ...data.environments
                  .filter((row) => row.environmentId === e.environmentId)
                  .map((row) => row.environmentVersion),
              )
            "
            class="secondary push"
            :why="wait || (data.suites.length ? '' : '请先在部署端登记通过验证的组合')"
            @click="envEditor(e)"
            >新建版本</Btn
          >
          <Btn class="text-btn" v-if="e.state === 'available'" :why="wait" @click="change(e, 'retire')"
            >停用</Btn
          >
          <Btn class="text-btn" v-if="e.state !== 'revoked'" :why="wait" @click="change(e, 'revoke')"
            >撤销</Btn
          >
        </div>
        <p>{{ display(e) }} · {{ e.storageMode }} · 最多 {{ e.stepLimit }} 步</p>
      </article>
    </div>
  </template>
</template>
<style scoped>
.inputs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 248px), 1fr));
  gap: 16px;
}
small,
.web-card p {
  color: var(--soft);
  overflow-wrap: anywhere;
}
.web-card h2 {
  overflow-wrap: anywhere;
}
fieldset {
  display: grid;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  min-width: 0;
}
legend {
  padding: 0 6px;
  font-weight: 600;
}
</style>
