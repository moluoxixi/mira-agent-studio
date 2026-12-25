<script setup lang="ts">
import { ref, computed } from 'vue'
import { admin } from '../../../../../permissions/access'
import { dateTime } from '../../../../../utils/time'
import { go } from '../../../../../router/navigation'
import { member, modelName, team } from '../../../../../composables/useSession'
import {
  type Report,
  type Panel,
  type Dialog,
  type Drill,
  ratio,
  showNumber as fmt,
  yuan,
  roundMoney,
} from '@mira/domain/billing'
import Empty from '../../../../../components/Empty/index.vue'
import BillingReceipts from '../BillingReceipts/index.vue'
import { logPath } from '@mira/domain/logs'
const props = defineProps<{
  tab: string
  data: Report
  panel: Panel
  drill: Drill
  open: Dialog
  openLog: (id: string) => void
}>()
const status = ref(''),
  q = ref(''),
  checking = ref('')
const emit = defineEmits<{ refresh: [] }>()
const visible = computed(() => props.data.monitor.filter((m) => !status.value || m.status === status.value))
const changes = computed(() =>
  props.panel.audits.filter((a) => !q.value || JSON.stringify(a).includes(q.value.trim())),
)
const name = (id: string) => team.value.agents.find((a) => a.id === id)?.draft.name || id
</script>
<template>
  <template v-if="tab === 'monitor'">
    <section class="web-card stack">
      <div class="row wrap">
        <h3 class="grow">运行监控 · 并发 {{ data.running }}</h3>
        <select v-model="status" aria-label="任务状态" class="auto">
          <option value="">全部状态</option>
          <option v-for="v in [...new Set(data.monitor.map((m) => m.status))]">{{ v }}</option>
        </select>
      </div>
      <p class="hint">
        显示筛选期内的任务及仍在处理的工作。并发按运行链去重，等待和暂停会释放执行资源。部分成功、送达未知或回收待确认时，请先人工核对。
      </p>
      <details class="bill-detail" v-for="m in visible" :key="m.id">
        <summary>
          <span class="pill">{{ m.status }}</span> {{ m.id }} · {{ member(m.owner) }} · {{ yuan(m.cost) }}
          <small>{{ dateTime(m.at) }} · 并发 {{ m.active }} · 待核对 {{ m.pending }}</small>
        </summary>
        <div class="stack small">
          <div class="row wrap">
            <button class="text-btn" @click="openLog(m.id)">查看调用链 ↗</button>
            <button class="text-btn" @click="drill('root', m.id)">核对费用</button>
            <button class="primary sm" v-if="m.pending" @click="checking = m.id">人工核对回执</button
            ><button
              class="secondary sm"
              v-if="!['已完成', '已取消'].includes(m.status)"
              @click="
                go(m.staffCase ? 'staff/' + m.employee + '/' + team.id + '/' + m.staffCase : 'tasks/' + m.id)
              "
            >
              查看原任务
            </button>
          </div>
          <div v-for="r in m.runs" :key="r.id" class="row wrap">
            <button class="text-btn" @click="openLog(r.id)">{{ name(r.agent) }} · {{ r.id }} ↗</button
            ><span>{{ r.status }} · {{ r.ms }} 毫秒 · 工作区{{ r.workspace || '无占用记录' }}</span
            ><small v-if="r.parent">父运行 {{ r.parent }}</small>
          </div>
          <div v-for="a in m.steps" :key="a.type + a.id" class="row wrap">
            <span>{{ a.type }}</span><strong
              :class="{ 'danger-text': ['失败', '用量待核对', '需核对回执'].includes(a.status) }"
              >{{ a.status }}</strong
            ><span>{{ a.ms }} 毫秒</span><button class="text-btn" @click="openLog(a.id)">{{ a.id }} ↗</button>
          </div>
        </div>
      </details>
      <Empty v-if="!visible.length" title="暂无符合条件的任务" />
    </section>
    <BillingReceipts v-if="checking" :job="checking" @close="checking = ''" @refresh="emit('refresh')" />
  </template>
  <template v-if="tab === 'analysis'">
    <section class="web-card stack">
      <h3>同类任务成本</h3>
      <p class="hint">
        按主 Agent 与模型分组，纳入根任务下的协作、重试与外部调用。当前 {{ dateTime(data.since) }} 至
        {{ dateTime(data.until - 1) }}，对照 {{ dateTime(data.previous) }} 至
        {{ dateTime(data.since - 1) }}。建议供负责人复查，不自动改动配置。
      </p>
      <details class="bill-detail" v-for="a in data.insights" :key="a.id">
        <summary>
          {{ name(a.name) }} · {{ modelName(a.model) }} · 成功单价
          {{ a.perSuccess == null ? '暂无数据' : yuan(a.perSuccess) }}
          <small
            >完成 {{ ratio({ pass: a.success, total: a.sample }) }}（{{ a.success }} / {{ a.sample }}） · 建议
            {{ a.suggestions.length }} 条</small
          >
        </summary>
        <div class="stack small">
          <p>
            本期 {{ a.sample }} 件 {{ yuan(a.cost) }}，上期 {{ a.previousSample }} 件
            {{ yuan(a.previousCost) }} · 差额
            {{ a.previousSample ? yuan(roundMoney(a.cost - a.previousCost)) : '缺少对照数据' }} · 重试
            {{ yuan(a.retry) }} · {{ fmt(a.tokens) }} Token
          </p>
          <p class="hint" v-if="a.incomplete">存在未计价或待对账费用，暂不计算成功单价。</p>
          <p v-for="v in a.suggestions" class="info">{{ v }}</p>
          <div class="row wrap">
            <span>关联任务</span
            ><button v-for="id in a.roots" class="text-btn" @click="drill('root', id)">{{ id }}</button>
          </div>
        </div>
      </details>
      <Empty v-if="!data.insights.length" title="暂无正式根任务" />
    </section>
    <section v-if="admin" class="web-card stack">
      <div class="row wrap">
        <h3 class="grow">数字员工与人工对照</h3>
        <button v-if="team.members.some((m) => m.digital)" class="secondary" @click="open('baseline.save')">
          录入人工基线
        </button>
      </div>
      <p class="hint">
        按本期有最终验收的岗位事项归集运行和返工费用。单件成功成本以全部已知相关费用除以通过数。复核费用和节省工时按有样本的人工对照估算。
      </p>
      <div class="bill-scroll" v-if="data.staffing.length">
        <table>
          <thead>
            <tr>
              <th>员工</th>
              <th>通过 / 验收</th>
              <th>运行</th>
              <th>返工</th>
              <th>人工复核</th>
              <th>单件成功成本</th>
              <th>节省工时</th>
              <th>净收益</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="v in data.staffing">
              <td>{{ member(v.id) }}</td>
              <td>{{ v.passed }} / {{ v.cases }}</td>
              <td>{{ yuan(v.operation) }}</td>
              <td>{{ yuan(v.rework) }}</td>
              <td>{{ v.review == null ? '缺少对照数据' : yuan(v.review) }}</td>
              <td>{{ v.perSuccess == null ? '暂无数据' : yuan(v.perSuccess) }}</td>
              <td>{{ v.minutes == null ? '—' : fmt(v.minutes) + ' 分钟' }}</td>
              <td>{{ v.net == null ? '—' : yuan(v.net) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!panel.baselines.length" class="hint">缺少对照数据</p>
      <div v-for="b in panel.baselines" class="row wrap">
        <span
          >{{ member(b.id) }} · {{ dateTime(b.from) }} 至 {{ dateTime(b.to) }} · {{ b.sample }} 件 · 人工
          {{ b.minutes }} 分钟 / 件 · 复核 {{ b.reviewMinutes }} 分钟 / 件 · {{ yuan(b.hourly) }} / 小时</span
        ><button class="text-btn" @click="open('baseline.save', { ...b })">更新</button>
      </div>
    </section>
  </template>
  <section v-if="tab === 'audit' && admin" class="web-card stack">
    <div class="row wrap">
      <h3 class="grow">运营审计 · {{ changes.length }}</h3>
      <input class="auto" aria-label="搜索运营审计" v-model="q" placeholder="任务、调用、审批或回执编号" />
    </div>
    <p class="hint">
      决策保留当时的配额、已用、预留和审批编号。按审计编号可以回查日志。配置和权限变更也可从日志中心查询。
    </p>
    <button class="text-btn" @click="go('logs')">打开日志中心 ↗</button>
    <details class="bill-detail" v-for="a in changes" :key="a.id">
      <summary>
        {{ a.action }} · {{ a.target }}
        <small>{{ dateTime(a.at) }} · {{ a.by === '系统' ? '系统' : member(a.by) }} · {{ a.id }}</small>
      </summary>
      <div class="stack small">
        <p>{{ a.reason }} · 操作人 {{ a.by }}</p>
        <div class="row wrap">
          <button class="text-btn" @click="go(logPath(a.id, team.id))">审计记录 ↗</button
          ><button v-if="a.root" class="text-btn" @click="drill('root', a.root)">根任务 {{ a.root }}</button
          ><span v-if="a.call">调用 {{ a.call }}</span
          ><span v-if="a.receipt">回执 {{ a.receipt }}</span>
        </div>
        <template v-if="a.before"
          ><strong>变更前 / 校验依据</strong>
          <pre>{{ JSON.stringify(a.before, null, 2) }}</pre>
        </template>
        <template v-if="a.after"
          ><strong>变更后 / 结果</strong>
          <pre>{{ JSON.stringify(a.after, null, 2) }}</pre>
        </template>
      </div>
    </details>
    <Empty v-if="!changes.length" title="没有匹配的审计记录" />
  </section>
</template>
