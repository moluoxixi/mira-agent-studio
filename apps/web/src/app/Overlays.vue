<script setup lang="ts">
import { EnterpriseNotice } from '../features/governance/ui'
import { RecoveryHandover } from '../features/recovery/ui'
import { computed, ref } from 'vue'
import { Copy, Download } from '@lucide/vue'
import { download } from './web'
import practiceTable from '../../../../examples/交接练习.csv?raw'
import practicePolicy from '../../../../examples/门店交接细则.md?raw'
import { starters } from '../features/agents/public'
import { isEditor, roles, liveOf, emptyConfig } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'
import {
  ui,
  state,
  team,
  api,
  attempt,
  switchTeam,
  act,
  close,
  refresh,
  go,
  leave,
  intoClipboard,
  toast,
  init,
  show,
} from './studio'
import Modal from '../shared/ui/Modal.vue'
import { Chat } from '../features/workroom/ui'
function downloadPractice(kind: 'csv' | 'md') {
  if (kind === 'csv') download('交接练习.csv', '\uFEFF' + practiceTable, 'text/csv;charset=utf-8')
  else download('门店交接细则.md', practicePolicy, 'text/markdown;charset=utf-8')
}
const d = ui.dialog,
  p = ui.payload
const a = team.value.agents.find((a) => a.id === p?.id)
const title = a && p?.mode === 'live' ? liveOf(a)?.config.name : a?.draft.name
const titles: Record<string, string> = {
  confirm: p?.title,
  guide: '使用指南',
  trial: title || '试跑 Agent',
  profile: '个人资料',
  password: '修改密码',
  newTeam: '创建团队',
  join: '加入团队',
  invite: '邀请成员',
  login: '切换账号',
  logout: '退出账号',
  transfer: '移交负责人',
}
const buttons: Record<string, string> = {
  confirm: p?.label || '确定',
  guide: '知道了',
  profile: '保存',
  password: '更新密码',
  newTeam: '创建团队',
  join: '加入',
  invite: '生成邀请码',
  login: '登录',
  logout: '退出',
  transfer: '确认移交',
}
const name = ref(d === 'profile' ? state.value.me.name : ''),
  login = ref(''),
  password = ref(''),
  currentPass = ref(''),
  confirmPass = ref(''),
  role = ref<Role>('member'),
  invite = ref(''),
  recipient = ref('')
