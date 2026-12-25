<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  Plus,
  ArrowLeft,
  Cpu,
  Cable,
  BookOpenText,
  Network,
  GitBranch,
  KeyRound,
  Activity,
  Power,
  PencilLine,
  Trash2,
  ArrowRight,
} from '@lucide/vue'
import { team, state } from '../../../composables/useSession'
import { current, go } from '../../../router/navigation'
import { admin } from '../../../permissions/access'
import type { Action } from '@mira/domain/types'
import { act } from '../../../composables/useWorkspace'
import { ui, toast, attempt } from '../../../composables/useUi'
import type { Connector, EndpointKind } from '@mira/contracts/connections'
import { connectionsFor } from './client'
import Modal from '../../../components/Modal/index.vue'
import Empty from '../../../components/Empty/index.vue'
const viaPlatform = current.value.startsWith('connections/')
const destination = viaPlatform ? current.value.split('/')[1] : team.value.id
const localAdmin = destination === team.value.id && admin.value
const { load: listConnections, changePlatform, probe } = connectionsFor(destination, viaPlatform)
const targetName = ref(viaPlatform ? '' : team.value.name)
const defaultModel = ref(viaPlatform ? '' : team.value.defaultModel)
const labels = {
  responses: 'Open Responses',
  chat: 'Chat Completions',
  mcp: 'MCP 服务',
  business: '业务 HTTP 接口',
  ragflow: 'RAGFlow',
  'knowledge-api': '知识检索 API',
  a2a: 'A2A 助手',
  skill: 'Git · SKILL.md',
}
const choices = computed(() =>
  Object.fromEntries(
    Object.entries(labels).filter(
      ([kind]) => kind !== 'knowledge-api' && (!state.value.enterprise || kind !== 'ragflow'),
    ),
  ),
)
const icons = {
  responses: Cpu,
  chat: Cpu,
  mcp: Cable,
  business: Cable,
  ragflow: BookOpenText,
  'knowledge-api': BookOpenText,
  a2a: Network,
  skill: GitBranch,
}
const hints = {
  responses: '填写模型网关基址，含所需的 /v1 前缀。请求会加上 /responses 并启用流式输出。',
  chat: '填写兼容网关基址，例如 LiteLLM 的 /v1。请求会加上 /chat/completions。',
  business:
    '登记一个固定的完整接口地址，包含路径。Mira 只向核对过的方法和地址发送已授权字段。写入必须使用企业身份。',
  mcp: '填写 Streamable HTTP 服务地址，例如 https://example.com/mcp。登记后请在「MCP 服务」接入服务并逐项授权。',
  'knowledge-api': '填写符合 Mira 检索协议 v1 的只读查询地址。此来源只支持整库检索，需要明确指定获准人员。',
  ragflow: '填写 RAGFlow 部署根地址。请求会加上 /api/v1/retrieval，需要指定允许访问的数据集。',
  a2a: '填写 Agent 基址或直接指向 Agent Card 的 JSON 地址。服务需支持同源的 A2A 1.0 JSONRPC 和纯文本。',
  skill:
    '填写可信 Git 仓库中的 SKILL.md 原始文本地址。推荐使用固定提交版本。只会读取该文件，不克隆仓库或执行代码。',
}
const links: Record<EndpointKind, string> = {
  responses: 'models',
  chat: 'models',
  mcp: 'mcp',
  business: 'mcp',
  'knowledge-api': 'knowledge',
  ragflow: 'knowledge',
  a2a: 'directory',
  skill: 'skills',
}
const titles = {
  responses: '选择模型',
  chat: '选择模型',
  mcp: '接入服务',
  business: '从文档创建工具',
  'knowledge-api': '知识库',
  ragflow: '知识库',
  a2a: '协作目录',
  skill: '导入技能',
}
function actionTitle(c: Connector) {
  if (links[c.kind] === 'mcp' && team.value.services.some((s) => s.source === c.id))
    return c.kind === 'business' ? '查看工具' : '管理服务'
  return titles[c.kind]
}
function openConnection(c: Connector) {
  go(links[c.kind])
  if (current.value === 'mcp' && links[c.kind] === 'mcp' && localAdmin)
    ui.connectionHint = { team: destination, id: c.id }
}
const rows = ref<Connector[]>([]),
  targets = ref<string[]>([]),
  ready = ref(false)
const type = ref(''),
  key = ref(''),
  cleared = ref(false),
  datasets = ref(''),
  modal = ref(false)
