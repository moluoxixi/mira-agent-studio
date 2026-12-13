<script setup lang="ts">
import { ref, computed } from 'vue'
import { RefreshCw } from '@lucide/vue'
import { ui, admin, team, state, close, act, show, go } from '../studio'
import Modal from './Modal.vue'
const s = team.value.services.find((s) => s.id === ui.payload?.id)
const options = computed(() =>
  state.value.sources.filter((src) => !team.value.services.some((s) => s.source === src.id)),
)
const allowSkills = ref(!!s?.allowSkills)
const approval = ref(!!s?.approval || s?.type === 'http')
const enabled = ref(s?.enabled ?? true),
  allowed = ref([...(s?.allowed || [])]),
  source = ref(options.value[0]?.id || '')
const own = ref(!s || s.type === 'document')
const name = ref(s?.name || ''),
  description = ref(s?.description || ''),
  content = ref(s?.document?.text || '')
const why = computed(() => {
  if (ui.pending) return '正在更新，请稍候'
  if (s && !s.capabilities.length && !s.offersSkills) return '服务登记已失效，请联系管理员恢复后重新发现'
  if (own.value) {
    if (!name.value.trim()) return '请先填写资料名称'
    if (!content.value.trim()) return '粘贴需要读取的文字后即可保存'
  } else if (!s && !source.value) return '请先在服务端登记可用来源，或选择自建只读资料'
  return ''
})
async function save() {
  if (why.value) return
  if (!s && own.value) {
    if (
      await act(
        { op: 'service.document', name: name.value, description: description.value, content: content.value },
        '已创建只读资料，可在 Agent 编辑页勾选',
      )
    )
      close()
  } else if (!s) {
    const result = await act({ op: 'service.add', source: source.value }, '已发现服务，请选择允许使用的能力')
    if (result) show('connect', { id: result })
  } else if (
    await act(
      {
        op: 'service.update',
        id: s.id,
        at: s.at,
        enabled: enabled.value,
        allowed: allowed.value,
        approval: approval.value,
        allowSkills: allowSkills.value,
        content: s.document ? content.value : undefined,
      },
      '服务设置已保存',
    )
  )
    close()
}
async function sync() {
  if (
    s &&
    (await act({ op: 'service.sync', source: s.source, id: s.id }, '已刷新能力清单，新增能力默认关闭'))
  )
    close()
}
</script>
<template>
  <Modal :title="s ? s.name : '接入 MCP 服务'" :width="530">
    <div v-if="s" class="stack">
      <div class="row">
        <p class="grow">{{ s.description }}</p>
        <span class="chip">{{
          s.document
            ? '只读资料 v' + s.document.version
            : s.type === 'sample'
              ? '本地示例'
              : s.type === 'knowledge'
                ? '知识库'
                : s.type === 'ragflow'
                  ? 'RAGFlow'
                  : '远程 HTTP'
        }}</span>
      </div>
      <p v-if="!s.capabilities.length && !s.offersSkills" class="info warn">
        缺少能力清单，请先检查服务端的团队授权，再重新发现。
      </p>
      <label v-else-if="admin" class="row"><input v-model="enabled" type="checkbox" />启用此服务</label>
      <template v-if="s.document">
        <label class="field" v-if="admin"
          ><span
            >资料正文<b>{{ content.length }} / 5000</b></span
          ><textarea rows="6" v-model="content" maxlength="5000" />
        </label>
        <div class="info" style="white-space: pre-wrap" v-else>{{ s.document.text }}</div>
        <p v-if="admin" class="hint">
          改动正文会生成新版本。引用这份资料的线上 Agent 下次运行会读取最新内容。
        </p>
      </template>
      <div class="row">
        <strong>可用能力</strong
        ><Btn
          v-if="admin && !s.document && !s.documents && s.type !== 'ragflow'"
          class="text-btn push"
          @click="sync"
          :why="!!ui.pending && '服务正在更新，请等待完成'"
          ><RefreshCw />重新发现</Btn
        >
      </div>
      <label
        v-for="cap of s.capabilities"
        :key="cap.id"
        class="pick-item"
        :class="{ on: allowed.includes(cap.id) }"
      >
        <input v-if="admin" type="checkbox" :value="cap.id" v-model="allowed" />
        <div class="grow">
          <strong>{{ cap.name }}</strong>
          <p class="hint">{{ cap.desc }}</p>
        </div>
        <span class="chip">{{ cap.kind === 'resource' ? '资料' : '操作' }}</span>
        <small v-if="!admin">{{ allowed.includes(cap.id) ? '已授权' : '未授权' }}</small>
      </label>
      <label v-if="s.offersSkills && admin" class="web-check">
        <input type="checkbox" v-model="allowSkills" />允许编辑者在 Skills 中浏览并导入此服务的文字技能
      </label>
      <p v-else-if="s.offersSkills" class="hint">Skill 导入{{ s.allowSkills ? '已授权' : '未授权' }}</p>
      <p v-if="s.type === 'http' && s.capabilities.some((c) => c.kind === 'tool')" class="hint">
        外部 MCP 操作需要另一位发布人或管理员核对参数并批准。请在正式对话或员工事项中提交。
      </p>
      <label v-else-if="admin && s.capabilities.some((c) => c.kind === 'tool')" class="web-check"
        ><input
          type="checkbox"
          v-model="approval"
        />执行操作前需要另一位发布人审批。启用后请在对话工作台提交，草稿试跑仅可读资料。</label
      >
      <p v-if="admin && s.type === 'ragflow'" class="info">
        新接入的知识库默认只允许接入人使用。请在「知识库 → 人员与岗位」开放检索。
      </p>
      <p v-if="admin" class="info">
        停用服务或撤销授权后，引用它的已发布助手也会被拦截。{{
          !s.document && !s.documents && s.type !== 'ragflow'
            ? '重新发现能力后，变更的操作需要重新授权。'
            : ''
        }}
      </p>
    </div>
    <div v-else class="stack">
      <div class="tabs">
        <button :class="{ active: own }" @click="own = true">自建只读资料</button
        ><button :class="{ active: !own }" @click="own = false">已有 MCP 服务</button>
      </div>
      <template v-if="own">
        <p class="muted">粘贴一份制度或业务说明，本机会将它作为 MCP 只读资源提供给团队。</p>
        <label class="field"
          ><span>资料名称<i class="req">*</i></span
          ><input v-model="name" maxlength="40" placeholder="例如，门店调货规范"
        /></label>
        <label class="field"
          ><span>简介</span
          ><input v-model="description" maxlength="140" placeholder="适用场景或资料来源（选填）"
        /></label>
        <label class="field"
          ><span
            >资料正文<i class="req">*</i><b>{{ content.length }} / 5000</b></span
          ><textarea
            rows="6"
            maxlength="5000"
            v-model="content"
            placeholder="粘贴纯文字，不要包含密钥或敏感信息。"
          />
        </label>
        <p class="hint">创建后团队编辑者可以查看和绑定。绑定后每次对话都会向所选模型提供全文。</p>
      </template>
      <template v-else>
        <p class="muted">从本机服务端登记的可信来源接入。新接入的服务还需单独勾选能力。</p>
        <label v-for="entry in options" class="pick-item" :class="{ on: source === entry.id }"
          ><input type="radio" v-model="source" :value="entry.id" />
          <div class="grow">
            <strong>{{ entry.name }}</strong>
            <p class="hint">{{ entry.description }}</p>
          </div>
          <span class="chip">{{ entry.type === 'sample' ? '本地示例' : '远程' }}</span></label
        >
        <p class="info">
          <strong>{{ !options.length ? '当前可用的来源都已接入' : '登记新的远程来源' }}</strong>
          请部署管理员在「模型与连接」中为本团队登记 MCP 或 RAGFlow 地址。团队 ID 为
          <code>{{ team.id }}</code>。
          <button class="text-btn" v-if="state.me.operator" @click="go('connections')">登记连接</button>
        </p>
      </template>
    </div>
    <template #footer>
      <button class="secondary" @click="close">{{ admin ? '取消' : '关闭' }}</button>
      <Btn v-if="admin" class="primary" :why="why" @click="save">{{
        s ? (own ? '保存设置' : '保存授权') : own ? '创建资料' : '连接并发现'
      }}</Btn>
    </template>
  </Modal>
</template>
