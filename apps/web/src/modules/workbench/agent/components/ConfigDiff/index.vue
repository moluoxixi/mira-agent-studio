<script setup lang="ts">
import { releaseBindings } from '../../release-details'
import { computed } from 'vue'
import { configDiff } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import { team, modelName } from '../../../../../composables/useSession'
const props = defineProps<{
  before?: AgentConfig
  after: AgentConfig
  beforeLabel?: string
  afterLabel?: string
}>()
function lines(c?: AgentConfig) {
  if (!c) return {}
  return {
    名称: c.name,
    查询依据: c.requireLookup ? '须取得本轮查询结果' : '按任务需要',
    回复方式: c.delivery === 'complete' ? '整段返回' : '流式返回 · SSE',
    ...releaseBindings(team.value, c),
    执行模式:
      c.execution === 'flow'
        ? '先按顺序协作和读取资料，再分步处理'
        : c.execution === 'auto'
          ? '按任务分步选择已授权能力'
          : '读取已选资料，业务工具由使用者选择',
    运行前审批: c.approve ? '需要独立审批' : '遵循团队规则',
    描述: c.description,
    角色提示词: c.prompt,
    模型: modelName(c.model),
    示例问题: c.starter,
    头像: '头像 ' + (c.icon + 1),
  }
}
const old = computed<Record<string, string | undefined>>(() => lines(props.before))
const next = computed<Record<string, string | undefined>>(() => lines(props.after))
const diff = computed(() => configDiff(props.before, props.after))
</script>
<template>
  <div class="stack small">
    <p class="hint" v-if="before && !diff.length">与比较版本的配置一致。</p>
    <template v-for="(_, label) in next">
      <div class="delta" v-if="(before && diff.includes(label)) || (!before && next[label])">
        <strong>{{ label }}</strong>
        <div class="prior" v-if="before">
          <span>{{ beforeLabel || '之前' }}</span>{{ old[label] || '未设置' }}
        </div>
        <div class="now">
          <span>{{ afterLabel || (before ? '本次' : '配置') }}</span>{{ next[label] || '未设置' }}
        </div>
      </div>
    </template>
  </div>
</template>
<style scoped>
.delta {
  font-size: 13px;
  display: grid;
  gap: 5px;
  overflow-wrap: anywhere;
}
.delta > div {
  white-space: pre-wrap;
  line-height: 1.7;
  padding: 9px 12px;
  border-radius: 8px;
}
.delta span {
  font-size: 12px;
  display: inline-block;
  margin-right: 12px;
  opacity: 0.8;
}
.prior {
  background: #fff1ed;
  color: #944438;
}
.now {
  background: #eaf8f3;
  color: #246952;
}
</style>
