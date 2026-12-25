<script setup lang="ts">
import { ref, computed } from 'vue'
import { Plus, Trash2, Settings2 } from '@lucide/vue'
import { roles, effectiveBudget } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { admin } from '../../../permissions/access'
import { act } from '../../../composables/useWorkspace'
import { team, state } from '../../../composables/useSession'
import { show, close, confirmAction, intoClipboard, ui } from '../../../composables/useUi'
import { go } from '../../../router/navigation'
import EnterpriseDirectory from './components/EnterpriseDirectory/index.vue'
import SettingsLayout from '../../../components/SettingsLayout/index.vue'
const name = ref(team.value.name),
  budget = ref(team.value.budget)
const why = computed(() =>
  ui.pending
    ? '正在处理，请等待当前操作完成'
    : !admin.value
      ? '请联系团队管理员修改设置'
      : !name.value.trim()
        ? '请填写团队名称'
        : !Number.isInteger(budget.value) || budget.value < 1 || budget.value > 10000
          ? '请输入 1 到 10000 的每日模型调用次数'
          : '',
)
async function save() {
  if (!why.value) await act({ op: 'team.update', name: name.value, budget: budget.value }, '设置已保存')
}
function remove(m: Member) {
  confirmAction(
    '移除团队成员？',
    '移除后，' + m.name + ' 无法访问本团队，名下的团队资源将转给管理员。',
    async () => {
      if (await act({ op: 'member.remove', id: m.id }, '成员已移除')) close()
    },
    '确认移除',
    true,
  )
}
async function change(e: Event, m: Member) {
  const el = e.target as HTMLSelectElement,
    role = el.value
  el.value = m.role
  await act({ op: 'member.update', id: m.id, role }, '角色已更新')
}
function transfer(m: Member) {
  confirmAction(
    '确认移交团队管理权限？',
    '移交给「' +
      m.name +
      '」后，你将变为发布人，原有邀请码失效。双方旧对话将按原权限隔离。请先导出需要保留的内容。',
    async () => {
      if (await act({ op: 'team.transfer', id: m.id }, '已完成团队管理权限移交')) close()
    },
    '确认移交',
    true,
  )
}
function expire() {
  confirmAction(
    '撤销全部待用邀请码？',
    '此前尚未使用的邀请码将全部失效，已加入的成员不受影响。',
    async () => {
      if (await act({ op: 'invites.cancel' }, '已撤销待用邀请')) close()
    },
    '撤销邀请',
    true,
  )
}
</script>

<template>
  <SettingsLayout
    title="团队与权限"
    detail="管理空间成员、角色和每日模型调用额度"
    aside="空间设置"
    :team="team.id"
    @copy="intoClipboard(team.id)"
  >
    <template #actions
      ><button class="primary" v-if="admin" @click="show('invite')"><Plus />邀请成员</button></template
    >
    <EnterpriseDirectory v-if="admin && state.enterprise?.enabled" />
    <section class="box">
      <h3>
        团队成员 <small>{{ team.members.length }}</small>
      </h3>
      <div v-for="m in team.members" :key="m.id" class="member row wrap">
        <span class="profile-art">{{ m.name.charAt(0) }}</span>
        <div class="grow">
          <strong>{{ m.name }}</strong>
          <span class="hint">{{ m.id === state.me.id ? '（我）' : '' }}</span>
          <div class="hint">{{ m.digital ? '数字员工' : '真人成员' }} · {{ m.id.slice(-5) }}</div>
        </div>
        <Btn
          v-if="m.digital"
          class="text-btn"
          :why="m.staffVisible ? '' : '请管理员指定你为主管或授予个人委托权限后上岗'"
          @click="go('staff/' + m.id + '/' + team.id)"
          >查看岗位</Btn
        >
        <template v-else-if="admin && m.role !== 'owner'">
          <select :aria-label="m.name + '的角色'" :value="m.role" @change="change($event, m)">
            <option v-for="r in ['member', 'editor', 'publisher'] as const" :value="r">
              {{ roles[r] }}
            </option>
          </select>
          <Btn v-if="m.role === 'publisher'" class="ico" tip="移交团队管理权限" @click="transfer(m)"
            ><Settings2
          /></Btn>
          <Btn class="ico" tip="移除成员" @click="remove(m)"><Trash2 /></Btn>
        </template>
        <span v-else class="chip">{{ roles[m.role] }}</span>
      </div>
      <div class="row wrap" v-if="admin">
        <button class="text-btn" @click="expire">撤销待用邀请码</button
        ><button class="text-btn push" @click="show('join')">加入其他团队</button>
      </div>
    </section>
    <div class="box">
      <div class="row"><h3>成员权限</h3></div>
      <p class="muted">
        使用者可以运行获准的在线助手。编辑者可以编辑团队草稿、创建技能并试跑。发布人还可发布、回滚和下架。管理员可以管理成员、模型和
        MCP 授权。
      </p>
    </div>
    <template #aside>
      <template v-if="admin">
        <label class="field"><span>团队名称</span><input v-model="name" maxlength="30" /></label>
        <label class="field"
          ><span>每日模型调用次数上限</span><input type="number" min="1" max="10000" v-model.number="budget"
        /></label>
      </template>
      <div v-else>{{ team.name }}</div>
      <div class="stack small">
        <div class="row">
          <small>今日模型调用</small
          ><small class="push">{{ state.today }} / {{ effectiveBudget(team) }}</small>
        </div>
        <progress :max="effectiveBudget(team)" :value="state.today" />
        <small v-if="team.ceiling">平台每日上限 {{ team.ceiling }} 次，按平台与团队上限的较小值执行。</small>
        <small>按实际模型请求计次，含试跑和已发出的失败请求。等待审批不计次，按服务器时间零点重置。</small>
        <div class="row wrap">
          <button class="text-btn" v-if="state.me.operator" @click="go('platform')">平台管理</button>
          <button class="text-btn" @click="go('usage')">用量与预算</button
          ><button v-if="admin" class="text-btn" @click="go('reviews')">审核设置</button>
        </div>
      </div>
      <div v-if="admin"><Btn class="primary" :why="why" @click="save">保存设置</Btn></div>
    </template>
  </SettingsLayout>
</template>
<style scoped>
.member {
  border-bottom: 1px solid var(--line);
  padding-bottom: 16px;
}
.member strong {
  overflow-wrap: anywhere;
}
.member select {
  width: auto;
  height: 33px;
  font-size: 13px;
}
progress {
  height: 7px;
  width: 100%;
  accent-color: var(--purple);
}

.member select {
  max-width: 100%;
}
</style>