const why = computed(() => {
  if (ui.pending) return '正在处理，请等待当前操作完成'
  if (['newTeam', 'profile', 'join'].includes(d) && !name.value.trim())
    return d === 'join' ? '填入管理员提供的一次性邀请码' : '填写名称后即可保存'
  if (d === 'login' && !login.value.trim()) return '输入已绑定的账号后登录'
  if (login.value && password.value.length < 10) return '请输入至少 10 位密码'
  if (
    d === 'password' &&
    (!currentPass.value || password.value.length < 10 || confirmPass.value !== password.value)
  )
    return '请填写原密码，并两次输入一致的新密码（至少 10 位）'
  if (d === 'transfer' && !recipient.value) return '请选择一位编辑者或发布人。暂无候选时，请先邀请成员'
  return ''
})
function createExample() {
  if (!leave()) return
  ui.copy = { ...emptyConfig(team.value.defaultModel), ...starters[0] }
  go('edit/new', true)
}
async function revoke() {
  await attempt(async () => {
    await api('revoke')
    toast('已注销其他登录会话')
  })
}
async function submit() {
  if (why.value) return
  if (d === 'confirm') {
    await p.action()
    return
  }
  if (d === 'newTeam' || d === 'join') {
    if (!leave()) return
    const id = await act({
      op: d === 'join' ? 'team.join' : 'team.create',
      name: name.value,
      code: name.value,
    })
    if (id) {
      ui.dirty = false
      await switchTeam(id)
      toast(d === 'join' ? '已加入团队' : '已创建团队')
    }
    return
  }
  if (d === 'transfer') {
    if (await act({ op: 'agent.transfer', id: a!.id, rev: a!.rev, owner: recipient.value }, '已移交负责人'))
      close()
    return
  }
  if (d === 'invite' && !invite.value) {
    invite.value = (await act({ op: 'invite', role: role.value })) || ''
    return
  }
  if (d === 'password') {
    await attempt(async () => {
      await api('password', { current: currentPass.value, password: password.value })
      close()
      toast('密码已更新，其他会话已退出')
    })
    return
  }
  if (d === 'profile') {
    await attempt(async () => {
      await api('profile', { name: name.value, login: login.value, password: password.value })
      await refresh()
      close()
      toast('个人资料已更新')
    })
    return
  }
  if (d === 'login' || d === 'logout') {
    if (!leave()) return
    await attempt(async () => {
      if (d === 'login') await api('login', { login: login.value, password: password.value })
      else await api('logout')
      localStorage.removeItem('miraTeam')
      go('home', true)
      await init()
      toast(d === 'login' ? '登录成功' : '已退出当前账号')
    })
    return
  }
  close()
}
</script>
<template>
  <Modal
    :title="titles[d]"
    :width="d === 'trial' ? 590 : d === 'guide' ? 575 : 465"
    :side="d === 'trial'"
    :flush="d === 'trial'"
  >
    <Chat v-if="d === 'trial' && a" :agent="a" :mode="p.mode" />
    <div class="stack" v-else>
      <p v-if="d === 'confirm'">{{ p.description }}</p>
      <template v-if="d === 'guide'">
        <div class="info" v-if="!state.inviteOnly">
          <strong>Mira Studio · 本机工作空间</strong
          >初始团队包含示例助手和模拟业务资料。对话由实际模型生成，数据保存在当前部署中。切换到区域督导团队即可从空白开始。
        </div>
        <div class="info" v-else>
          <strong>Mira Studio · 团队工作空间</strong
          >每个团队独立管理助手和授权。请通过左上角切换团队，或使用邀请码加入其他团队。
        </div>
        <div class="prose">
          <strong>怎样创建第一个 Agent？</strong>
          <p>
            在「Agent 中心」点「创建 Agent」，填写名称和
            Soul（角色提示词），也可以在「从模板选择」中使用示例。选择运行环境和回复方式。流式会尽早显示可公开的回答，整段会在完成后显示全文。点示例问题并发送，平台先保存草稿。
          </p>
          <button v-if="isEditor(state.role)" class="text-btn" @click="createExample">
            用「交接核对助手」创建草稿
          </button>
        </div>
        <div class="prose">
          <strong>怎么安排数字员工跟进工作？</strong>
          <p>
            管理员在「数字员工」建档，选一位真人主管和已发布的
            Agent。试岗时可以添加岗位记忆、交办任务、核对结果。确认上岗后，再启用周期计划或授权成员提交个人委托。
          </p>
          <button class="text-btn" @click="go('staff')">打开数字员工</button>
        </div>
        <div class="prose">
          <strong>怎样给 Agent 添加能力？</strong>
          <p>
            在「Skills 中心」手动编写或用 AI
            起草步骤。点「查看文件」可切换版本，从左侧文件树选择正文、脚本、模板和附件。脚本只作为文件保存。
          </p>
          <p>
            在「MCP 服务」接入已有服务，或从业务接口文档生成新工具。管理员核对工具并授权。在 Agent
            编辑页选择具体工具、技能版本和协作 Agent。
          </p>
          <p>
            默认由使用者选择本轮工具。需要 Agent
            自己分步办理时，在「调用与复核规则」中开启按任务选择能力，按需设置协作顺序。外部工具仍需另一人审批。
          </p>
        </div>
        <div class="prose">
          <strong>为什么有的同事能查到更多资料？</strong>
          <p>
            整套 Mira
            共用一个知识库。每次检索按调用人的团队、岗位和文档授权执行，勾选知识库不会获得额外权限。外部来源只支持整库检索时，管理员必须先核对资料范围和获准名单。不同人员只能看部分文件时，请使用支持文档隔离的来源。
          </p>
        </div>
        <div class="prose">
          <strong>没有自己的资料，怎样练习？</strong>
          <p>
            在「Skills 中心」创建 Skill
            时点「填入交接示例」。请管理员把下方的虚构制度导入练习企业已接入的知识库，确认参与者有权读取，核准检索问题的外发范围。编辑助手时绑定技能和知识库。
          </p>
          <p v-if="state.providers.some((p) => p.id === 'local-4b' && p.ready)">
            这份表格用 Qwen3.5-4B 验证过。<span v-if="!team.models.includes('local-4b')"
              >请管理员先在「模型与连接」中勾选该模型的「团队启用」并保存。</span
            >在编辑页选用该模型，试跑后发布。
          </p>
          <p>
            发布后在「对话工作台」上传练习表，问「逐行检查交接信息，列出需要补充的字段」。核对第一行复核人是小张，第二行只缺复核人，第三行只有盘点任务。
          </p>
          <div class="row wrap">
            <button class="secondary sm" @click="downloadPractice('md')"><Download />交接制度 · MD</button>
            <button class="secondary sm" @click="downloadPractice('csv')"><Download />练习表 · CSV</button>
          </div>
        </div>
        <div class="prose">
          <strong>如何与团队协作？</strong>
          <p>
            管理员在「团队与权限」生成一次性邀请码。{{
              state.inviteOnly
                ? '新成员在登录页凭码注册，已有账号可直接加入。'
                : '在同一台电脑的其他浏览器配置中加入。'
            }}编辑者可提交审核，发布人选择使用范围并发布。快速试跑的对话只保留在当前窗口。工作台里的正式对话、提取的文件文字与回答会保存在你的账号下。
          </p>
        </div>
        <div class="prose">
          <strong>怎样安排定时任务和复用资源？</strong>
          <p>
            打开「对话工作台」，选择已发布的
            Agent。输入框下方可添加文件、设置执行时间或申请审批。「任务中心」可停止、查看或重试。通过「资源广场」贡献审核后的资源副本。
          </p>
        </div>
        <div class="prose">
          <strong>怎样确认运行有隔离？</strong>
          <p>
            管理员可在「运行环境」点「本机联验」检查沙箱、Harness
            和模型。打开「运行记录」并展开一条记录，查看独立工作区编号、策略检查和回收状态。工作区回收后，你的正式对话仍会保留。
          </p>
          <button v-if="state.me.operator" class="text-btn" @click="go('platform')">
            进入平台管理，运行隔离自检
          </button>
        </div>
        <div class="prose" v-if="!state.inviteOnly">
          <strong>如何保留工作空间？</strong>
          <p>
            初次访问自动创建本地账号。请在个人资料中绑定登录名和密码。清除浏览器数据或更换浏览器后，可以登录原账号找回团队。
          </p>
        </div>
      </template>
      <label class="field" v-if="d === 'newTeam'"
        ><span>团队名称</span
        ><input
          maxlength="30"
          autofocus
          placeholder="例如，商品运营团队"
          v-model="name"
          @keydown.enter="submit"
      /></label>
      <p v-if="d === 'newTeam'" class="hint">
        创建一个空白空间，你将成为该团队的管理员。其他团队的数据不会自动复制进来。
      </p>
      <label class="field" v-if="d === 'join'"
        ><span>一次性邀请码</span
        ><input v-model="name" autofocus placeholder="粘贴管理员提供的邀请码" @keydown.enter="submit"
      /></label>
      <template v-if="d === 'invite'">
        <div class="info" v-if="invite">
          邀请码仅限使用一次，24 小时内有效。{{
            state.inviteOnly
              ? '新成员可在登录页用它注册。已有账号可从「切换团队」中选择「加入团队」。'
              : '对方可在本机其他浏览器会话中从团队切换菜单选择「加入团队」。'
          }}
        </div>
        <div class="row" v-if="invite">
          <code class="code">{{ invite }}</code><button class="secondary" @click="intoClipboard(invite)">
            <Copy />复制
          </button>
        </div>
        <template v-else>
          <p>邀请新成员加入「{{ team.name }}」，选择他们在团队中的权限。</p>
          <label
            class="pick-item"
            v-for="r in ['member', 'editor', 'publisher'] as const"
            :class="{ on: r === role }"
            ><input type="radio" v-model="role" :value="r" />
            <div>
              <strong>{{ roles[r] }}</strong>
              <p class="hint">
                {{
                  r === 'member'
                    ? '使用获准的在线助手，评价自己的运行结果'
                    : r === 'editor'
                      ? '创建和编辑助手、维护技能、试跑草稿'
                      : '包括编辑者权限，可发布、回滚和下架'
                }}
              </p>
            </div></label
          >
        </template>
      </template>
      <template v-if="d === 'transfer'">
        <p>转交后，新负责人可使用此助手，包括「仅负责人」的在线版本。</p>
        <label class="field"
          ><span>新负责人</span
          ><select v-model="recipient">
            <option value="">选择负责人</option>
            <option
              v-for="m in team.members.filter((m) => m.id !== a?.owner && isEditor(m.role))"
              :value="m.id"
            >
              {{ m.name }} · {{ roles[m.role] }} · {{ m.id.slice(-5) }}
            </option>
          </select></label
        >
      </template>
      <template v-if="d === 'password'">
        <label class="field"
          ><span>原密码</span
          ><input type="password" autocomplete="current-password" maxlength="128" v-model="currentPass"
        /></label>
        <label class="field"
          ><span>新密码</span
          ><input
            type="password"
            autocomplete="new-password"
            maxlength="128"
            v-model="password"
            placeholder="至少 10 位字符"
        /></label>
        <label class="field"
          ><span>再次输入新密码</span
          ><input type="password" autocomplete="new-password" maxlength="128" v-model="confirmPass"
        /></label>
        <p class="hint">更新后，其他登录会话将自动退出。</p>
      </template>
      <template v-if="d === 'profile'">
        <RecoveryHandover />
        <EnterpriseNotice :key="team.id" />
        <label class="field"><span>显示名称</span><input v-model="name" maxlength="24" /></label>
        <div class="row hint wrap">
          成员 ID <code>{{ state.me.id }}</code><Btn
            class="ico"
            tip="复制成员 ID"
            @click="intoClipboard(state.me.id)"
            ><Copy /></Btn
          ><span v-if="state.me.operator" class="pill accent">部署管理员</span>
        </div>
        <template v-if="state.me.login"
          ><p class="info">{{ state.me.sso ? '企业身份登录' : '已绑定登录账号 ' + state.me.login }}</p>
          <div class="row wrap">
            <button v-if="!state.me.sso" class="text-btn" @click="show('password')">修改密码</button>
            <button class="text-btn" @click="revoke">退出其他登录会话</button>
          </div></template
        >
        <div v-else class="info">
          当前账号仅保存在这个浏览器会话中。可自选登录名和密码，以便从同一台电脑的其他浏览器登录。
        </div>
      </template>
      <p v-if="d === 'login' && !state.me.login" class="info warn">
        当前账号未绑定登录名，切换后无法从当前浏览器找回。请先在「个人资料」中绑定账号。
      </p>
      <p v-if="d === 'logout'">
        将退出
        {{ state.me.sso ? '当前企业账号' : state.me.login }}，返回登录入口。已提交的后台任务会继续按计划执行。
      </p>
      <template v-if="(d === 'profile' && !state.me.login) || d === 'login'">
        <label class="field"
          ><span>登录名{{ d === 'profile' ? '（选填）' : '' }}</span
          ><input
            v-model="login"
            autocomplete="username"
            placeholder="至少 3 位英文、数字、短横线或下划线"
            maxlength="40"
        /></label>
        <label class="field"
          ><span>密码</span
          ><input
            v-model="password"
            type="password"
            :autocomplete="d === 'profile' ? 'new-password' : 'current-password'"
            maxlength="128"
            placeholder="至少 10 位字符"
            @keydown.enter="submit"
        /></label>
      </template>
    </div>
    <template v-if="d !== 'trial'" #footer>
      <button v-if="d !== 'guide' && !invite" class="secondary" @click="close">取消</button>
      <Btn :class="p?.danger ? 'negative' : 'primary'" :why="why" @click="submit">{{
        invite ? '完成' : buttons[d]
      }}</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.prose p {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.75;
}
.code {
  background: var(--muted);
  border-radius: 8px;
  padding: 9px;
  overflow-wrap: anywhere;
  flex: 1;
}
</style>
