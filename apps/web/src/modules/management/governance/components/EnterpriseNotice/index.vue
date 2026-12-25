<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { requestNotify } from '../../api'
import { attempt, toast } from '../../../../../composables/useUi'
import { team } from '../../../../../composables/useSession'
import { admin } from '../../../../../permissions/access'
import { dateTime } from '../../../../../utils/time'
import { noticeStates, type NoticeBoard } from '@mira/domain/notify'
const board = ref<NoticeBoard>()
const confirm = ref(false),
  busy = ref(false)
const lock = computed(() => (busy.value ? '正在核对提醒设置，请等待完成' : ''))
const teamWhy = computed(
  () =>
    lock.value ||
    (!board.value?.ready
      ? '请部署管理员登记企业消息渠道'
      : confirm.value
        ? ''
        : '请先确认渠道和可发送的信息'),
)
const why = computed(
  () =>
    lock.value ||
    (!board.value?.teamEnabled
      ? '请先由管理员批准团队渠道'
      : !board.value.canBind
        ? '请部署管理员绑定本人的接收账号'
        : confirm.value
          ? ''
          : '请先核对接收方和提醒内容'),
)
async function send(op = 'list', id?: string) {
  if (busy.value) return
  const teamId = team.value.id
  busy.value = true
  try {
    const result = await attempt(() =>
      requestNotify<NoticeBoard>({ op, team: teamId, stamp: board.value?.stamp, confirm: confirm.value, id }),
    )
    if (!result || teamId !== team.value.id) return
    board.value = result
    confirm.value = false
    if (op !== 'list') toast(op === 'retry' ? '已核对发送状态' : '提醒设置已保存')
  } finally {
    busy.value = false
  }
}
onMounted(() => send())
</script>
<template>
  <details class="enterprise-notice">
    <summary>企业提醒 · {{ board?.optedIn ? '已开启' : '仅站内' }}</summary>
    <div class="stack">
      <p class="hint">
        企业渠道发送「有新的待办」和提醒编号。<template v-if="board?.terminal"
          >同时发送任务结束状态和通知编号，系统可按编号核对送达情况。</template
        >查看内容仍需登录。设置即时生效，即使关闭此窗口也会保留。
      </p>
      <div v-if="!board" class="row wrap">
        设置尚未加载<Btn class="text-btn" :why="lock" @click="send()">刷新</Btn>
      </div>
      <p class="info" v-else-if="!board.ready">
        当前团队没有可用的企业渠道，请联系部署管理员登记消息服务和本人接收账号。站内提醒正常保留。
      </p>
      <template v-else>
        <p>
          企业消息渠道 · <b>{{ board.host }}</b><br /><span class="hint">{{
            board.teamEnabled ? '授权至 ' + dateTime(board.until!) : '需团队管理员先批准渠道，有效期 30 天'
          }}</span>
        </p>
        <label class="web-check" v-if="!board.optedIn"
          ><input type="checkbox" v-model="confirm" />已核对渠道，同意向登记的本人账号发送待办提醒{{
            board.terminal ? '及任务结束提醒' : ''
          }}</label
        >
        <div class="row wrap">
          <template v-if="admin">
            <Btn v-if="!board.teamEnabled" class="secondary sm" :why="teamWhy" @click="send('approve')"
              >批准团队渠道</Btn
            >
            <Btn v-else class="text-btn danger-text" :why="lock" @click="send('revoke')">停用团队渠道</Btn>
          </template>
          <Btn v-if="!board.optedIn" class="secondary sm" :why="why" @click="send('optIn')">接收本人提醒</Btn>
          <Btn v-else class="text-btn" :why="lock" @click="send('optOut')">关闭本人提醒</Btn>
          <Btn class="text-btn" :why="lock" @click="send()">刷新</Btn>
        </div>
      </template>
      <div v-for="r in board?.recent" :key="r.id" class="row wrap">
        <span class="grow"
          >{{ noticeStates[r.status] }} · {{ r.id.slice(-6)
          }}<small>{{ dateTime(r.at) }} · {{ r.attempts }} 次</small></span
        >
        <Btn v-if="r.canRetry" class="secondary sm" :why="lock" @click="send('retry', r.id)"
          >按原编号重试</Btn
        >
      </div>
      <p v-if="board?.recent.some((r) => r.status === 'unknown')" class="hint">
        未取得明确回执。请先与消息渠道核对是否收到，重试只使用原提醒编号。
      </p>
    </div>
  </details>
</template>
<style scoped>
.enterprise-notice {
  border: 1px solid var(--line, #e1e2eb);
  border-radius: 12px;
  padding: 12px 14px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
.stack {
  margin-top: 14px;
  gap: 12px;
}
small {
  display: block;
  color: var(--muted);
  margin-top: 4px;
}
</style>
