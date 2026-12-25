<script setup lang="ts">
import type { Skill } from '@mira/contracts/skills'
import { roles } from '@mira/domain/types'
import { team } from '../../../../../composables/useSession'
import { employeeLabel, postOnly } from '../../skillAccess'
import type { useSkillAudience } from '../../composables/useSkillAudience'
const props = defineProps<{
  skill?: Skill
  acl: ReturnType<typeof useSkillAudience>
  agentId?: string
  adding: boolean
}>()
const {
  ownerName,
  agentIds,
  employeeIds,
  mode,
  byAgent,
  byEmployee,
  employees,
  editors,
  rights,
  grants,
  toggleRight,
  access,
} = props.acl
</script>
<template>
  <div class="stack">
    <label class="field">
      <span>使用范围</span>
      <select v-model="mode">
        <option v-if="!skill || skill.scope === 'personal'" value="personal">个人 · 仅自己试跑</option>
        <option value="team">团队共享</option>
        <option value="agent">指定 Agent</option>
        <option value="employee">指定工号</option>
        <option value="both">同时指定 Agent 和工号</option>
      </select>
    </label>
    <p v-if="mode === 'team'" class="hint">团队编辑者及以上成员可以查看和导出所有版本。</p>
    <template v-if="access.scope === 'restricted'">
      <div v-if="byAgent" class="stack small" role="group" aria-label="指定 Agent">
        <div class="field-name">
          指定 Agent<b>已选 {{ agentIds.length }}</b>
        </div>
        <div class="targets" v-if="team.agents.length">
          <label v-for="a in team.agents" :key="a.id" class="web-check">
            <input type="checkbox" v-model="agentIds" :value="a.id" />
            {{ a.draft.name }}{{ a.id === agentId ? '（当前）' : '' }}
          </label>
        </div>
        <p class="hint" v-if="!team.agents.length || (adding && !agentId)">
          请先保存 Agent 草稿，再指定使用范围。
        </p>
      </div>
      <div v-if="byEmployee" class="stack small" role="group" aria-label="指定工号">
        <div class="field-name">
          指定工号<b>已选 {{ employeeIds.length }}</b>
        </div>
        <div class="targets" v-if="employees.length">
          <label v-for="m in employees" :key="m.id" class="web-check">
            <input type="checkbox" v-model="employeeIds" :value="m.id" />
            {{ employeeLabel(m) }}
          </label>
        </div>
        <p class="hint" v-else>请先在「人员与岗位」创建数字员工。</p>
        <p class="info">{{ byAgent ? 'Agent 和工号必须同时匹配。' : '' }}{{ postOnly }}</p>
      </div>
      <div class="stack small">
        <div class="field-name">
          成员权限<b>负责人 · {{ ownerName }}</b>
        </div>
        <p class="hint">
          负责人默认拥有全部权限。编辑、复制导出和转授权会同时开通阅读，取消阅读也会收回这三项。转授权可管理范围和启停。发布另需团队发布人或管理员角色。
        </p>
        <div v-if="editors.length" class="grants">
          <div v-for="m in editors" :key="m.id" class="stack small" role="group" :aria-label="m.name">
            <div class="row wrap">
              <strong>{{ m.name }}</strong><small>{{ roles[m.role] }} · {{ m.id.slice(-5) }}</small>
            </div>
            <div class="rights">
              <label v-for="(label, key) in rights" :key="key" class="web-check">
                <input
                  type="checkbox"
                  :checked="grants[key]?.includes(m.id)"
                  :aria-label="m.name + ' · ' + label"
                  @change="toggleRight(m.id, key)"
                />{{ label }}
              </label>
            </div>
          </div>
        </div>
        <p v-else class="hint">暂无其他真人编辑者、发布人或管理员可授权。</p>
      </div>
    </template>
  </div>
  <p class="hint" v-if="skill">已绑定的 Agent 仍使用原版本。使用范围和成员权限对所有版本生效。</p>
  <p v-if="mode === 'personal'" class="hint">仅自己试跑。正式发布 Agent 前，请选择团队共享或指定对象。</p>
</template>
<style scoped>
.targets,
.grants {
  border: 1px solid var(--line);
  border-radius: 10px;
  max-height: 240px;
  overflow: auto;
}
.targets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr));
  padding: 6px;
}
.targets label {
  padding: 7px;
}
.grants > div {
  padding: 12px;
}
.grants > div + div {
  border-top: 1px solid var(--line);
}
.rights {
  display: grid;
  grid-template-columns: repeat(4, 1fr) 1.4fr 1.2fr;
  gap: 10px;
}
@media (max-width: 580px) {
  .rights {
    grid-template-columns: repeat(auto-fit, minmax(84px, 1fr));
  }
}
</style>
