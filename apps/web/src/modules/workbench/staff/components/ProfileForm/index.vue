<script setup lang="ts">
import { save } from '../../actions'
import { computed, reactive, ref } from 'vue'
import { Cable, Check, WandSparkles } from '@lucide/vue'
import { boundResources } from '@mira/domain/knowledge'
import { liveOf } from '@mira/domain/types'
import type { Employee, ToolGrant } from '@mira/domain/staff'
import { team, state } from '../../../../../composables/useSession'
import { confirmAction, close } from '../../../../../composables/useUi'
import { dateInput } from '../../../../../utils/time'
import Modal from '../../../../../components/Modal/index.vue'
import Avatar from '../../../../../components/Avatar/index.vue'
import { pending } from '../../presentation'

const props = defineProps<{ profile?: Employee; sample?: boolean }>()
const emit = defineEmits<{ close: []; done: [id: string] }>()
const old = props.profile
const stamp = state.value.staffStamp
const catalog = team.value
const people = computed(() => catalog.members.filter((m) => !m.digital))
const form = reactive({
  name: old?.name || '',
  code: old?.code || '',
  department: old?.department || team.value.name,
  title: old?.title || '',
  duties: old?.duties || '',
  manager: old?.manager || state.value.me.id,
  until: old?.until ? dateInput(old.until) : '',
  dispatchers: [...(old?.dispatchers || [])],
  agents: old?.agents.map((a) => a.id) || [],
})
const search = ref('')
const agents = computed(() =>
  catalog.agents.flatMap((a) => {
    const live = liveOf(a)
    if (
      !live ||
      !(live.audience === 'team' || (old && live.members.includes(old.id) && !a.revoked?.includes(old.id)))
    )
      return []
    return [{ id: a.id, v: live.v, ...live.config }]
  }),
)
const assigned = computed(() => agents.value.filter((a) => form.agents.includes(a.id)))
const missingLibrary = computed(() =>
  catalog.services.find(
    (s) =>
      s.policy?.scope === 'selected' &&
      assigned.value.some((a) => boundResources(a).some((b) => b.id === s.id)) &&
      !s.policy.grants.some((g) => g.id === old?.id && g.level !== 'discover' && (!g.docs || g.docs.length)),
  ),
)
const missingHint = computed(() =>
  missingLibrary.value
    ? old
      ? '请先在知识库「' + missingLibrary.value.name + '」为此员工授权检索，再回来选用该 Agent'
      : '请先取消勾选含「' + missingLibrary.value.name + '」的 Agent 并建档，再到知识库为该员工授权'
    : '',
)
const candidates = computed(() =>
  agents.value.filter((a) => a.name.toLowerCase().includes(search.value.toLowerCase().trim())),
)
const options = computed(() => {
  const services = assigned.value.flatMap((a) => a.services)
  return catalog.services.flatMap((s) =>
    s.enabled
      ? s.capabilities.flatMap((c) => {
          if (
            c.kind !== 'tool' ||
            !s.allowed.includes(c.id) ||
            !services.some((b) => b.id === s.id && b.caps.includes(c.id))
          )
            return []
          return [
            {
              service: s.id,
              cap: c.id,
              name: s.name + ' / ' + c.name,
              fields: Object.entries((c.schema?.properties || {}) as Record<string, { type: string }>)
                .filter(([, v]) => ['number', 'integer', 'string'].includes(v.type))
                .map(([f]) => f),
            },
          ]
        })
      : [],
  )
})
const tools = ref(
  (old?.tools || []).map((t) => ({
    service: t.service,
    cap: t.cap,
    field: t.field || '',
    list: (t.values || []).join('，'),
  })),
)
const grant = (s: ToolGrant) => tools.value.find((g) => g.service === s.service && g.cap === s.cap)
function toggleTool(s: ToolGrant) {
  const old = grant(s)
  if (old) tools.value = tools.value.filter((t) => t !== old)
  else tools.value.push({ service: s.service, cap: s.cap, field: '', list: '' })
}
function sample() {
  const first = agents.value.find((a) => a.name === '门店交接助手')
  form.name = '小勤'
  form.title = '交接跟进员'
  form.duties = '整理每班的交接事项。标记缺失的负责人和时间，交给主管核实。'
  if (first) form.agents = [first.id]
}
if (props.sample) sample()
const why = computed(
  () =>
    pending() ||
    missingHint.value ||
    (!form.name.trim() || !form.department.trim() || !form.title.trim() || !form.duties.trim()
      ? '请填写姓名、部门、岗位和职责'
      : !form.manager
        ? '请选择一位真人主管'
        : form.until && Date.parse(form.until) <= Date.now()
          ? '请将授权期限设为将来的时间'
          : assigned.value.length > 16
            ? '请保留不超过 16 个 Agent'
            : options.value.some((o) => grant(o)?.field && !grant(o)?.list.trim())
              ? '请填写获准的参数值或选择不限参数'
              : ''),
)
function submit() {
  if (why.value) return
  if (!old) return commit()
  confirmAction(
    '更新 ' + old.name + ' 的档案与授权？',
    '保存后会暂停工作计划、把执行中的事项转人工，并封存旧版本的运行结果。请核对主管、成员和授权后继续。',
    () => {
      close()
      return commit()
    },
    '确认更新',
  )
}
async function commit() {
  const grants = options.value.flatMap((o) => {
    const g = grant(o)
    if (!g) return []
    return [
      {
        service: g.service,
        cap: g.cap,
        field: g.field || undefined,
        values: g.list
          .split(/[，,\n]/)
          .map((v) => v.trim())
          .filter(Boolean),
      },
    ]
  })
  const result = await save(
    {
      op: 'profile',
      ...form,
      stamp,
      dispatchers: form.dispatchers.filter((id) => id !== form.manager),
      until: form.until ? Date.parse(form.until) : undefined,
      agents: assigned.value.map((a) => a.id),
      tools: grants,
      id: old?.id,
      rev: old?.rev,
    },
    old ? '档案与岗位授权已更新' : '已创建数字员工，可以开始试岗',
  )
  if (result) emit('done', result)
}
</script>
<template>
  <Modal :title="old ? '编辑档案与授权' : '新建数字员工'" :exit="() => emit('close')" :width="680">
    <div class="stack staff-form">
      <div v-if="!old" class="row wrap">
        <span class="hint grow">新员工先试岗，仅主管和管理员可交办工作。</span>
        <button class="text-btn" @click="sample"><WandSparkles :size="15" />填入交接示例</button>
      </div>
      <div class="pair">
        <label class="field"
          ><span>姓名</span><input v-model="form.name" placeholder="例如 小采" maxlength="24"
        /></label>
        <label class="field"
          ><span>工号</span
          ><input v-if="!old" v-model="form.code" placeholder="留空自动生成" maxlength="24" /><strong
            v-else
            >{{ old.code }}</strong
          ></label
        >
        <label class="field"><span>所属部门</span><input v-model="form.department" maxlength="40" /></label>
        <label class="field"
          ><span>岗位</span><input v-model="form.title" placeholder="例如 订单跟单员" maxlength="40"
        /></label>
        <label class="field"
          ><span>直属主管</span
          ><select v-model="form.manager">
            <option v-for="m in people" :key="m.id" :value="m.id">
              {{ m.name }}{{ state.me.id === m.id ? '（我）' : '' }}
            </option>
          </select></label
        >
        <label class="field"
          ><span>授权到期时间 <small>可选</small></span
          ><input v-model="form.until" type="datetime-local"
        /></label>
      </div>
      <label class="field"
        ><span>岗位职责</span
        ><textarea
          v-model="form.duties"
          rows="3"
          maxlength="1000"
          placeholder="写明要交付的结果、遇到什么情况必须请示。"
        />
      </label>
      <section>
        <div class="row wrap">
          <h3 class="grow">可调用的 Agent · {{ assigned.length }}</h3>
          <input
            v-if="agents.length > 6"
            v-model="search"
            class="agency-filter"
            placeholder="搜索已发布的 Agent"
            aria-label="搜索已发布的 Agent"
          />
        </div>
        <p class="hint">选中后可使用该版本的技能、只读资料和已绑定的协作 Agent。工具操作另行授权。</p>
        <p v-if="missingHint" class="info warn">{{ missingHint }}</p>
        <div v-if="candidates.length" class="agent-pick">
          <label v-for="a in candidates" :key="a.id" :class="{ picked: form.agents.includes(a.id) }">
            <Avatar :icon="a.icon" :size="31" />
            <span class="grow ellipsis"
              >{{ a.name
              }}<small
                >v{{ a.v }} · {{ boundResources(a).length }} 项服务 · {{ a.links?.length || 0 }} 个协作</small
              ></span
            >
            <input type="checkbox" v-model="form.agents" :value="a.id" :aria-label="a.name" />
          </label>
        </div>
        <p v-else class="info">
          {{ search ? '没有匹配的 Agent' : '可以先建档，再到 Agent 中心发布给本团队或指定这位员工。' }}
        </p>
        <p
          v-if="old && assigned.some((a) => old?.agents.some((pin) => pin.id === a.id && pin.v !== a.v))"
          class="info warn"
        >
          有 Agent 已发布新版本。保存前请核对版本、服务和工具操作范围。
        </p>
        <p v-if="form.agents.length > assigned.length" class="info warn">
          部分旧授权已无效，保存时将移除已下架或不可用的 Agent。
        </p>
      </section>
      <section v-if="options.length">
        <h3><Cable :size="15" /> MCP 操作授权</h3>
        <p class="hint">默认关闭。只允许在岗员工执行本次明确确认的操作，业务系统仍需核验数据范围。</p>
        <div v-for="o in options" :key="o.service + o.cap" class="tool-option">
          <label class="row"
            ><input type="checkbox" :checked="!!grant(o)" @change="toggleTool(o)" />{{ o.name }}</label
          >
          <div v-for="g in tools.filter((g) => g.service === o.service && g.cap === o.cap)" :key="g.cap">
            <div class="pair" v-if="o.fields.length">
              <label class="field"
                ><span>限制参数</span
                ><select v-model="g.field">
                  <option value="">按业务系统授权，不额外限制</option>
                  <option v-for="field in o.fields" :key="field">{{ field }}</option>
                </select></label
              >
              <label v-if="g.field" class="field"
                ><span>允许的值</span><input v-model="g.list" placeholder="例如 A01，A02"
              /></label>
            </div>
          </div>
        </div>
      </section>
      <section>
        <h3>允许个人委托的成员</h3>
        <p class="hint">
          上岗后，选中的成员可在自己已有的权限内交办个人事项。主管和管理员可另行管理岗位工作。
        </p>
        <div class="row wrap" v-if="people.some((p) => p.role !== 'owner' && p.id !== form.manager)">
          <label
            v-for="p in people.filter((p) => p.role !== 'owner' && p.id !== form.manager)"
            :key="p.id"
            class="row"
            ><input type="checkbox" v-model="form.dispatchers" :value="p.id" />{{ p.name }}</label
          >
        </div>
        <p class="hint" v-else>可在「团队与权限」邀请更多成员。</p>
      </section>
    </div>
    <template #footer
      ><button class="secondary" @click="emit('close')">取消</button
      ><Btn class="primary" :why="why" @click="submit"
        ><Check />{{ old ? '保存变更' : '创建并试岗' }}</Btn
      ></template
    >
  </Modal>
</template>
<style scoped>
.pair,
.agent-pick {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.agency-filter {
  width: 180px;
  font-size: 13px;
}
.agent-pick {
  margin-top: 10px;
  gap: 9px;
  max-height: 252px;
  overflow: auto;
  padding: 2px;
}
.agent-pick label {
  display: flex;
  align-items: center;
  gap: 9px;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px;
  cursor: pointer;
  font-size: 13px;
}
.agent-pick label.picked {
  border-color: var(--purple);
  background: #f7f6ff;
}
.agent-pick small {
  display: block;
  font-size: 11px;
}
.staff-form section {
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.staff-form .hint {
  margin: 6px 0;
}
.tool-option {
  padding: 10px 0;
}
.tool-option .pair {
  margin-top: 9px;
}
@media (max-width: 525px) {
  .pair,
  .agent-pick {
    grid-template-columns: 1fr;
  }
}
</style>
