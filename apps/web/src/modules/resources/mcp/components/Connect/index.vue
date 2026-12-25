<script setup lang="ts">
import { ref, computed } from 'vue'
import { isLibrary } from '@mira/domain/knowledge'
import { sourceType } from '../../composables/useServices'
import type { ToolAdvice } from '@mira/contracts/authoring'
import type { ToolDisplay } from '@mira/contracts/mcp'
import AdvicePanel from '../AdvicePanel/index.vue'
import { RefreshCw, Sparkles } from '@lucide/vue'
import { ui, close, show } from '../../../../../composables/useUi'
import { admin } from '../../../../../permissions/access'
import { team, state } from '../../../../../composables/useSession'
import { updateService } from '../../client'
import { ConnectionLink } from '../../../../settings/connections/ui'
import Modal from '../../../../../components/Modal/index.vue'
const s = team.value.services.find((s) => s.id === ui.payload?.id && !isLibrary(s))
const options = computed(() =>
  state.value.sources.filter(
    (src) =>
      !src.operation &&
      (src.type === 'http' || src.type === 'sample') &&
      !team.value.services.some((s) => s.source === src.id),
  ),
)
const allowSkills = ref(!!s?.allowSkills)
const approval = ref(!!s?.approval || s?.type === 'http')
const enabled = ref(s?.enabled ?? true),
  allowed = ref([...(s?.allowed || [])]),
  source = ref<string>(ui.payload?.source || '')
