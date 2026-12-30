<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NCheckboxGroup, NInput, NRadio, NRadioGroup } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, ref } from 'vue'
import { requiresTwoReviews, type AgentConfiguration, type EditorOptions } from '@mira/contracts/agent-studio'
import type { AgentPath } from '@mira/contracts/platform'
import type { CapabilityDescription } from '@mira/contracts/capabilities'
import { bindingKey, fromService, isToolSet, type ToolBinding } from '@mira/contracts/tool-binding'
import { activeService, visibleServices, visibleTools } from '../../../../resources/mcp/public'
import { can, principal, PlatformError } from '../../../../../utils/request/platform'
import { CapabilityPreview, CapabilitySearch } from '../../../../resources/catalog/ui'
import { listAssets, resolveAsset, type Asset } from '../../../../resources/catalog/public'
import { libraryStatus } from '../../../../resources/knowledge/public'
import { toolLabel } from '../../../tasks/public'
import { availableAgents } from '../../client'
import { payerLabel } from '../../sharing'

const props = defineProps<{ options: EditorOptions; agentId: string }>()
const config = defineModel<AgentConfiguration>({ required: true })
const localSouls = ref<Asset[]>([]),
  localSkills = ref<Asset[]>([]),
  helpers = ref<AgentPath[]>([])
