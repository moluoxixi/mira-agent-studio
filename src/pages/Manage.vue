<script setup lang="ts">
import RunEnvironments from '../components/RunEnvironments.vue'
import { ref, computed } from 'vue'
import { Plus, Cpu, Trash2, Settings2, Copy } from '@lucide/vue'
import { roles, effectiveBudget, type Member } from '../../shared/types'
import { admin, act, team, state, page, show, close, confirmAction, intoClipboard, ui, go } from '../studio'
const models = page.value === 'models'
const providers = computed(() => state.value.providers)
const name = ref(team.value.name),
  budget = ref(team.value.budget),
  enabled = ref(team.value.models.filter((id) => providers.value.some((p) => p.id === id))),
  preferred = ref(team.value.defaultModel)
const why = computed(() =>
  ui.pending
    ? '等待当前操作完成'
    : !admin.value
      ? '请联系团队管理员修改设置'
      : models
        ? !enabled.value.includes(preferred.value)
          ? '请启用默认模型或改选一个已启用模型'
          : ''
        : !name.value.trim()
          ? '请填写团队名称'
          : !Number.isInteger(budget.value) || budget.value < 1 || budget.value > 10000
            ? '请输入 1 到 10000 的每日模型调用次数'
            : '',
)
async function save() {
  if (!why.value)
    await act(
      models
        ? { op: 'model.update', models: enabled.value, defaultModel: preferred.value }
        : { op: 'team.update', name: name.value, budget: budget.value },
      '设置已保存',
    )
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
  <header class="page-head web-header">
    <div>
      <h1>{{ models ? '模型与连接' : '团队与权限' }}</h1>
      <p>
        {{ models ? '为新建的 Agent 设置默认模型，管理可选模型' : '管理空间成员、角色和每日模型调用额度' }}
      </p>
    </div>
    <button class="primary" v-if="models && admin && state.me.operator" @click="go('connections')">
      <Settings2 />连接管理
    </button>
    <button class="primary" v-if="!models && admin" @click="show('invite')"><Plus />邀请成员</button>
  </header>
  <div class="manage-grid">
    <div class="stack">
      <template v-if="models">
        <RunEnvironments />
        <div class="box" v-for="p in providers" :key="p.id">
          <div class="row wrap">
            <span class="tile"><Cpu /></span>
            <div class="grow">
              <h3>{{ p.name }}</h3>
              <span class="state-dot" :class="{ live: p.ready }">{{ p.ready ? '已配置' : '未就绪' }}</span>
            </div>
            <span v-if="team.defaultModel === p.id" class="chip purple">默认模型</span>
          </div>
          <div class="model-info">
            <span>运行环境</span>{{ p.provider === 'local' ? '本机推理' : '远程服务' }}<span>模型接口</span
            >{{
              p.provider === 'local'
                ? 'llama.cpp'
                : p.provider === 'chat'
                  ? 'Chat Completions'
                  : 'Open Responses'
            }}
          </div>
          <p v-if="!p.ready" class="info warn">
            {{
              p.provider === 'local'
                ? '还没找到模型文件。请在项目目录执行 npm run model，下载完成后刷新。'
                : '此连接已停用，请联系部署管理员恢复。'
            }}
          </p>
          <div class="hint">
            上下文 {{ p.context.toLocaleString() }} Tokens{{
              p.provider === 'local'
                ? ''
                : ' · 每百万 Token 输入 ¥' + (p.inputPrice || 0) + ' / 输出 ¥' + (p.outputPrice || 0)
            }}
          </div>
          <p v-if="p.id === 'local-4b'" class="hint">
            练习表用此模型验证过。首次使用或切换本机模型时，需要等待权重加载。启用后可在助手编辑页选择。
          </p>
          <div v-if="admin" class="row wrap">
            <label class="row"><input type="checkbox" v-model="enabled" :value="p.id" />团队启用</label>
            <label class="row"
              ><input type="radio" name="default" v-model="preferred" :value="p.id" />设为默认</label
            >
          </div>
        </div>
        <div v-if="admin"><Btn class="primary" :why="why" @click="save">保存设置</Btn></div>
      </template>
      <template v-else>
        <section class="box">
          <h3>
            团队成员 <small>{{ team.members.length }}</small>
          </h3>
          <div v-for="m in team.members" :key="m.id" class="member row">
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
      </template>
    </div>
    <div class="stack">
      <section class="box">
        <div class="row">
          <Settings2 class="purple" :size="18" />
          <h3>{{ models ? '模型接入说明' : '空间设置' }}</h3>
        </div>
        <template v-if="models">
          <p>本机模型无需 API Key。首次运行需要加载模型，空闲后会自动释放。</p>
          <p>
            在「连接管理」中登记 Open Responses、Chat Completions
            模型、MCP、知识库和协作助手。当前账号没有入口时，请联系部署管理员为团队分配资源。
          </p>
          <p class="info">远程模型会收到提示词、消息及选定的技能与资料。启用前请确认数据可以发送到该服务。</p>
        </template>
        <template v-else>
          <template v-if="admin">
            <label class="field"><span>团队名称</span><input v-model="name" maxlength="30" /></label>
            <label class="field"
              ><span>每日模型调用次数上限</span
              ><input type="number" min="1" max="10000" v-model.number="budget"
            /></label>
          </template>
          <div v-else>{{ team.name }}</div>
          <div class="stack small">
            <div class="row">
              <small>今日模型调用</small
              ><small class="push">{{ state.today }} / {{ effectiveBudget(team) }}</small>
            </div>
            <progress :max="effectiveBudget(team)" :value="state.today" />
            <small v-if="team.ceiling"
              >平台每日上限 {{ team.ceiling }} 次，按平台与团队上限的较小值执行。</small
            >
            <small
              >按实际模型请求计次，含试跑和已发出的失败请求。等待审批不计次，按服务器时间零点重置。</small
            >
            <div class="row wrap">
              <button class="text-btn" v-if="state.me.operator" @click="go('platform')">平台管理</button>
              <button class="text-btn" @click="go('usage')">用量与预算</button
              ><button v-if="admin" class="text-btn" @click="go('reviews')">审核设置</button>
            </div>
          </div>
          <div v-if="admin"><Btn class="primary" :why="why" @click="save">保存设置</Btn></div>
        </template>
        <div class="row hint wrap">
          团队 ID <code>{{ team.id }}</code><Btn class="ico" tip="复制团队 ID" @click="intoClipboard(team.id)"
            ><Copy
          /></Btn>
        </div>
      </section>
    </div>
  </div>
</template>
<style scoped>
.manage-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(310px, 1fr);
  align-items: start;
  gap: 20px;
}
.box {
  border-radius: 15px;
  border: 1px solid var(--line);
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.box p {
  font-size: 13px;
  line-height: 1.9;
}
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
.model-info {
  background: #f8f9fb;
  border-radius: 9px;
  padding: 13px 16px;
  font-size: 13px;
  display: grid;
  grid-template-columns: 80px 1fr;
  gap: 9px;
}
.model-info span {
  color: var(--soft);
}
progress {
  height: 7px;
  width: 100%;
  accent-color: var(--purple);
}
@media (max-width: 980px) {
  .manage-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
