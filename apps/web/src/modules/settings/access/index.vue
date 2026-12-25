<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight } from '@lucide/vue'
import { ui, attempt } from '../../../composables/useUi'
import { requestOidc, requestAction, requestRegister, requestLogin, requestLogout } from './api'
import { gate, sso, localEntry, enterpriseOnly } from '../../../composables/useSession'
import { init } from '../../../composables/useWorkspace'
import { go, current } from '../../../router/navigation'
const register = ref(false),
  join = gate.value === 'join'
const code = ref(''),
  name = ref(''),
  login = ref(''),
  password = ref('')
const why = computed(() => {
  if (ui.pending) return '正在验证，请稍候'
  if ((join || register.value) && !code.value.trim()) return '填写团队管理员提供的一次性邀请码'
  if (join) return ''
  if (register.value && !name.value.trim()) return '请填写你的显示名称'
  if (login.value.trim().length < 3) return '请填写至少 3 位的登录名'
  if (password.value.length < 10) return '请填写至少 10 位的密码'
  return ''
})
async function enterprise() {
  await attempt(async () => {
    const result = await requestOidc<{ url: string }>(
      enterpriseOnly.value
        ? {
            returnTo: ['home', 'business', 'chat', 'gateway', 'tasks', 'knowledge'].includes(current.value)
              ? current.value
              : 'home',
          }
        : { code: code.value },
    )
    location.assign(result.url)
  })
}
async function submit() {
  if (why.value) return
  await attempt(async () => {
    if (join) await requestAction({ op: 'team.join', code: code.value.trim() })
    else if (register.value)
      await requestRegister({
        code: code.value,
        name: name.value,
        login: login.value,
        password: password.value,
      })
    else await requestLogin({ login: login.value, password: password.value })
    password.value = ''
    localStorage.removeItem('miraTeam')
    if (current.value === 'login-failed') go('home', true)
    await init()
  })
}
async function exit() {
  await attempt(async () => {
    await requestLogout()
    go('home', true)
    await init()
  })
}
function switchForm() {
  register.value = !register.value
  password.value = ''
}
function createLocal() {
  localStorage.removeItem('miraSignIn')
  localStorage.removeItem('miraTeam')
  go('home', true)
  void init()
}
</script>
<template>
  <div class="center-screen access">
    <section class="access-card">
      <header>
        <div class="brand">
          <img src="/mira.svg" alt="" /><span>Mira <b>Studio</b></span>
        </div>
        <h1>{{ join ? '加入新的团队' : register ? '接受团队邀请' : '登录工作空间' }}</h1>
        <p>
          {{
            join
              ? '当前账号没有可访问的团队，请向管理员获取邀请码。'
              : register
                ? '注册后会按邀请指定的角色加入团队。'
                : enterpriseOnly
                  ? '使用企业账号进入你的业务空间。'
                  : '管理团队的 Agent、技能和服务。'
          }}
        </p>
      </header>
      <form v-if="enterpriseOnly" class="stack" @submit.prevent="enterprise">
        <p v-if="current === 'login-failed'" class="info warn" role="alert">
          企业登录未完成。请核对应用准入和空间权限后重新登录。
        </p>
        <Btn type="submit" class="primary" :why="ui.pending ? '正在前往企业登录，请等待完成' : ''"
          >企业登录<ArrowRight
        /></Btn>
      </form>
      <form v-else class="stack" @submit.prevent="submit">
        <p class="info warn" v-if="current === 'login-failed'">
          企业登录未完成。首次登录需先点击「凭邀请码注册」，填写邀请码后选择企业登录。
        </p>
        <label v-if="join || register" class="field"
          ><span>一次性邀请码</span
          ><input v-model="code" maxlength="72" placeholder="粘贴邀请码" autocomplete="off"
        /></label>
        <template v-if="!join">
          <label v-if="register" class="field"
            ><span>显示名称</span><input v-model="name" maxlength="24" placeholder="团队成员将看到这个名字"
          /></label>
          <label class="field"
            ><span>登录名</span
            ><input
              v-model="login"
              maxlength="40"
              :placeholder="register ? '至少 3 位英文、数字、点、短横线或下划线' : '输入登录名'"
              autocomplete="username"
          /></label>
          <label class="field"
            ><span>密码</span
            ><input
              v-model="password"
              type="password"
              maxlength="128"
              :placeholder="register ? '至少 10 位字符' : '输入密码'"
              :autocomplete="register ? 'new-password' : 'current-password'"
          /></label>
        </template>
        <Btn type="submit" class="primary" :why="why"
          >{{ join ? '加入团队' : register ? '注册并加入' : '登录' }}<ArrowRight
        /></Btn>
        <Btn
          v-if="sso && !join"
          class="secondary"
          :why="ui.pending ? '正在验证，请稍等' : register && !code.trim() ? '请先填写邀请码' : ''"
          @click="enterprise"
          >{{ register ? '使用企业账号接受邀请' : '企业单点登录' }}</Btn
        >
        <button v-if="join" type="button" class="text-btn" @click="exit">退出当前账号</button>
        <button type="button" class="text-btn" v-else @click="switchForm">
          {{ register ? '已有账号，返回登录' : '首次使用，凭邀请码注册' }}
        </button>
        <Btn
          type="button"
          class="secondary"
          v-if="localEntry && !join && !register"
          :why="ui.pending ? '请等待登录完成' : ''"
          @click="createLocal"
          >创建新的本机体验空间</Btn
        >
      </form>
    </section>
  </div>
</template>
<style scoped>
.access {
  padding: 24px 16px;
  background: radial-gradient(ellipse at 50% 0, #eceaff, transparent 65%), #f8f9fc;
}
.access-card {
  border-radius: 21px;
  background: #fff;
  border: 1px solid #e4e2ed;
  width: min(420px, 100%);
  padding: 34px;
  box-shadow: 0 10px 50px #2815660a;
}
.access-card header {
  margin-bottom: 26px;
}
.brand {
  display: flex;
  align-items: center;
  margin-bottom: 30px;
}
.access-card p {
  color: var(--soft);
  margin-top: 8px;
  line-height: 1.65;
}
.access-card :deep(.primary) {
  width: 100%;
  min-height: 43px;
}
form {
  gap: 18px;
}
@media (max-width: 460px) {
  .access-card {
    padding: 24px;
  }
}
</style>