function received(kind: 'soul' | 'skill') {
  return (props.options.received ?? [])
    .filter((row) => row.kind === kind)
    .map((row) => ({
      id: row.id,
      revision: row.version,
      title: row.title + ' · ' + (row.mode === 'reference' ? '受控引用' : '共享原版'),
    }))
}
type Picked = Pick<Asset, 'id' | 'revision' | 'title'>
const picked = ref<Record<'skill' | 'soul', Picked[]>>({ skill: [], soul: [] })
function choices(kind: 'skill' | 'soul', local: Asset[]) {
  const items = [...local, ...received(kind)]
  return [
    ...items,
    ...picked.value[kind].filter((pin) => !items.some((a) => a.id === pin.id && a.revision === pin.revision)),
  ]
}
const souls = computed(() => choices('soul', localSouls.value))
const skills = computed(() => choices('skill', localSkills.value))
const modelKey = computed({
  get: () => (config.value.model ? config.value.model.id + '/' + config.value.model.version : ''),
  set(key: string) {
    const model = props.options.models.find((item) => item.id + '/' + item.version === key)
    config.value.model = model && { id: model.id, version: model.version }
  },
})
const soulKey = computed({
  get: () => (config.value.soul ? config.value.soul.id + '/' + config.value.soul.version : ''),
  set(key: string) {
    const soul = souls.value.find((item) => item.id + '/' + item.revision === key)
    config.value.soul = soul && { id: soul.id, version: soul.revision }
  },
})
const knowledge = ref<{ revision: number; label: string; bindingId: string }>()
const failed = ref<string[]>([])
const warehouse = ref<ToolBinding[]>([])
const services = ref<ToolBinding[]>([])
const candidates = computed(() => [...warehouse.value, ...services.value])
const chosen = (b: ToolBinding) => config.value.tools.some((t) => bindingKey(t) === bindingKey(b))
function prohibited(tool: ToolBinding) {
  return !!config.value.brief?.restrictions.includes(tool.policy.action)
}
function toggle(binding: ToolBinding) {
  if (!chosen(binding) && prohibited(binding)) return
  config.value.tools = chosen(binding)
    ? config.value.tools.filter((t) => bindingKey(t) !== bindingKey(binding))
    : [...config.value.tools, JSON.parse(JSON.stringify(binding))]
}
const terms = [
  { action: 'stock.submit', label: '禁止出库' },
  { action: 'stock.cancel', label: '禁止撤销' },
  { action: 'procurement.fulfill', label: '禁止采购' },
] as const
const role = ref(config.value.soul ? 'soul' : 'prompt')
async function load(name: string, permission: string, work: () => Promise<void>) {
  if (!can(permission)) return
  try {
    await work()
  } catch {
    failed.value.push(name)
  }
}
onMounted(() => {
  void load('仓储工具', 'enterprise.read', async () => {
    warehouse.value = ((await visibleTools()).tools ?? []).map((t) => t.binding)
  })
  void load('接入服务', 'onboarding.readResult', async () => {
    const space = principal.value?.space
    if (!space || !can('enterprise.read')) return
    services.value = (await visibleServices())
      .filter((s) => s.canBind)
      .flatMap((s) => s.tools.map((t) => fromService(s, t, space)))
  })
  void load('Soul 角色', 'souls.list', async () => {
    localSouls.value = (await listAssets('soul')).filter((row) => row.state === 'published')
  })
  void load('技能', 'skills.list', async () => {
    localSkills.value = (await listAssets('skill')).filter((row) => row.state === 'published')
  })
  void load('协作助手', 'agents.collab.list', async () => {
    helpers.value = await availableAgents(true)
  })
  void load('知识库', 'knowledge.status', async () => {
    const status = await libraryStatus()
    if (can('knowledge.search') && status.state === 'ready' && status.canSearch !== false)
      knowledge.value = {
        revision: status.revision,
        label: status.title || status.sourceId,
        bindingId: status.bindingId,
      }
  })
})
function setRole() {
  if (role.value === 'soul') delete config.value.prompt
  else delete config.value.soul
}
function toggleSkill(asset: Pick<Asset, 'id' | 'revision'>) {
  const items = (config.value.skills ?? []).filter((row) => row.id !== asset.id)
  if (!config.value.skills?.some((row) => row.id === asset.id && row.version === asset.revision))
    items.push({ id: asset.id, version: asset.revision })
  config.value.skills = items
}
function canReviewInventory(basis: string) {
  const child = helpers.value.find((item) => item.basisId === basis)
  return (
    config.value.tools?.some((t) => bindingKey(t) === 'stock_lookup') &&
    child?.tools?.some((t) => bindingKey(t) === 'stock_lookup') &&
    child.fields.includes('inventory')
  )
}
function delegate(basis: string) {
  const row = helpers.value.find((item) => item.basisId === basis)
  const list = config.value.collaborators ?? []
  if (!row || list.length >= 2 || list.some((item) => item.agentId === row.agentId)) return
  config.value.collaborators = [
    ...list,
    { agentId: row.agentId, version: row.version, basisId: basis, required: true },
  ]
}
async function pickCapability(item: CapabilityDescription, keep: () => boolean) {
  const { ref: pin, definition } = item
  const space = principal.value?.space
  const before = JSON.stringify(config.value)
  const denied = () => new PlatformError(404, 'NOT_VISIBLE')
  function guard() {
    if (!keep() || principal.value?.space !== space || !can('agents.save')) throw denied()
    if (JSON.stringify(config.value) !== before) throw Error('草稿已修改，请重新核对后选用。')
  }
  if (!space || !item.access.bind || !can('agents.save')) throw denied()
  if (pin.kind === 'skill' || pin.kind === 'soul') {
    if (!can('catalog.resolve') || ('itemId' in pin && !can('catalog.list'))) throw denied()
    const resolved = await resolveAsset(item, space)
    guard()
    const { id, version } = resolved
    if (pin.kind === 'skill') {
      const list = config.value.skills ?? []
      const old = list.find((a) => a.id === id)
      if (old?.version === version) return '本草稿已选用该技能版本。'
      if (!old && list.length >= 32) throw Error('最多绑定 32 个技能，请先移除一个。')
      if (old && !window.confirm('将已绑定的技能从第 ' + old.version + ' 版改为第 ' + version + ' 版？'))
        return '已保留原技能版本。'
      config.value.skills = old ? list.map((a) => (a.id === id ? resolved : a)) : [...list, resolved]
    } else {
      const old = config.value.soul
      if (old?.id === id && old.version === version) return '本草稿已选用该角色。'
      if ((old || config.value.prompt) && !window.confirm('选用此角色会替换现有角色或手写指令，确定继续吗？'))
        return '已保留原角色和指令。'
      role.value = 'soul'
      delete config.value.prompt
      config.value.soul = resolved
    }
    const options = pin.kind === 'skill' ? skills.value : souls.value
    if (!options.some((a) => a.id === id && a.revision === version))
      picked.value[pin.kind].push({ id, revision: version, title: definition.title })
  } else if (pin.kind === 'tool') {
    if (!can('enterprise.read') || !can('onboarding.readResult')) throw denied()
    const service = await activeService(pin.serviceId, pin.serviceVersion)
    guard()
    const tool = service.tools.find((t) => t.name === pin.id && t.toolVersion === pin.version)
    if (
      !service.canBind ||
      !tool ||
      tool.definitionDigest !== definition.digest ||
      tool.policy.action !== definition.action ||
      tool.policy.effect !== definition.effect ||
      JSON.stringify(tool.fields.map((f) => f.name)) !== JSON.stringify(definition.fields)
    )
      throw denied()
    const binding = fromService(service, tool, space)
    if (prohibited(binding)) throw Error('此工具与保留的禁令冲突，请另选只读能力。')
    if (chosen(binding)) return '该工具已在草稿中，原有使用目的和限制均已保留。'
    if (!isToolSet([...config.value.tools, binding])) throw Error('请先核对 32 项工具上限及已设定的禁令。')
    services.value = [...services.value.filter((b) => bindingKey(b) !== bindingKey(binding)), binding]
    toggle(binding)
  } else if (pin.kind === 'knowledge') {
    if (!can('knowledge.status') || !can('knowledge.search')) throw denied()
    const status = await libraryStatus()
    guard()
    if (
      status.state !== 'ready' ||
      status.canSearch === false ||
      status.bindingId !== pin.id ||
      status.revision !== pin.version
    )
      throw denied()
    if (
      config.value.knowledgeRevision &&
      config.value.knowledgeRevision !== pin.version &&
      !window.confirm('确定更换草稿里的知识来源修订吗？')
    )
      return '已保留原修订。'
    knowledge.value = { revision: pin.version, bindingId: pin.id, label: status.title || status.sourceId }
    config.value.knowledgeRevision = pin.version
  } else if (pin.kind === 'agent' && pin.basisId) {
    if (!can('agents.collab.list')) throw denied()
    const list = await availableAgents(true)
    guard()
    if (
      !list.some(
        (a) =>
          a.agentId === pin.id &&
          a.version === pin.version &&
          a.basisId === pin.basisId &&
          a.purpose === 'delegate',
      )
    )
      throw denied()
    const old = config.value.collaborators ?? []
    if (pin.id === props.agentId) throw Error('助手不能添加自己，请选择其他助手。')
    if (old.length >= 2 || old.some((a) => a.agentId === pin.id))
      throw Error('最多绑定两位不同助手，请先移除原绑定。')
    helpers.value = list
    delegate(pin.basisId)
  } else throw denied()
  return '已加入当前草稿，请核对后保存。'
}
defineExpose({ pickCapability })
</script>