const blank = () => ({
  id: '',
  url: '',
  name: '',
  kind: 'responses' as EndpointKind,
  at: 0,
  description: '',
  model: '',
  free: false,
  inputPrice: undefined as number | undefined,
  outputPrice: undefined as number | undefined,
  context: 16384,
  target: '',
  sensitive: true,
  keySet: false,
  viaContextForge: false,
  allowIndexing: false,
  method: 'GET' as 'GET' | 'POST',
})
const form = ref(blank())
const isModel = computed(() => ['responses', 'chat'].includes(form.value.kind))
const busy = computed(() => (ui.pending ? '请等待当前操作完成' : ''))
const why = computed(() => {
  const f = form.value
  return (
    busy.value ||
    (f.kind === 'business' && f.method === 'POST' && !f.target
      ? '写入接口需要使用按用户或工号授权的身份来源'
      : '') ||
    (f.kind === 'mcp' && f.sensitive && !f.target
      ? targets.value.length && !f.id
        ? '请选择按用户或工号授权的身份来源'
        : '请先登记企业身份代理并新建按身份授权的连接'
      : '') ||
    (f.viaContextForge && !f.keySet && !key.value.trim() ? '请填写 ContextForge 网关凭据后保存' : '') ||
    (!f.name.trim() || !f.url.trim()
      ? '请填写名称和完整地址'
      : isModel.value && !f.model.trim()
        ? '请填写网关接受的模型 ID'
        : isModel.value && (!Number.isInteger(f.context) || f.context < 2048)
          ? '请填写至少 2048 的上下文长度'
          : f.kind === 'ragflow' && datasets.value.split(/[\s,，]+/).filter(Boolean).length !== 1
            ? '请填写且只填写一个数据集 ID'
            : '')
  )
})
const list = computed(() => rows.value.filter((c) => !type.value || c.kind === type.value))
async function load() {
  const next = await attempt(listConnections)
  if (next) {
    targetName.value = next.name || team.value.name
    defaultModel.value = next.defaultModel || team.value.defaultModel
    rows.value = next.connections.filter(
      (item) => !state.value.enterprise || !['ragflow', 'knowledge-api'].includes(item.kind),
    )
    targets.value = next.targets
  }
  ready.value = true
}
onMounted(load)
function open(c?: Connector) {
  form.value = { ...blank(), ...c }
  if (c?.kind === 'mcp') form.value.sensitive = !!c.target || c.sensitive === true
  datasets.value = c?.datasets?.join(', ') || ''
  cleared.value = false
  key.value = ''
  modal.value = true
}
function close() {
  modal.value = false
  key.value = ''
}
function changeIdentity() {
  if (form.value.target) form.value.sensitive = true
  form.value.viaContextForge = false
  key.value = ''
  cleared.value = false
}
function changed() {
  form.value.allowIndexing = false
  form.value.target = ''
  form.value.sensitive = true
  changeIdentity()
}
async function change(params: Action, message: string) {
  const ok = viaPlatform ? await attempt(() => changePlatform(params)) : await act(params)
  if (ok) toast(message)
  return ok
}
async function save() {
  const result = await change(
    {
      op: 'connector.save',
      ...form.value,
      datasets: datasets.value.split(/[\s,，]+/).filter(Boolean),
      key: key.value,
      clearKey: cleared.value,
    },
    '已登记连接',
  )
  if (result) {
    close()
    type.value = ''
    await load()
  }
}
async function test(c: Connector) {
  if (
    ['responses', 'chat'].includes(c.kind) &&
    !confirm('将向此模型发送一条不含业务数据的测试请求，计入团队用量，并可能产生服务商费用。继续吗？')
  )
    return
  const result = await attempt(() => probe(c.id))
  if (result) toast(result.message)
}
async function update(c: Connector, remove = false) {
  if (
    (c.enabled || remove) &&
    !confirm(
      (remove ? '彻底删除' : '停用') +
        '「' +
        c.name +
        '」会让绑定的助手失去访问权限。MCP 能力需要重新授权。确认继续？',
    )
  )
    return
  if (
    await change({ op: remove ? 'connector.remove' : 'connector.toggle', id: c.id, at: c.at }, '已更新连接')
  )
    await load()
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>连接管理</h1>
      <p v-if="targetName">为「{{ targetName }}」登记可信服务。只有部署管理员可以管理地址和凭据。</p>
    </div>
    <div class="row wrap">
      <button v-if="viaPlatform" class="secondary" @click="go('platform')"><ArrowLeft />平台管理</button>
      <button v-else class="secondary" @click="go('models')"><ArrowLeft />模型设置</button>
      <button v-if="targetName" class="primary" @click="open()"><Plus />登记连接</button>
    </div>
  </header>
  <div class="stack">
    <p v-if="viaPlatform" class="info">
      目标团队 ID · {{ destination }}。{{
        localAdmin ? '你也是此团队的管理员。' : '可登记和维护连接。使用及测试需进入目标团队，按成员权限操作。'
      }}
    </p>
    <div class="row wrap">
      <select v-model="type" class="auto" aria-label="筛选连接类型">
        <option value="">全部类型</option>
        <option v-for="(label, k) in choices" :key="k" :value="k">{{ label }}</option>
      </select>
      <span class="hint">{{ list.length }} 项 Web 登记的连接 · 环境文件中配置的服务由部署者单独管理</span>
    </div>
    <div class="web-list" v-if="list.length">
      <div class="entry" v-for="c in list" :key="c.id">
        <span class="icon-sq"><component :is="icons[c.kind]" /></span>
        <div class="grow">
          <div class="row wrap">
            <strong>{{ c.name }}</strong><span class="pill" v-if="c.model">{{
              c.free ? '明确免费' : c.inputPrice || c.outputPrice ? '已定价' : '未定价'
            }}</span
            ><span class="pill" :class="{ good: c.enabled }">{{ c.enabled ? '可用' : '已停用' }}</span>
          </div>
          <p class="hint ellipsis" :title="c.url">
            {{ labels[c.kind] }} ·
            <template v-if="c.kind === 'mcp'">{{ c.target ? '按个人或工号授权' : '限共享资料' }} · </template>
            {{ c.viaContextForge ? 'ContextForge · ' : ''
            }}{{ c.model || c.target || (c.keySet ? '已配置凭据' : '无固定凭据') }} ·
            {{ c.url }}
          </p>
        </div>
        <div class="row wrap">
          <Btn v-if="c.enabled && localAdmin" class="text-btn" @click="openConnection(c)"
            >{{ actionTitle(c) }}<ArrowRight
          /></Btn>
          <Btn
            v-if="localAdmin"
            class="ico"
            :why="busy || (!c.enabled ? '启用连接后可以测试' : '')"
            tip="测试连接"
            @click="test(c)"
            ><Activity
          /></Btn>
          <Btn class="ico" tip="编辑连接" @click="open(c)"><PencilLine /></Btn>
          <Btn class="ico" :tip="c.enabled ? '停用连接' : '启用连接'" :why="busy" @click="update(c)"
            ><Power
          /></Btn>
          <Btn
            class="ico danger-text"
            tip="删除连接"
            :why="busy || (c.id === defaultModel ? '请先更换团队默认模型' : '')"
            @click="update(c, true)"
            ><Trash2
          /></Btn>
        </div>
      </div>
    </div>
    <Empty
      v-else-if="ready && targetName"
      title="没有符合条件的连接"
      detail="本机模型和示例 MCP 无需登记。需要接入外部服务时，在这里设置地址和身份。"
      ><button class="secondary" @click="open()"><Plus />添加连接</button></Empty
    >
    <p class="role-note">
      本机默认允许首次创建的账号登记连接。模型连接登记后还需在模型设置中启用。使用外部服务前，请核对目标主机、数据范围和授权方式。
    </p>
  </div>
  <Modal v-if="modal" :title="form.id ? '编辑连接' : '登记可信连接'" :width="570" :exit="close">
    <div class="stack">
      <p class="hint" v-if="viaPlatform">分配至「{{ targetName }}」 · {{ destination }}</p>
      <div class="form-cols">
        <label class="field"
          ><span>服务类型</span><strong v-if="form.id">{{ labels[form.kind] }}</strong
          ><select v-else v-model="form.kind" @change="changed">
            <option v-for="(label, k) in choices" :key="k" :value="k">{{ label }}</option>
          </select></label
        >
        <label class="field"
          ><span>显示名称</span><input v-model="form.name" maxlength="48" placeholder="例如，业务模型网关"
        /></label>
      </div>
      <label class="field"
        ><span>服务地址</span
        ><input
          type="url"
          :readonly="!!form.id"
          v-model.trim="form.url"
          placeholder="https://"
          maxlength="512"
          autocomplete="off"
        /><small class="hint">{{ hints[form.kind] }}</small></label
      >
      <label v-if="!isModel" class="field"
        ><span>用途</span
        ><input maxlength="160" placeholder="简要介绍用途及使用范围" v-model="form.description"
      /></label>
      <div class="form-cols" v-if="isModel">
        <label class="field"
          ><span>模型 ID</span><input :readonly="!!form.id" v-model.trim="form.model" maxlength="120"
        /></label>
        <label class="field"
          ><span>上下文长度</span><input type="number" min="2048" v-model.number="form.context"
        /></label>
        <label class="field"
          ><span>输入单价（元 / 百万 Token）</span
          ><input type="number" min="0" step="0.01" :readonly="form.free" v-model.number="form.inputPrice"
        /></label>
        <label class="field"
          ><span>输出单价（元 / 百万 Token）</span
          ><input type="number" min="0" step="0.01" :readonly="form.free" v-model.number="form.outputPrice"
        /></label>
      </div>
      <label class="web-check" v-if="isModel"
        ><input
          type="checkbox"
          v-model="form.free"
          @change="form.inputPrice = form.outputPrice = undefined"
        />确认此模型免费</label
      >
      <p v-if="isModel" class="hint">
        单价均留空或均为 0 时需明确勾选免费，否则视为未定价。设置金额硬上限后，未定价模型暂不可用。
      </p>
      <label v-if="form.kind === 'ragflow'" class="field"
        ><span>数据集 ID</span
        ><input placeholder="只填写一个数据集 ID" :readonly="!!form.id" v-model="datasets" />
      </label>
      <label v-if="form.kind === 'ragflow' && !form.target" class="row">
        <input type="checkbox" v-model="form.allowIndexing" />允许将 Mira 的文档正文写入专用索引
      </label>
      <p class="hint" v-if="form.kind === 'ragflow'">
        接入已有资料请保持只读。托管索引需独立的空数据集并使用内置解析器。更换外部只读连接后需要重新核对整库授权。
      </p>
      <label v-if="!isModel && targets.length && !form.id" class="field"
        ><span>身份来源</span
        ><select v-model="form.target" @change="changeIdentity">
          <option value="">固定凭据或匿名</option>
          <option v-for="t in targets" :value="t">按用户换取短期凭据 · {{ t }}</option>
        </select></label
      >
      <template v-if="form.kind === 'business'">
        <label v-if="!form.id" class="field"
          ><span>允许的请求</span
          ><select v-model="form.method">
            <option value="GET">GET · 只读查询</option>
            <option value="POST">POST · JSON 写入，需身份与审批</option>
          </select></label
        >
        <p v-else>请求方式 · {{ form.method }}</p>
        <p v-if="!form.target" class="info">
          固定凭据只允许查询已明确授权的公开编号。不得将涉及个人资料或内部明细的接口登记为公开接口。
        </p>
      </template>
      <template v-if="form.kind === 'mcp'">
        <label v-if="!form.target" class="web-check"
          ><input type="checkbox" v-model="form.sensitive" />包含需要区分用户或工号的业务数据</label
        >
        <p class="info" v-if="form.sensitive && !form.target">
          敏感连接需要企业身份代理。{{
            targets.length && !form.id
              ? '请在身份来源中选择对应的业务系统。'
              : '请由部署管理员登记授权目标，再新建按身份授权的连接。'
          }}
        </p>
        <p v-else-if="!form.target" class="hint">
          固定账号仅用于已确认可共享的资料。对外发出查询还需指定接收方和允许的字段。
        </p>
      </template>
      <template v-if="form.target">
        <p class="info">每次使用「{{ form.target }}」都按提交人的身份换取短期凭据。业务系统核对数据权限。</p>
        <label v-if="form.kind === 'mcp' && !form.id" class="web-check">
          <input v-model="form.viaContextForge" type="checkbox" @change="key = ''" />通过 ContextForge
          网关转发个人凭据
        </label>
        <label v-if="form.viaContextForge" class="field">
          <span>ContextForge 网关凭据</span>
          <input
            v-model.trim="key"
            type="password"
            maxlength="8192"
            autocomplete="new-password"
            :placeholder="form.keySet ? '已设置，留空保留原值' : '填写网关的 Bearer 令牌'"
          />
          <small class="hint"
            >只连接与受众绑定的专用虚拟服务。网关须将用户凭据转发给对应的业务系统，业务系统按个人授权。</small
          >
        </label>
      </template>
      <template v-else>
        <label class="field"
          ><span>Bearer 凭据（可选）</span
          ><input
            v-model="key"
            type="password"
            maxlength="8192"
            autocomplete="new-password"
            :placeholder="form.keySet ? '已设置，留空保留原值' : '无需认证时留空'"
        /></label>
        <label class="web-check" v-if="form.keySet && !key"
          ><input type="checkbox" v-model="cleared" />清除已保存的凭据</label
        >
        <div class="role-note">
          <KeyRound :size="14" />
          固定凭据对这个团队共用。需要区分加盟商、供应商等个人权限时，请为业务系统配置身份代理。
        </div>
      </template>
      <p class="hint">
        只接受 HTTPS 或本机 HTTP。地址不能带参数。为保护凭据，保存后更换地址、业务身份或模型需新建连接。
      </p>
    </div>
    <template #footer
      ><button class="secondary" @click="close">取消</button
      ><Btn class="primary" :why="why" @click="save">保存连接</Btn></template
    >
  </Modal>
</template>
