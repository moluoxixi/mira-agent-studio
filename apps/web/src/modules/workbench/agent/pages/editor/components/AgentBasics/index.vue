<script setup lang="ts">
import { computed, ref } from 'vue'
import { PenLine, Cpu } from '@lucide/vue'
import type { AgentConfig } from '@mira/contracts/agents'
import type { Model } from '@mira/contracts/models'
import { team } from '../../../../../../../composables/useSession'
import Avatar from '../../../../../../../components/Avatar/index.vue'
import Modal from '../../../../../../../components/Modal/index.vue'
import ExecutionRules from '../ExecutionRules/index.vue'
import { harnessNames, sandboxNames } from '@mira/domain/execution'
import type { Environment } from '@mira/contracts/execution'
const { config, models, environments, profile } = defineProps<{
  config: AgentConfig
  models: Model[]
  environments: Environment[]
  profile?: Environment
}>()
const avatar = ref(false)
const selectedModel = computed(() => models.find((m) => m.id === config.model))
const replies = { stream: '流式返回 · SSE', complete: '整段返回' } as const
const delivery = computed(() => config.delivery || 'stream')
const envId = computed({
  get: () => config.environment || 'standard',
  set: (v) => {
    config.environment = v
  },
})
function selectIcon(i: number) {
  config.icon = i - 1
  avatar.value = false
}
</script>
<template>
  <section class="stack">
    <div class="row wrap">
      <h3>基本信息</h3>
      <small>所属团队 · {{ team.name }}</small>
    </div>
    <div class="row name-line">
      <button class="avatar-picker" title="选择头像" aria-label="选择头像" @click="avatar = true">
        <Avatar :icon="config.icon" :size="62" /><span><PenLine :size="11" /></span>
      </button>
      <label class="field grow"
        ><span
          >Agent 名称<i class="req">*</i><b>{{ config.name.length }} / 36</b></span
        ><input maxlength="36" v-model="config.name" placeholder="例如，门店交接助手"
      /></label>
    </div>
    <label class="field"
      ><span>描述</span
      ><input v-model="config.description" maxlength="180" placeholder="用一句话说明它能做什么"
    /></label>
    <label class="field"
      ><span>模型</span>
      <div class="model-pick">
        <Cpu :size="17" /><select v-model="config.model" :title="selectedModel?.name">
          <option v-if="!selectedModel" :value="config.model">
            {{ models.length ? '原模型不可用，请重新选择' : '暂无授权模型，请联系管理员' }}
          </option>
          <option v-for="m in models" :key="m.id" :value="m.id">
            {{ m.name }} · {{ m.provider === 'local' ? '本地' : '远程' }}{{ m.ready ? '' : '（未就绪）' }}
          </option>
        </select>
      </div></label
    >
    <div class="execution">
      <div class="row wrap"><strong>回复方式</strong><small>随版本发布</small></div>
      <div class="options" role="group" aria-label="回复方式">
        <button
          type="button"
          v-for="(label, id) in replies"
          :key="id"
          :aria-pressed="delivery === id"
          @click="config.delivery = id"
        >
          {{ label }}
        </button>
      </div>
      <p>
        {{
          delivery === 'complete'
            ? '等待时只显示进度。回答完成并通过必要的核验后，一次展示正文。'
            : '有可公开的回答时逐段显示。需整篇核验或模型只返回最终结果时，会一次显示。'
        }}
      </p>
      <label class="field"
        ><span>运行环境</span>
        <select v-model="envId" :title="profile?.name">
          <option v-if="!environments.some((env) => env.id === envId)" :value="envId">
            原环境不可用，请重新选择
          </option>
          <option v-for="env in environments" :value="env.id" :key="env.id">
            {{ env.name }} · {{ harnessNames[env.engine] }}{{ env.id === 'standard' ? '（默认）' : ''
            }}{{ env.enabled ? '' : '（已停用）' }}
          </option>
        </select>
      </label>
      <p v-if="!profile?.enabled" class="danger-text">请联系管理员启用环境，或选择其他可用环境。</p>
      <p v-else>
        {{ profile.sandbox ? sandboxNames[profile.sandbox] : '团队沙箱' }} ·
        {{ harnessNames[profile.engine] }} · v{{ profile.revision }} · 最多 {{ profile.steps }} 轮 <br />{{
          profile.enforceAll ? '全部调用' : '自动调用'
        }}
        ·
        {{
          profile.allowTools
            ? '可申请 MCP 操作'
            : profile.enforceAll
              ? '不允许使用工具'
              : '不允许自动使用工具'
        }}
        ·
        {{ profile.allowExternal ? '允许已登记的外部连接' : '仅本地' }}
        <span v-if="!profile.enforceAll" class="manual-note">手动选择工具时仍需单独授权。</span>
      </p>
      <ExecutionRules :config="config" />
      <label class="row" v-if="!team.approveTasks"
        ><input type="checkbox" v-model="config.approve" />正式运行前需要另一人审批</label
      >
      <p v-else>团队已要求所有正式运行先审批。</p>
    </div>
  </section>
  <Modal v-if="avatar" title="选择头像" :exit="() => (avatar = false)">
    <div class="avatar-grid">
      <button
        v-for="i in 12"
        :key="i"
        :aria-label="'头像 ' + i"
        @click="selectIcon(i)"
        :class="{ on: config.icon === i - 1 }"
      >
        <Avatar :icon="i - 1" :size="60" />
      </button>
    </div>
  </Modal>
</template>
<style scoped>
.execution {
  display: grid;
  gap: 10px;
  font-size: 13px;
}
.execution p {
  font-size: 12px;
  color: var(--soft);
  line-height: 1.7;
}
.options {
  display: flex;
  gap: 4px;
  padding: 4px;
  border-radius: 10px;
  background: #f4f5f9;
}
.options button {
  flex: 1;
  min-width: 0;
  height: 32px;
  font-size: 13px;
  border-radius: 7px;
  color: var(--soft);
}
.options button[aria-pressed='true'] {
  background: white;
  color: var(--purple);
  font-weight: 600;
  box-shadow: 0 1px 4px #1c215219;
}
.name-line {
  gap: 16px;
  align-items: flex-end;
}
.avatar-picker {
  position: relative;
}
.avatar-picker span {
  background: white;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  position: absolute;
  bottom: -4px;
  right: -3px;
  color: var(--purple);
  box-shadow: 0 1px 5px #28255b26;
}
.model-pick {
  position: relative;
}
.model-pick > svg {
  position: absolute;
  left: 12px;
  top: 12px;
  color: var(--purple);
  pointer-events: none;
}
.model-pick select {
  padding-left: 37px;
}
.avatar-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 13px;
  place-items: center;
}
.avatar-grid button {
  border: 2px solid transparent;
  border-radius: 22px;
  padding: 3px;
}
.avatar-grid button:is(:hover, .on) {
  border-color: var(--purple);
}
@media (max-width: 800px) {
  .avatar-grid {
    gap: 6px;
  }
  .avatar-grid svg {
    width: 48px;
    height: 48px;
  }
}
</style>