<template>
  <section class="p-panel p-stack">
    <h2>回答设置</h2>
    <div class="p-form">
      <label class="p-field"
        >模型版本
        <BaseSelect
          v-model:value="modelKey"
          :options="[
            { value: '', label: '暂不选择' },
            ...options.models.map((item) => ({
              value: item.id + '/' + item.version,
              label: item.id + ' · v' + item.version + (item.preferred ? ' · 默认' : ''),
            })),
          ]"
        />
      </label>
      <label class="p-field"
        >运行环境
        <BaseSelect
          :value="config.environmentId ?? ''"
          @update:value="config.environmentId = $event || undefined"
          :options="[
            { value: '', label: '暂不选择' },
            ...options.environments.map((env) => ({
              value: env.environmentId,
              label: env.environmentId + ' · ' + env.suiteId + (env.preferred ? ' · 默认' : ''),
            })),
          ]"
        />
      </label>
      <label class="p-field"
        >执行方式
        <BaseSelect
          v-model:value="config.execution"
          :options="[
            { value: 'answer', label: '直接回答' },
            { value: 'auto', label: '自动选择' },
            { value: 'flow', label: '按流程办理' },
          ]"
        />
      </label>
      <label class="p-field"
        >回答方式
        <BaseSelect
          v-model:value="config.delivery"
          :options="[
            { value: 'whole', label: '整段返回' },
            { value: 'stream', label: '流式返回' },
          ]"
        />
      </label>
    </div>
    <p v-if="!options.models.length || !options.environments.length" class="p-muted">
      选项仅包含当前授权范围。缺少可用版本时可先暂存，再请管理员检查模型和环境。
    </p>
    <NRadioGroup v-model:value="role" name="role" class="p-row" @update:value="setRole">
      <NRadio value="prompt">自定义指令</NRadio>
      <NRadio value="soul">使用 Soul 角色</NRadio>
    </NRadioGroup>
    <label v-if="role === 'prompt'" class="p-field"
      >角色指令
      <NInput
        type="textarea"
        :rows="5"
        maxlength="6000"
        placeholder="说明助手负责的任务、可使用的信息和回答要求"
        :value="config.prompt ?? ''"
        @update:value="config.prompt = $event || undefined"
      />
    </label>
    <label v-else class="p-field"
      >已发布的角色
      <BaseSelect
        v-model:value="soulKey"
        :options="[
          { value: '', label: '请选择版本' },
          ...souls.map((item) => ({
            value: item.id + '/' + item.revision,
            label: item.title + ' · v' + item.revision,
          })),
        ]"
      />
    </label>
    <CapabilityPreview
      v-if="role === 'soul' && config.soul"
      :target="{ kind: 'soul', id: config.soul.id, version: config.soul.version }"
    />
    <p v-if="role === 'soul' && !souls.length" class="p-muted">当前没有已发布且可读取的角色。</p>
    <p v-if="failed.length" class="p-error" role="alert">
      {{ failed.join('、') }}暂时无法读取，原有绑定仍保留。
    </p>
  </section>
  <CapabilitySearch v-if="can('agents.save')" purpose="author" :select="pickCapability" />
  <section class="p-panel p-stack">
    <h2>知识与能力</h2>
    <label v-if="knowledge || config.knowledgeRevision" class="p-field"
      >知识来源
      <BaseSelect
        :value="config.knowledgeRevision ?? ''"
        @update:value="config.knowledgeRevision = $event === '' ? undefined : $event"
        :options="[
          { value: '', label: '不引用知识库' },
          ...(knowledge
            ? [{ value: knowledge.revision, label: knowledge.label + ' · 修订 ' + knowledge.revision }]
            : []),
          ...(config.knowledgeRevision && knowledge?.revision !== config.knowledgeRevision
            ? [
                {
                  value: config.knowledgeRevision,
                  label: '原修订 ' + config.knowledgeRevision + ' · 请重新核对权限',
                },
              ]
            : []),
        ]"
      />
    </label>
    <CapabilityPreview
      v-if="knowledge && knowledge.revision === config.knowledgeRevision"
      :target="{ kind: 'knowledge', id: knowledge.bindingId, version: knowledge.revision }"
      :label="knowledge.label"
    />
    <div v-if="skills.length" class="p-row">
      <strong>技能</strong>
      <NCheckbox
        v-for="asset in skills"
        :key="asset.id + asset.revision"
        :checked="!!config.skills?.some((row) => row.id === asset.id && row.version === asset.revision)"
        @update:checked="toggleSkill(asset)"
        >{{ asset.title }} · v{{ asset.revision }}</NCheckbox
      >
    </div>
    <CapabilityPreview
      v-for="skill in config.skills"
      :key="skill.id + '/' + skill.version"
      :target="{ kind: 'skill', id: skill.id, version: skill.version }"
      :label="skills.find((row) => row.id === skill.id && row.revision === skill.version)?.title ?? skill.id"
    />
    <div
      v-for="item in config.skills?.filter(
        (skill) => !skills.some((asset) => asset.id === skill.id && asset.revision === skill.version),
      )"
      :key="item.id"
      class="p-between"
    >
      <span>{{ item.id }} · v{{ item.version }} 无法核实</span>
      <Btn @click="config.skills = config.skills?.filter((row) => row.id !== item.id)">移除绑定</Btn>
    </div>
    <strong>业务工具</strong>
    <p v-if="!config.tools.length" class="p-muted">当前未选工具。只改写文字时可留空。</p>
    <div class="p-row">
      <template v-for="tool in candidates" :key="bindingKey(tool)">
        <span v-if="prohibited(tool) && !chosen(tool)" class="p-muted"
          >原稿已禁止 {{ toolLabel(tool.name) }} · {{ tool.serviceId }} v{{ tool.version }}</span
        >
        <NCheckbox v-else :checked="chosen(tool)" @update:checked="toggle(tool)"
          >{{ toolLabel(tool.name) }} · {{ tool.serviceId }} v{{ tool.version }}</NCheckbox
        ></template
      >
    </div>
    <div v-for="item in config.tools" :key="bindingKey(item)" class="p-stack">
      <div class="p-between">
        <strong
          >{{ toolLabel(item.name) }} · {{ item.serviceId }} v{{ item.version }} · 工具第
          {{ item.toolVersion }} 版</strong
        >
        <Btn @click="toggle(item)">移除绑定</Btn>
      </div>
      <p class="p-muted">
        范围 {{ item.scope }} · {{ item.policy.effect === 'read' ? '只读' : '写入' }} · 依据
        {{ item.required.join('、') }} · 返回 {{ item.fields.join('、') }}
      </p>
      <p
        v-if="
          !candidates.some(
            (t) =>
              bindingKey(t) === bindingKey(item) &&
              t.grantRevision === item.grantRevision &&
              t.policy.revision === item.policy.revision,
          )
        "
        class="p-error"
      >
        当前版本或授权尚未核实。请核对后重新选择。
      </p>
      <label>使用目的<TrimInput v-model="item.purpose" maxlength="200" /></label>
      <div class="p-row">
        <NCheckboxGroup v-model:value="item.forbidden" class="p-row"
          ><NCheckbox v-for="term in terms" :key="term.action" :value="term.action">{{
            term.label
          }}</NCheckbox></NCheckboxGroup
        >
      </div>
    </div>
    <p class="p-muted">
      试跑不会向业务系统提交单据。{{
        requiresTwoReviews(config.tools ?? []) ? '出库或撤回申请需要两名独立审核人。' : ''
      }}
    </p>
    <template v-if="helpers.length || config.collaborators?.length">
      <h2>顺序复核</h2>
      <p class="p-muted">最多选择两位助手，按添加顺序接收本轮问题。仅传回结论，必经项未通过时终止执行。</p>
      <article v-for="(edge, index) in config.collaborators" :key="edge.basisId" class="p-between">
        <span
          >{{ index + 1 }}.
          {{ helpers.find((item) => item.basisId === edge.basisId)?.title ?? edge.agentId }} · v{{
            edge.version
          }}</span
        >
        <NCheckbox v-model:checked="edge.required">必经</NCheckbox>
        <NCheckbox v-if="edge.inventory || canReviewInventory(edge.basisId)" v-model:checked="edge.inventory"
          >查询库存时允许此助手读取本次库存回执</NCheckbox
        >
        <p v-if="edge.inventory && !canReviewInventory(edge.basisId)" class="p-error">
          请核对双方的库存查询和回执范围，或取消该选项。
        </p>
        <Btn @click="config.collaborators?.splice(index, 1)">移除</Btn>
      </article>
      <div class="p-row">
        <Btn
          v-for="row in helpers"
          :key="row.basisId"
          :why="
            config.collaborators?.some((edge) => edge.agentId === row.agentId)
              ? '已绑定该助手，请先移除原版本'
              : (config.collaborators?.length ?? 0) >= 2
                ? '最多两位，请先移除一位'
                : false
          "
          @click="delegate(row.basisId)"
          >添加 {{ row.title }} · v{{ row.version }} · {{ payerLabel(row) }}</Btn
        >
      </div>
    </template>
  </section>
</template>
