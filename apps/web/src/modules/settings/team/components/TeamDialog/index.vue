<script setup lang="ts">
import Modal from '../../../../../components/Modal/index.vue'
import { computed, ref } from 'vue'
import { roles } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'
import { Copy } from '@lucide/vue'
import { ui, close, toast, intoClipboard } from '../../../../../composables/useUi'
import { state, team } from '../../../../../composables/useSession'
import { leave } from '../../../../../router/navigation'
import { act, switchTeam } from '../../../../../composables/useWorkspace'
const d = ui.dialog
const name = ref('')
const role = ref<Role>('member')
const invite = ref('')
const titles: Record<string, string> = { newTeam: '创建团队', join: '加入团队', invite: '邀请成员' }
const buttons: Record<string, string> = { newTeam: '创建团队', join: '加入', invite: '生成邀请码' }
const why = computed(() => {
  if (ui.pending) return '正在处理，请等待当前操作完成'
  if (['newTeam', 'join'].includes(d) && !name.value.trim())
    return d === 'join' ? '填入管理员提供的一次性邀请码' : '填写名称后即可保存'
  return ''
})
async function submit() {
  if (why.value) return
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
  if (d === 'invite' && !invite.value) {
    invite.value = (await act({ op: 'invite', role: role.value })) || ''
    return
  }
  close()
}
</script>
<template>
  <Modal :title="titles[d]" :width="465">
    <div class="stack">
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
            :key="r"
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
    </div>
    <template #footer>
      <button v-if="!invite" class="secondary" @click="close">取消</button>
      <Btn class="primary" :why="why" @click="submit">{{ invite ? '完成' : buttons[d] }}</Btn>
    </template></Modal
  >
</template>
<style scoped>
.code {
  background: var(--muted);
  border-radius: 8px;
  padding: 9px;
  overflow-wrap: anywhere;
  flex: 1;
}
</style>
