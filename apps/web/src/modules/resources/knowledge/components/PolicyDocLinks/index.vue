<script setup lang="ts">
import { computed, ref } from 'vue'
import { admin } from '../../../../../permissions/access'
import { team } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { ui } from '../../../../../composables/useUi'
import type { Service } from '@mira/contracts/mcp'
import { policyMinute, type PolicyLinkView, type PolicyMutation } from '@mira/domain/policy-doc'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ library?: Service; links: PolicyLinkView[]; mutate: PolicyMutation }>()
const titles = {
  offer: '提供只读原库',
  accept: '接收原库',
  confirmLink: '确认联验结果',
  revokeLink: '停止原库接入',
}
const states = {
  pending: '待接入',
  active: '已联验 · 逐次复核',
  paused: '无法核实，已暂停',
  revoked: '已停止',
}
const operation = ref<keyof typeof titles>()
const target = ref(''),
  record = ref(''),
  charge = ref(''),
  name = ref('')
const seconds = ref(30),
  concurrency = ref(1),
  availability = ref(99.9),
  until = ref('')
const docs = ref<string[]>([]),
  agreed = ref(false)
const chosen = ref<PolicyLinkView>()
const busy = computed(() => (ui.pending ? '正在核对，请稍候重试' : ''))
const offerWhy = computed(
  () =>
    busy.value ||
    (!props.library ||
    props.library.type !== 'knowledge' ||
    props.library.index?.active ||
    props.library.policy?.link
      ? '请先选择本团队保管的本地知识库'
      : props.library.policy?.scope !== 'selected'
        ? '请先在人员与岗位中改为逐人授权'
        : !props.library.documents?.length
          ? '请先添加有权查看的原文'
          : ''),
)
const submitWhy = computed(() => {
  if (busy.value) return busy.value
  if (!agreed.value) return '请先核对协议和影响范围并勾选确认'
  if (operation.value === 'accept' && !name.value.trim()) return '请填写接收后的知识库名称'
  if (operation.value === 'offer') {
    if (!target.value.trim() || !record.value.trim() || !charge.value.trim())
      return '请补充接收团队、协议编号和费用约定'
    if (!docs.value.length) return '请选择原库授权的文档'
    if (
      !seconds.value ||
      !concurrency.value ||
      availability.value <= 0 ||
      availability.value > 100 ||
      !until.value ||
      Date.parse(until.value) <= Date.now()
    )
      return '请核对并发、撤权、可用性和将来的截止时间'
  }
  return ''
})
function open(op: keyof typeof titles, item?: PolicyLinkView) {
  chosen.value = item
  agreed.value = false
  docs.value = []
  name.value = item?.name || ''
  until.value = policyMinute(Date.now() + 180 * 86400000)
  operation.value = op
}
function send() {
  return props.mutate(
    {
      op: operation.value!,
      link: chosen.value?.id,
      rev: chosen.value?.rev,
      recipient: target.value,
      name: name.value,
      record: record.value,
      docs: docs.value,
      charge: charge.value,
      concurrency: concurrency.value,
      availability: Math.round(availability.value * 100),
      revokeSeconds: seconds.value,
      until: Date.parse(until.value),
      confirmed: agreed.value,
    },
    '接入状态已更新',
  )
}
</script>
<template>
  <div class="web-card stack">
    <div class="row wrap">
      <h3 class="grow">同一部署内的跨团队原库</h3>
      <Btn v-if="admin" class="secondary sm" :why="offerWhy" @click="open('offer')">提供只读原库</Btn>
    </div>
    <p class="hint">
      本团队编号
      {{
        team.id
      }}。原库管理员指定接收团队和文档，接收方逐人授权。双方共有的两个登录账号须分别实测，一个可读原文，另一个仅可检索或被拒绝。
    </p>
    <p class="role-note">
      只在使用时读取原库，不复制文档和索引。每次复核原库及本团队授权，过期、撤回或来源不可核实时暂停使用。普通
      RAGFlow 连接不代表完成原库联验。
    </p>
  </div>
  <div v-if="!links.length" class="web-card">
    <p class="hint">还没有接入记录。请联系原库团队提供只读授权。</p>
  </div>
  <article class="web-card stack" v-for="l of links" :key="l.id">
    <div class="row wrap">
      <strong class="grow">{{ l.name }} · {{ l.direction === 'incoming' ? '接收' : '提供' }}</strong>
      <b :class="{ success: l.state === 'active' }">{{ states[l.state] }}</b>
    </div>
    <p class="hint">
      授权 {{ l.count }} 份文档 · 约定 {{ l.revokeSeconds }} 秒内撤权 · 并发 {{ l.concurrency }} · 可用性目标
      {{ l.availability / 100 }}%<br />授权至 {{ dateTime(l.until)
      }}<template v-if="admin"> · 协议 {{ l.record }} · 费用 {{ l.charge }}</template>
    </p>
    <p class="hint" v-if="l.state === 'pending' && l.direction === 'incoming' && l.service">
      先在对应原库的「人员与岗位」授权，再由两个账号各自登录并点击实测。第一份文档用于权限对照，结果有效期 24
      小时。
    </p>
    <div class="stack small" v-if="l.probes?.length">
      <strong>联验记录</strong>
      <p class="hint" v-if="l.probeDoc">
        联验文档 {{ l.probeDoc }}
        <template v-if="l.confirmed"> · 确认时间 {{ dateTime(l.confirmed) }}</template>
      </p>
      <p v-for="p in l.probes" class="hint">
        {{ p.name }} · {{ p.decision }} {{ p.v ? ' · v' + p.v + ' 第 ' + p.part + ' 段' : '' }} ·
        {{ p.ms }} 毫秒 · {{ dateTime(p.at) }}
      </p>
    </div>
    <div class="row wrap" v-if="l.state !== 'revoked'">
      <template v-if="l.direction === 'incoming' && l.state === 'pending'">
        <Btn v-if="!l.service && admin" class="primary sm" :why="busy" @click="open('accept', l)"
          >接收并配置授权</Btn
        >
        <template v-else-if="l.service">
          <Btn
            class="secondary sm"
            :why="busy"
            @click="mutate({ op: 'probe', link: l.id, rev: l.rev }, '已用当前登录身份核对原库授权')"
            >{{ l.tested ? '重新实测' : '用本人账号实测' }}</Btn
          >
          <Btn
            v-if="admin"
            class="primary sm"
            :why="busy || (!l.pair ? '请先由两种不同权限的账号各自实测' : '')"
            @click="open('confirmLink', l)"
            >确认联验</Btn
          >
        </template>
      </template>
      <Btn v-if="admin" class="text-btn danger-text" :why="busy" @click="open('revokeLink', l)">停止接入</Btn>
    </div>
  </article>
  <Modal v-if="operation" :title="titles[operation]" :width="640" :exit="() => (operation = undefined)">
    <div class="stack">
      <template v-if="operation === 'offer'">
        <strong>{{ library?.name }}</strong>
        <div class="policy-grid">
          <label class="field"><span>接收团队编号</span><input v-model="target" maxlength="64" /></label>
          <label class="field"
            ><span>双方确认记录编号</span
            ><input v-model="record" maxlength="80" placeholder="只填编号，勿填密钥"
          /></label>
          <label class="field"
            ><span>撤权时限（秒）</span><input type="number" min="1" max="86400" v-model.number="seconds"
          /></label>
          <label class="field"
            ><span>约定并发数</span><input type="number" min="1" max="10000" v-model.number="concurrency"
          /></label>
          <label class="field"
            ><span>可用性目标（%）</span
            ><input type="number" step="0.01" max="100" min="0.01" v-model.number="availability"
          /></label>
          <label class="field"
            ><span>费用约定</span><input v-model="charge" maxlength="80" placeholder="例如，团队内部免计费"
          /></label>
          <label class="field"
            ><span>接入截止时间</span><input type="datetime-local" v-model="until"
          /></label>
        </div>
        <p class="hint">仅勾选允许只读使用的文档，第一份勾选的文档用于联验。</p>
        <div class="docs">
          <label class="row" v-for="d in library?.documents" :key="d.id"
            ><input type="checkbox" v-model="docs" :value="d.id" />{{ d.name }} · v{{ d.v }}</label
          >
        </div>
      </template>
      <label v-if="operation === 'accept'" class="field"
        ><span>在本团队显示的名称</span><input v-model="name" maxlength="40"
      /></label>
      <p v-if="chosen">
        {{ chosen.name }} · {{ chosen.count }} 份文档 · 协议 {{ chosen.record }} · 截止
        {{ dateTime(chosen.until) }}
      </p>
      <label class="row policy-agree"
        ><input type="checkbox" v-model="agreed" />{{
          operation === 'revokeLink'
            ? '确认立即停止该接入，相关检索、原文和历史引用将不可用。'
            : '已与对方确认逐人授权、文档编号、版本定位、原文鉴权、撤权时限、并发、可用性和费用。'
        }}</label
      >
    </div>
    <template #footer>
      <button class="secondary" @click="operation = undefined">取消</button>
      <Btn class="primary" :why="submitWhy" @click="send">{{ titles[operation] }}</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.docs {
  display: grid;
  gap: 10px;
  max-height: 30vh;
  overflow: auto;
  overflow-wrap: anywhere;
  font-size: 13px;
}
</style>
