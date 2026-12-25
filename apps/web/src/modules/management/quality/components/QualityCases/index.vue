<script setup lang="ts">
import { computed, ref } from 'vue'
import { caseNames, type CaseView } from '@mira/domain/quality-report'
import type { Question } from '@mira/domain/quality'
import { requestQuality } from '../../api'
import { attempt, ui } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { member, team, state } from '../../../../../composables/useSession'
import Modal from '../../../../../components/Modal/index.vue'
import QualityRule from '../QualityRule/index.vue'

const props = defineProps<{ issues: CaseView[] }>()
const emit = defineEmits<{ changed: [message: string]; test: [id: string] }>()
const filter = ref(''),
  key = ref(''),
  action = ref(''),
  reason = ref(''),
  assignee = ref(''),
  confirm = ref(false)
const selected = computed(() => props.issues.find((i) => i.id === key.value))
const agent = (item: CaseView) => team.value.agents.find((a) => a.id === item.agent)
const filtered = computed(() =>
  props.issues.filter((i) => !filter.value || (filter.value === 'mine' ? i.mine : i.status === filter.value)),
)
const titles: Record<string, string> = {
  assign: '指派核实',
  accept: '采纳并生成回归题',
  reject: '驳回纠错',
  close: '验证并结案',
}
const blank = (): Question => ({
  id: '',
  question: '',
  include: [],
  exclude: [],
  rule: { kind: 'exact', expected: '' },
  required: true,
})
const sample = ref<Question>(blank())
function open(item: CaseView, op: string) {
  key.value = item.id
  action.value = op
  assignee.value = item.assignee || agent(item)?.owner || ''
  reason.value = ''
  confirm.value = false
  sample.value = blank()
}
const why = computed(() =>
  ui.pending
    ? '正在处理，请稍候'
    : !reason.value.trim()
      ? '请填写处理原因'
      : action.value === 'assign' && !assignee.value
        ? '请选择本团队复核人'
        : action.value === 'accept' && (!confirm.value || !sample.value.question.trim())
          ? '请编辑脱敏题面并勾选入库确认'
          : '',
)
async function send() {
  const issue = selected.value
  if (!issue) return
  const result = await attempt(() =>
    requestQuality({
      team: team.value.id,
      op: 'handle',
      action: action.value,
      id: issue.id,
      rev: issue.rev,
      assignee: assignee.value,
      reason: reason.value,
      sample: sample.value,
      confirm: confirm.value,
      checkRev: agent(issue)?.checkRev || 0,
    }),
  )
  if (result) {
    key.value = ''
    emit('changed', '反馈进度已更新')
  }
}
</script>
<template>
  <section class="web-card stack">
    <div class="row wrap">
      <h3>纠错进度</h3>
      <small>{{ filtered.length }} 个问题</small>
      <select class="push" v-model="filter" aria-label="筛选反馈">
        <option value="">全部状态</option>
        <option value="mine">我提交的</option>
        <option v-for="(label, k) in caseNames" :key="k" :value="k">{{ label }}</option>
      </select>
    </div>
    <p class="hint">
      同一版本、问题和原因合并计数。仅获准的脱敏建议可用于核实，未确认内容不会改变题库、知识库或记忆。
    </p>
    <p class="info" v-if="!filtered.length">当前没有可查看的反馈。可在对话工作台的回答下选择“纠错与评审”。</p>
    <article v-for="item in filtered" :key="item.id" class="stack small item">
      <div class="row wrap">
        <span class="chip">{{ caseNames[item.status] }}</span>
        <strong>{{ agent(item)?.draft.name }} · v{{ item.version }} · {{ item.reason }}</strong>
        <small>{{ item.manage ? item.count + ' 人反馈' : item.private ? '仅本人可见' : '我提交的' }}</small>
        <small class="push">{{ dateTime(item.at) }}</small>
      </div>
      <p class="hint">
        {{ item.id }} <span v-if="item.assignee">· 核实人 {{ member(item.assignee) }}</span>
      </p>
      <p class="info" v-for="s in item.suggestions">建议答案 · {{ s }}</p>
      <details v-if="item.history.length">
        <summary>处理记录</summary>
        <p class="history" v-for="event in item.history">
          {{ dateTime(event.at) }} · {{ event.action }} {{ event.by }} {{ event.reason }}
        </p>
      </details>
      <p v-if="item.fixedVersion" class="hint">
        原始 v{{ item.version }} → 修复 v{{ item.fixedVersion }} {{ item.previous }} {{ item.fixed }}
      </p>
      <template v-if="!['closed', 'rejected'].includes(item.status)">
        <p v-if="item.manage && item.status === 'accepted'" class="info">
          请在题库用同一组样例试跑原版 v{{ item.version }} 和已上线修复版。复现旧版错误且新版通过后可结案。
        </p>
        <div class="row wrap" v-if="item.manage">
          <button
            v-if="agent(item)?.owner === state.me.id || state.role === 'owner'"
            class="secondary sm"
            @click="open(item, 'assign')"
          >
            指派核实
          </button>
          <template v-if="item.status === 'accepted'">
            <button class="secondary sm" @click="emit('test', item.agent)">去复测</button>
            <Btn
              class="primary sm"
              :why="!item.canAdopt ? '反馈人已撤权，请重新取得脱敏入库授权' : ''"
              @click="open(item, 'close')"
              >验证并结案</Btn
            >
          </template>
          <template v-else>
            <button class="secondary sm" @click="open(item, 'reject')">驳回</button>
            <Btn
              class="primary sm"
              :why="!item.canAdopt ? '反馈人尚未授权，需在纠错入口确认脱敏与入库用途' : ''"
              @click="open(item, 'accept')"
              >采纳并生成回归题</Btn
            >
          </template>
        </div>
        <button v-if="item.private && item.mine" class="text-btn" @click="open(item, 'reject')">
          撤回反馈
        </button>
      </template>
    </article>
  </section>
  <Modal
    v-if="selected"
    :title="selected.private ? '撤回反馈' : titles[action]"
    :width="action === 'accept' ? 660 : 480"
    :exit="() => (key = '')"
  >
    <div class="stack">
      <p>{{ selected.reason }} · {{ agent(selected)?.draft.name }} v{{ selected.version }}</p>
      <label class="field" v-if="action === 'assign'"
        ><span>核实人</span
        ><select v-model="assignee">
          <option
            v-for="m in team.members.filter((m) => m.role !== 'member' && !m.digital)"
            :key="m.id"
            :value="m.id"
          >
            {{ m.name }}
          </option>
        </select></label
      >
      <template v-if="action === 'accept'">
        <p class="info">请用虚构数据重新编写一道必过题，保留原错误的判定条件。不会复制原回答和建议。</p>
        <QualityRule :sample="sample" fixed />
        <label class="row"
          ><input type="checkbox" v-model="confirm" />我已核实错误，确认样例已脱敏且可用于团队题库</label
        >
      </template>
      <label class="field"
        ><span>处理原因</span
        ><textarea
          rows="3"
          maxlength="400"
          v-model="reason"
          placeholder="说明核实依据与决定，勿填写原始业务数据。"
        />
      </label>
    </div>
    <template #footer
      ><button class="secondary" @click="key = ''">取消</button>
      <Btn class="primary" :why="why" @click="send">{{ selected.private ? '撤回反馈' : titles[action] }}</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.item {
  border-top: 1px solid var(--line);
  padding-top: 18px;
  overflow-wrap: anywhere;
}
summary {
  color: var(--purple);
  cursor: pointer;
  font-size: 13px;
}
.history {
  border-left: 2px solid var(--line);
  padding: 6px 12px;
  margin-top: 5px;
  font-size: 13px;
}
select.push {
  width: auto;
  max-width: 100%;
}
</style>
