<script setup lang="ts">
import Modal from '../../../../../components/Modal/index.vue'
import { EnterpriseNotice } from '../../../../management/governance/ui'
import { RecoveryHandover } from '../../../../management/recovery/ui'
import { computed, ref } from 'vue'
import { Copy } from '@lucide/vue'
import { ui, attempt, close, intoClipboard, toast, show } from '../../../../../composables/useUi'
import { state, team } from '../../../../../composables/useSession'
import { requestRevoke, requestPassword, requestProfile, requestLogin, requestLogout } from '../../api'
import { refresh, init } from '../../../../../composables/useWorkspace'
import { go, leave } from '../../../../../router/navigation'
const d = ui.dialog
const titles: Record<string, string> = {
  profile: '个人资料',
  password: '修改密码',
  login: '切换账号',
  logout: '退出账号',
}
const buttons: Record<string, string> = {
  profile: '保存',
  password: '更新密码',
  login: '登录',
  logout: '退出',
}
const name = ref(d === 'profile' ? state.value.me.name : ''),
  login = ref(''),
  password = ref(''),
  currentPass = ref(''),
  confirmPass = ref('')
const why = computed(() => {
  if (ui.pending) return '正在处理，请等待当前操作完成'
  if (d === 'profile' && !name.value.trim()) return '填写名称后即可保存'
  if (d === 'login' && !login.value.trim()) return '输入已绑定的账号后登录'
  if (login.value && password.value.length < 10) return '请输入至少 10 位密码'
  if (
    d === 'password' &&
    (!currentPass.value || password.value.length < 10 || confirmPass.value !== password.value)
  )
    return '请填写原密码，并两次输入一致的新密码（至少 10 位）'
  return ''
})
async function revoke() {
  await attempt(async () => {
    await requestRevoke()
    toast('已注销其他登录会话')
  })
}
async function submit() {
  if (why.value) return
  if (d === 'password') {
    await attempt(async () => {
      await requestPassword({ current: currentPass.value, password: password.value })
      close()
      toast('密码已更新，其他会话已退出')
    })
    return
  }
  if (d === 'profile') {
    await attempt(async () => {
      await requestProfile({ name: name.value, login: login.value, password: password.value })
      await refresh()
      close()
      toast('个人资料已更新')
    })
    return
  }
  if (d === 'login' || d === 'logout') {
    if (!leave()) return
    await attempt(async () => {
      if (d === 'login') await requestLogin({ login: login.value, password: password.value })
      else await requestLogout()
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
  <Modal :title="titles[d]" :width="465">
    <div class="stack">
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
    <template #footer>
      <button class="secondary" @click="close">取消</button>
      <Btn class="primary" :why="why" @click="submit">{{ buttons[d] }}</Btn>
    </template></Modal
  >
</template>
