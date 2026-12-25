<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { HandoverNotice } from '@mira/domain/recovery'
import { requestRecovery } from '../../api'
import { attempt, toast } from '../../../../../composables/useUi'
import { go } from '../../../../../router/navigation'
import { refresh } from '../../../../../composables/useWorkspace'
import { state, team } from '../../../../../composables/useSession'
const notice = ref<HandoverNotice>()
const checked = ref(false),
  saving = ref(false)
const why = computed(() =>
  saving.value
    ? '正在接手，请等待权限更新'
    : !notice.value?.fresh
      ? '请退出并重新登录后再到个人资料确认'
      : !checked.value
        ? '请先确认接手部署管理员职责'
        : '',
)
onMounted(async () => {
  if (!state.value.me.login || state.value.me.operator) return
  const result = await attempt(() =>
    requestRecovery<{ offer?: HandoverNotice }>({ op: 'notice', team: team.value.id }),
  )
  notice.value = result?.offer
})
async function accept() {
  if (why.value || !notice.value) return
  saving.value = true
  try {
    await attempt(async () => {
      await requestRecovery({ op: 'accept', id: notice.value!.id, confirm: true, team: team.value.id })
      notice.value = undefined
      await refresh()
      toast('已接手平台管理，原管理员会话已失效')
      go('platform')
    })
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <section v-if="notice" class="stack small info" aria-label="接任部署管理员">
    <strong>部署管理员交接待确认</strong>
    <p>
      请在
      {{ new Date(notice.until).toLocaleString('zh-CN') }}
      前核对身份。接手后可管理所有团队的连接、额度与备份，原管理员平台权限和旧会话将立即失效。
    </p>
    <label v-if="notice.fresh" class="row"
      ><input type="checkbox" v-model="checked" />我已核对交接安排，确认接手</label
    >
    <p v-else>请退出账号，重新登录后打开「个人资料与登录设置」确认。</p>
    <div><Btn class="primary sm" :why="why" @click="accept">确认接手平台管理</Btn></div>
  </section>
</template>