const content = ref(s?.document?.text || '')
const tools = s?.capabilities.filter((c) => c.kind === 'tool') || []
const chosen = ref(tools.length === 1 ? tools[0].id : '')
const currentTool = computed(() => tools.find((c) => c.id === chosen.value))
const staged = ref<Record<string, ToolDisplay>>({})
const running = ref(false)
const changed = computed(() => s && team.value.services.find((item) => item.id === s.id)?.at !== s.at)
function stage(value: ToolAdvice) {
  const c = currentTool.value
  if (!c || why.value) return
  staged.value[c.id] = { cap: c.id, label: value.label, purpose: value.purpose }
}
const why = computed(() => {
  if (ui.pending) return '正在更新，请稍候'
  if (s && !s.capabilities.length && !s.offersSkills) return '服务登记已失效，请联系管理员恢复后重新发现'
  if (running.value) return '请先停止生成或等待工具建议完成'
  if (changed.value) return '定义已变更，请重新打开服务核对'
  if (s?.document && !content.value.trim()) return '粘贴需要读取的文字后即可保存'
  if (!s && !source.value)
    return options.value.length ? '请选择要连接的 MCP 来源' : '请先在模型与连接中登记 MCP 服务'
  if (!s && !options.value.some((o) => o.id === source.value)) return '连接已变更，请重新选择可用服务'
  return ''
})
async function save() {
  if (why.value) return
  if (!s) {
    const result = await updateService(
      { op: 'service.add', source: source.value },
      '已发现服务。请逐项核对，再授权给 Agent',
    )
    if (result) show('connect', { id: result, added: true })
  } else if (
    await updateService(
      {
        op: 'service.update',
        id: s.id,
        at: s.at,
        enabled: enabled.value,
        allowed: allowed.value,
        displays: Object.values(staged.value),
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
    !running.value &&
    !changed.value &&
    (await updateService(
      { op: 'service.sync', source: s.source, id: s.id },
      '已刷新能力清单，新增能力默认关闭',
    ))
  )
    close()
}
</script>
<template>
  <Modal :title="s ? s.name : '接入 MCP 服务'" :width="620">
    <div v-if="s" class="stack">
      <div class="row">
        <p class="grow">{{ s.description }}</p>
        <span class="chip">{{ sourceType(s) }}</span>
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
      <details v-if="admin && tools.length" class="guide" :open="!!ui.payload?.added">
        <summary><Sparkles /> AI 辅助接入</summary>
        <div class="stack small">
          <label class="field"
            ><span>选择已发现的工具</span>
            <select v-model="chosen" :title="currentTool?.name">
              <option value="">选择需要整理说明的工具</option>
              <option v-for="tool in tools" :value="tool.id" :key="tool.id">{{ tool.name }}</option>
            </select>
          </label>
          <p class="hint">建议使用服务返回的定义生成。采用说明后需保存，工具授权请在下方逐项勾选。</p>
          <AdvicePanel
            v-if="currentTool"
            staging
            :key="currentTool.id"
            :s="s"
            :c="currentTool"
            :blocked="why"
            @running="running = $event"
            @adopt="stage"
          />
          <p class="info" role="status" v-if="staged[chosen]">
            待保存 · {{ staged[chosen].label }}
            <button class="text-btn" @click="delete staged[chosen]">撤回说明</button>
          </p>
        </div>
      </details>
      <div class="row">
        <strong>授权范围</strong
        ><Btn
          v-if="admin && !s.document && !s.managedApi"
          class="text-btn push"
          @click="sync"
          :why="running || changed || ui.pending ? why : ''"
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
          <p v-if="staged[cap.id] || s.labels?.[cap.id]" class="hint">
            {{ (staged[cap.id] || s.labels?.[cap.id])?.label }} ·
            {{ (staged[cap.id] || s.labels?.[cap.id])?.purpose }}
          </p>
          <p class="hint">{{ cap.desc }}</p>
        </div>
        <span class="chip">{{
          cap.kind === 'resource' ? '资料' : cap.readOnly ? '声明只读' : '可能写入'
        }}</span>
        <small v-if="!admin">{{ allowed.includes(cap.id) ? '已授权' : '未授权' }}</small>
      </label>
      <label v-if="s.offersSkills && admin" class="web-check">
        <input type="checkbox" v-model="allowSkills" />允许编辑者在 Skills 中浏览并导入此服务的文字技能
      </label>
      <p v-else-if="s.offersSkills" class="hint">Skill 导入{{ s.allowSkills ? '已授权' : '未授权' }}</p>
      <p
        v-if="(s.type === 'http' || s.managedApi) && s.capabilities.some((c) => c.kind === 'tool')"
        class="hint"
      >
        外部工具需要另一位发布人或管理员核对参数并批准。请在正式对话或员工事项中提交。
      </p>
      <label v-else-if="admin && s.capabilities.some((c) => c.kind === 'tool')" class="web-check"
        ><input
          type="checkbox"
          v-model="approval"
        />执行操作前需要另一位发布人审批。启用后请在对话工作台提交，草稿试跑仅可读资料。</label
      >
      <p v-if="admin" class="info">
        停用服务或撤销授权后，引用它的已发布助手也会被拦截。{{
          !s.document && !s.managedApi ? '重新发现能力后，变更的操作需要重新授权。' : ''
        }}
      </p>
    </div>
    <div v-else class="stack">
      <p class="muted">从本机服务端登记的可信来源接入。新接入的服务还需单独勾选能力。</p>
      <label v-for="entry in options" :key="entry.id" class="pick-item" :class="{ on: source === entry.id }"
        ><input type="radio" v-model="source" :value="entry.id" />
        <div class="grow">
          <strong>{{ entry.name }}</strong>
          <p class="hint">{{ entry.description }}</p>
        </div>
        <span class="chip">{{ entry.type === 'sample' ? '本地示例' : '远程' }}</span></label
      >
      <p class="info">
        <strong>{{ !options.length ? '当前可用的来源都已接入' : '登记新的远程来源' }}</strong>
        请在「模型与连接」中登记 MCP 服务。连接后，工具列表将出现真实工具，可逐项用 AI 整理用途和参数。
        <ConnectionLink compact />
      </p>
    </div>
    <template #footer>
      <button class="secondary" @click="close">{{ admin ? '取消' : '关闭' }}</button>
      <Btn v-if="admin" class="primary" :why="why" @click="save">{{
        s ? (s.document || Object.keys(staged).length ? '保存设置' : '保存授权') : '连接并发现'
      }}</Btn>
    </template>
  </Modal>
</template>

<style scoped>
.guide {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 12px 14px;
}
.guide > summary {
  display: flex;
  gap: 7px;
  cursor: pointer;
  align-items: center;
  font-weight: 600;
}
.guide > summary::after {
  margin-left: auto;
  content: '展开';
  font-size: 12px;
  font-weight: 400;
}
.guide[open] > summary::after {
  content: '收起';
}
.guide > div {
  margin-top: 14px;
}
.guide .info {
  display: flex;
  align-items: center;
  gap: 6px;
  justify-content: space-between;
  flex-wrap: wrap;
}
.pick-item .grow {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
