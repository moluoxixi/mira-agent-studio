<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { computed, onMounted, ref } from 'vue'
import { ArrowRight, ShieldCheck } from '@lucide/vue'
import { beginEnterpriseLogin, loginScope } from '../../client'
import { current } from '../../../../../router/navigation'
import { PlatformError } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'

import { loginNotice, type ExitReceipt } from '../../logout'

const props = defineProps<{ exit?: ExitReceipt; initialScope: boolean | undefined }>()
const tenant = ref('')
const { run, busy, error } = useOperation()
const requiresTenant = ref<boolean | undefined>(props.initialScope)
const discover = () =>
  run(async () => {
    requiresTenant.value = await loginScope()
  })
const blocked = computed(() => {
  if (busy.value) return '正在核对企业登录信息，请稍候。'
  if (requiresTenant.value === undefined) return '请先重新检查企业登录范围。'
  if (requiresTenant.value && !/^[a-zA-Z0-9_-]{1,96}$/.test(tenant.value))
    return '请填写企业提供的标识，仅限字母、数字、短横线和下划线。'
  return ''
})
function signIn() {
  if (blocked.value) return
  return run(async () => {
    try {
      location.assign(await beginEnterpriseLogin(tenant.value, current.value))
    } catch (cause) {
      if (cause instanceof PlatformError && cause.code === 'LOGIN_SCOPE_CHANGED') {
        tenant.value = ''
        requiresTenant.value = undefined
        requiresTenant.value = await loginScope()
      }
      throw cause
    }
  })
}
if (requiresTenant.value === undefined) onMounted(discover)
</script>

<template>
  <main class="entry">
    <form @submit.prevent="signIn">
      <div class="brand"><img src="/mira.svg" alt="" /> Mira <b>Studio</b></div>
      <h1>登录企业工作台</h1>
      <p v-if="exit" role="status">{{ exit.message }}</p>
      <a v-if="exit?.href" :href="exit.href" target="_blank" rel="noopener noreferrer"
        >继续退出企业单点登录</a
      >
      <p v-if="loginNotice(current)" class="p-error" role="alert">{{ loginNotice(current) }}</p>
      <p>使用企业账号登录，查看获准的助手、业务空间和任务。</p>
      <label v-if="requiresTenant" class="p-field"
        >企业标识
        <TrimInput
          v-model="tenant"
          maxlength="96"
          placeholder="填写企业提供的标识"
          :input-props="{ autocomplete: 'organization' }"
        />
      </label>
      <p v-if="error" class="p-error" role="alert">{{ error }}</p>
      <Btn
        v-if="error && requiresTenant === undefined"
        type="primary"
        :why="busy && '正在核对企业登录信息，请稍候。'"
        @click="discover"
        >重新检查</Btn
      >
      <Btn v-else attr-type="submit" type="primary" :why="blocked">
        前往企业登录 <ArrowRight :size="17" />
      </Btn>
      <small><ShieldCheck :size="16" />密码与二次验证由企业身份服务处理</small>
    </form>
  </main>
</template>

<style scoped>
.entry {
  min-height: 100dvh;
  display: grid;
  place-items: center;
  background: var(--muted);
  padding: 24px;
}
form {
  width: min(420px, 100%);
  padding: clamp(24px, 6vw, 40px);
  background: white;
  border-radius: 20px;
  border: 1px solid var(--line);
  display: grid;
  gap: 18px;
  box-shadow: 0 20px 60px #20222f09;
}
h1 {
  margin-top: 18px;
  font-size: 24px;
}
a {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 4px;
}
small {
  color: var(--text);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
</style>
