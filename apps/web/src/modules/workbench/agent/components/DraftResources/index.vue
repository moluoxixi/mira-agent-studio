<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  agentTools,
  requiresTwoReviews,
  type AgentConfiguration,
  type EditorOptions,
} from '@mira/contracts/agent-studio'
import type { AgentPath } from '@mira/contracts/platform'
import { can } from '../../../../../utils/request/platform'
import { listAssets, type Asset } from '../../../../resources/catalog/public'
import { libraryStatus } from '../../../../resources/knowledge/public'
import { toolLabel } from '../../../tasks/public'
import { availableAgents } from '../../client'
import { payerLabel } from '../../sharing'

const props = defineProps<{ options: EditorOptions }>()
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
const souls = computed(() => [...localSouls.value, ...received('soul')])
const skills = computed(() => [...localSkills.value, ...received('skill')])
const knowledge = ref<{ revision: number; label: string }>()
const failed = ref<string[]>([])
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
      knowledge.value = { revision: status.revision, label: status.title || status.sourceId }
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
    config.value.tools?.includes('stock_lookup') &&
    child?.tools?.includes('stock_lookup') &&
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
</script>

<template>
  <section class="p-panel p-stack">
    <h2>回答设置</h2>
    <div class="p-form">
      <label class="p-field"
        >模型版本
        <select v-model="config.model">
          <option :value="undefined">暂不选择</option>
          <option
            v-for="item in options.models"
            :key="item.id + item.version"
            :value="{ id: item.id, version: item.version }"
          >
            {{ item.id }} · v{{ item.version }}{{ item.preferred ? ' · 默认' : '' }}
          </option>
        </select>
      </label>
      <label class="p-field"
        >运行环境
        <select v-model="config.environmentId">
          <option :value="undefined">暂不选择</option>
          <option v-for="env in options.environments" :key="env.environmentId" :value="env.environmentId">
            {{ env.environmentId }} · {{ env.suiteId }}{{ env.preferred ? ' · 默认' : '' }}
          </option>
        </select>
      </label>
      <label class="p-field"
        >执行方式
        <select v-model="config.execution">
          <option value="answer">直接回答</option>
          <option value="auto">自动选择</option>
          <option value="flow">按流程办理</option>
        </select>
      </label>
      <label class="p-field"
        >回答方式
        <select v-model="config.delivery">
          <option value="whole">整段返回</option>
          <option value="stream">流式返回</option>
        </select>
      </label>
    </div>
    <p v-if="!options.models.length || !options.environments.length" class="p-muted">
      选项仅包含当前授权范围。缺少可用版本时可先暂存，再请管理员检查模型和环境。
    </p>
    <div class="p-row">
      <label><input v-model="role" type="radio" value="prompt" @change="setRole" /> 自定义指令</label>
      <label><input v-model="role" type="radio" value="soul" @change="setRole" /> 使用 Soul 角色</label>
    </div>
    <label v-if="role === 'prompt'" class="p-field"
      >角色指令
      <textarea
        rows="5"
        maxlength="6000"
        placeholder="说明助手负责的任务、可使用的信息和回答要求"
        :value="config.prompt"
        @input="config.prompt = ($event.target as HTMLTextAreaElement).value || undefined"
      />
    </label>
    <label v-else class="p-field"
      >已发布的角色
      <select v-model="config.soul">
        <option :value="undefined">请选择版本</option>
        <option
          v-for="item in souls"
          :key="item.id + '-' + item.revision"
          :value="{ id: item.id, version: item.revision }"
        >
          {{ item.title }} · v{{ item.revision }}
        </option>
      </select>
    </label>
    <p v-if="role === 'soul' && !souls.length" class="p-muted">当前没有已发布且可读取的角色。</p>
    <p v-if="failed.length" class="p-error" role="alert">
      {{ failed.join('、') }}暂时无法读取，原有绑定仍保留。
    </p>
  </section>
  <section class="p-panel p-stack">
    <h2>知识与能力</h2>
    <label v-if="knowledge || config.knowledgeRevision" class="p-field"
      >知识来源
      <select v-model="config.knowledgeRevision">
        <option :value="undefined">不引用知识库</option>
        <option v-if="knowledge" :value="knowledge.revision">
          {{ knowledge.label }} · 修订 {{ knowledge.revision }}
        </option>
        <option
          v-if="config.knowledgeRevision && knowledge?.revision !== config.knowledgeRevision"
          :value="config.knowledgeRevision"
        >
          原修订 {{ config.knowledgeRevision }} · 请重新核对权限
        </option>
      </select>
    </label>
    <div v-if="skills.length" class="p-row">
      <strong>技能</strong>
      <label v-for="asset in skills" :key="asset.id + asset.revision">
        <input
          type="checkbox"
          :checked="config.skills?.some((row) => row.id === asset.id && row.version === asset.revision)"
          @change="toggleSkill(asset)"
        />
        {{ asset.title }} · v{{ asset.revision }}
      </label>
    </div>
    <div
      v-for="item in config.skills?.filter(
        (skill) => !skills.some((asset) => asset.id === skill.id && asset.revision === skill.version),
      )"
      :key="item.id"
      class="p-between"
    >
      <span>{{ item.id }} · v{{ item.version }} 无法核实</span>
      <Btn class="secondary" @click="config.skills = config.skills?.filter((row) => row.id !== item.id)"
        >移除绑定</Btn
      >
    </div>
    <strong>业务工具</strong>
    <div class="p-row">
      <label v-for="tool in agentTools" :key="tool">
        <input
          type="checkbox"
          :checked="config.tools?.includes(tool)"
          @change="
            config.tools = config.tools?.includes(tool)
              ? config.tools.filter((item) => item !== tool)
              : [...(config.tools ?? []), tool]
          "
        />
        {{ toolLabel(tool) }}
      </label>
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
        <label><input v-model="edge.required" type="checkbox" /> 必经</label>
        <label v-if="edge.inventory || canReviewInventory(edge.basisId)"
          ><input v-model="edge.inventory" type="checkbox" /> 查询库存时允许此助手读取本次库存回执</label
        >
        <p v-if="edge.inventory && !canReviewInventory(edge.basisId)" class="p-error">
          请核对双方的库存查询和回执范围，或取消该选项。
        </p>
        <Btn class="secondary" @click="config.collaborators?.splice(index, 1)">移除</Btn>
      </article>
      <div class="p-row">
        <Btn
          v-for="row in helpers"
          :key="row.basisId"
          class="secondary"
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
