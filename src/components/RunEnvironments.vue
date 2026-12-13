<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, Layers, Plus, ShieldCheck } from '@lucide/vue'
import {
  environmentsOf,
  standardEnvironment,
  harnessNames,
  sandboxNames,
  runtimeVersion,
  type Environment,
} from '../../shared/execution'
import { team, state, admin, attempt, api, refresh, toast, ui, clone } from '../studio'
import Modal from './Modal.vue'

const all = computed(() => environmentsOf(team.value))
const canConfigureSandbox = computed(() => admin.value && state.value.me.operator)
const sandboxSummary = { default: '跟随部署', opensandbox: '已指定沙箱', docker: '开发测试' }
const advanced = ref(false)
const edit = ref<Environment>()
const busy = ref(false)
function open(e?: Environment) {
  advanced.value = false
  edit.value = e ? clone(e) : { ...standardEnvironment, id: '', name: '', revision: 0 }
}
function close() {
  if (!busy.value) edit.value = undefined
}
const why = computed(() => {
  const e = edit.value
  if (!e) return ''
  if (ui.pending || busy.value) return '正在检查工作区，请等待回收完成'
  if (!e.name.trim()) return '请填写环境名称'
  if (!Number.isInteger(e.steps) || e.steps < 2 || e.steps > 9) return '每次执行允许 2 到 9 轮，请调整轮次'
  if (all.value.some((a) => a.id !== e.id && a.name === e.name.trim())) return '已有同名环境，请换一个名称'
  return ''
})
async function save(enabled = true) {
  const e = edit.value
  if (!e || why.value) return
  if (!enabled && !confirm('停用后，使用这一环境的任务会停止。确认停用吗？')) return
  const id = team.value.id
  busy.value = true
  await attempt(async () => {
    await api('environments', {
      ...e,
      op: 'save',
      team: id,
      enabled,
      sandbox: canConfigureSandbox.value ? e.sandbox : undefined,
    })
    if (id !== team.value.id) return
    await refresh(id)
    edit.value = undefined
    toast(enabled ? '环境检查通过，已启用' : '已停用运行环境')
  })
  busy.value = false
}
</script>
<template>
  <section class="box environment-list">
    <div class="row wrap">
      <span class="tile"><Layers /></span>
      <div class="grow">
        <h3>运行环境</h3>
        <small>按任务分配独立工作区</small>
      </div>
      <Btn
        v-if="admin"
        class="secondary sm"
        :why="all.length >= 12 ? '已有 12 套环境，请修改现有配置' : ''"
        @click="open()"
        ><Plus />新建环境</Btn
      >
    </div>
    <div class="environment-row row" v-for="e in all" :key="e.id">
      <div class="grow">
        <div class="row wrap">
          <strong>{{ e.name }}</strong><span v-if="e.id === 'standard'" class="chip purple">团队默认</span>
          <small class="state-dot" :class="{ live: e.enabled }">{{ e.enabled ? '已启用' : '已停用' }}</small>
        </div>
        <p>{{ harnessNames[e.engine] }} {{ runtimeVersion[e.engine] }} · 最多 {{ e.steps }} 轮</p>
        <small
          >{{ e.allowTools ? '可申请 MCP 操作' : '不自动调用 MCP 操作' }} ·
          {{ e.allowExternal ? '允许已登记的外部连接' : '自主及流程限本地' }}</small
        >
      </div>
      <button v-if="admin" class="text-btn" @click="open(e)">配置</button>
    </div>
    <p class="hint">问答沿用已发布的资源绑定。自主和流程模式还会检查这里设置的操作与外部访问范围。</p>
    <Modal v-if="edit && admin" :width="535" :title="edit.id ? '配置运行环境' : '新建运行环境'" :exit="close">
      <div class="stack">
        <label class="field"
          ><span>环境名称</span><input v-model="edit.name" maxlength="36" placeholder="例如，采购复核"
        /></label>
        <div class="pair">
          <label class="field"
            ><span>执行程序</span
            ><select v-model="edit.engine">
              <option v-for="(name, id) in harnessNames" :value="id" :key="id">
                {{ name }} {{ runtimeVersion[id] }}
              </option>
            </select></label
          >
          <label class="field"
            ><span>单个 Agent 最多调用模型几轮</span
            ><input type="number" min="2" max="9" v-model.number="edit.steps"
          /></label>
        </div>
        <div v-if="canConfigureSandbox" class="advanced">
          <button type="button" :aria-expanded="advanced" @click="advanced = !advanced">
            <strong class="grow">高级配置</strong>
            <small>{{ sandboxSummary[edit.sandbox || 'default'] }}</small>
            <ChevronDown :size="16" aria-hidden="true" />
          </button>
          <template v-if="advanced">
            <label class="field">
              <span>沙箱</span>
              <select v-model="edit.sandbox">
                <option v-for="(name, id) in sandboxNames" :value="id" :key="id">{{ name }}</option>
              </select>
            </label>
            <p class="hint">验证通过后会固定使用所选沙箱。Docker 直连仅建议用于开发测试和故障排查。</p>
          </template>
        </div>
        <div class="stack small">
          <strong>自主与流程模式</strong>
          <label class="row"
            ><input type="checkbox" v-model="edit.allowTools" />允许申请已绑定的 MCP 操作</label
          >
          <label class="row"
            ><input type="checkbox" v-model="edit.allowExternal" />允许使用已登记的外部模型和服务</label
          >
          <small>外部工具操作还需另一位有权成员核对参数。沙箱本身保持断网。</small>
        </div>
        <p class="info" aria-live="polite">
          {{
            busy
              ? '正在启动执行程序、核验通信并回收测试工作区…'
              : '检查只使用测试消息。更换执行程序对新任务生效，收紧权限会中止不再符合条件的任务。'
          }}
        </p>
        <small v-if="edit.checked"
          >上次验证于 {{ new Date(edit.checked).toLocaleString('zh-CN') }} · 配置 v{{ edit.revision }}</small
        >
      </div>
      <template #footer>
        <Btn v-if="edit.enabled && edit.id" class="text-btn danger-text" :why="why" @click="save(false)"
          >停用</Btn
        >
        <Btn class="secondary" :why="busy ? '请等待检查和回收完成' : ''" @click="close">取消</Btn>
        <Btn class="primary" :why="why" @click="save()"
          ><ShieldCheck />{{ busy ? '正在检查' : '验证并启用' }}</Btn
        >
      </template>
    </Modal>
  </section>
</template>
<style scoped>
.environment-row {
  padding: 15px 0 0;
  border-top: 1px solid var(--line);
  font-size: 14px;
}
.environment-row strong {
  overflow-wrap: anywhere;
}
.environment-row p {
  font-size: 13px;
  margin: 6px 0;
  color: var(--ink);
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.advanced {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 0 14px;
}
.advanced button {
  width: 100%;
  min-height: 44px;
  font-size: 13px;
  border-radius: 6px;
  outline-offset: -2px;
}
.advanced .field {
  margin-top: 4px;
}
.advanced button:hover,
.advanced [aria-expanded='true'] {
  color: var(--purple);
}
.advanced [aria-expanded='true'] svg {
  transform: rotate(180deg);
}
.advanced .hint {
  margin: 8px 0 14px;
}
@media (max-width: 470px) {
  .pair {
    grid-template-columns: 1fr;
  }
}
</style>
