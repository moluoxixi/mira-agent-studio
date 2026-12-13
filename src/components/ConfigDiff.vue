<script setup lang="ts">
import { environmentsOf, modeNames } from '../../shared/execution'
import { computed } from 'vue'
import { configDiff, type AgentConfig } from '../../shared/types'
import { team, modelName } from '../studio'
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
    执行模式: modeNames[c.execution || 'answer'],
    运行环境:
      environmentsOf(team.value).find((e) => e.id === (c.environment || 'standard'))?.name || '不可用',
    运行前审批: c.approve ? '需要独立审批' : '遵循团队规则',
    描述: c.description,
    角色提示词: c.prompt,
    模型: modelName(c.model),
    Skills: c.skills
      .map((b) => (team.value.skills.find((s) => s.id === b.id)?.name || '已移除') + ' v' + b.v)
      .join('\n'),
    MCP: c.services
      .map((b) => {
        const s = team.value.services.find((s) => s.id === b.id)
        return (
          (s?.name || '已移除') +
          ' · ' +
          b.caps.map((id) => s?.capabilities.find((c) => c.id === id)?.name || '已撤销').join('、')
        )
      })
      .join('\n'),
    '协作 Agent': c.links
      ?.map(
        (l) =>
          (team.value.agents.find((a) => a.id === l.id)?.draft.name ||
            team.value.directory?.find((a) => a.id === l.id)?.name ||
            '已移除') +
          ' · ' +
          (l.v < 100000 ? 'v' + l.v : '外部版本') +
          ' · ' +
          l.brief +
          (l.review ? ' · 需人工确认' : ''),
      )
      .join('\n'),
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
