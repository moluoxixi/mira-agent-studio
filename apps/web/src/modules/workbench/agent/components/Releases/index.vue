<script setup lang="ts">
import { releaseBindings, trialSummary } from '../../release-details'
import { ref, computed } from 'vue'
import { Plus, RotateCcw, Link2, ArrowRight } from '@lucide/vue'
import {
  configDiff,
  liveOf,
  formatVersion,
  last,
  scoreChecks,
  canPublish,
  type Release,
} from '@mira/domain/types'
import type { Audience } from '@mira/contracts/agents'
import { skillRight } from '@mira/domain/skill-access'
import { ui, show, close, intoClipboard } from '../../../../../composables/useUi'
import { team, state, modelName, member } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { act } from '../../../../../composables/useWorkspace'
import { publish } from '../../../../../permissions/access'
import { publishedLink, go } from '../../../../../router/navigation'
import Modal from '../../../../../components/Modal/index.vue'
import { needsReview, skillBindingIssue, skillRelease } from '../../../../resources/skills/public'
import ConfigDiff from '../ConfigDiff/index.vue'
import Empty from '../../../../../components/Empty/index.vue'
const id = ui.payload.id
const a = computed(() => team.value.agents.find((a) => a.id === id)!)
const history = ui.dialog === 'history',
  rollback = ui.dialog === 'rollback'
const target: Release | undefined = rollback ? a.value.releases.find((r) => r.v === ui.payload.v) : undefined
const current = liveOf(a.value) || last(a.value.releases)
const config = target?.config || a.value.draft
const rev = a.value.rev
const audience = ref<Audience>(current?.audience || 'team'),
  members = ref<string[]>(
    current?.members.filter(
      (id) => team.value.members.some((m) => m.id === id) && !a.value.revoked?.includes(id),
    ) || [],
  )
const note = ref('')
const pilot = ref<string[]>([])
const reviewers = computed(() =>
  team.value.members.filter(
    (m) =>
      !m.digital &&
      m.id !== state.value.me.id &&
      canPublish(m.role) &&
      !team.value.absences?.some((a) => a.user === m.id && a.until > Date.now()) &&
      config.skills.every((b) => {
        const skill = team.value.skills.find((s) => s.id === b.id)
        const me = team.value.members.find((v) => v.id === state.value.me.id)
        // With bind-only access the complete grant list is deliberately hidden.
        return skill && me && (!skillRight(skill, me, 'read') || skillRight(skill, m, 'publish'))
      }),
  ),
)
const reviewer = ref('')
function openTeam() {
  close()
  go('team')
}

async function stopPilot() {
  if (
    a.value.pilot &&
    confirm('停止试点后，试点组将恢复原来的线上版本，草稿不变。确认停止吗？') &&
    (await act(
      { op: 'agent.stopPilot', id, rev, v: a.value.pilot.v, releaseRev: a.value.releaseRev || 0 },
      '试点已停止，原线上版本继续服务',
    ))
  )
    close()
}
const requiredReview = computed(() => needsReview(config))
const request = ref(requiredReview.value)
const releaseSkills = computed(() => skillRelease(config, id, request.value))
const compare = ref(current?.v || 0)
async function restore(v: number) {
  if (!confirm('用 v' + v + ' 覆盖当前草稿？在线版本不会变化。')) return
  if (await act({ op: 'agent.restoreDraft', id, rev, v }, '已恢复草稿，请试跑并检查配置')) {
    ui.editorKey++
    close()
  }
}
const scope = { team: '团队全员', private: '仅负责人', selected: '指定成员' }
const title = history ? '版本记录' : rollback ? '回滚到 ' + formatVersion(target!.v) : '发布 Agent'
const change = configDiff(current?.config, config)
const can = computed(() =>
  ui.pending
    ? '正在保存，请等操作完成'
    : request.value && !reviewers.value.length
      ? '缺少其他合格审核人，请管理员分配在岗发布人并核对技能发布权'
      : request.value && reviewer.value && !reviewers.value.some((m) => m.id === reviewer.value)
        ? '原审核人不可用，请重新选择或自动匹配'
        : audience.value === 'selected' && !members.value.length
          ? '请先选择至少一位成员'
          : !config.prompt.trim()
            ? '请回到编辑页填写角色提示词'
            : !team.value.models.includes(config.model)
              ? '请先恢复模型授权或修改配置'
              : releaseSkills.value.issue,
)
const runs = computed(() =>
  state.value.runs.filter((r) => r.agentId === id && !r.v && r.currentDraft && r.status === 'done'),
)
const ratings = computed(() => trialSummary(runs.value))
const bindings = computed(() => releaseBindings(team.value, config))
const score = computed(() =>
  scoreChecks(
    a.value.checks,
    state.value.runs.filter((r) => r.agentId === id && r.currentDraft && r.currentCheck),
  ),
)
async function release() {
  if (
    await act(
      {
        op: request.value ? 'agent.review' : rollback ? 'agent.rollback' : 'agent.publish',
        id,
        rev,
        v: target?.v,
        releaseRev: a.value.releaseRev || 0,
        pilot: pilot.value,
        reviewer: request.value ? reviewer.value : undefined,
        note: note.value,
        audience: audience.value,
        members: members.value,
      },
      request.value ? '已提交，请在审核中心查看进度' : rollback ? '已回滚并发布新版本' : '已发布新版本',
    )
  ) {
    close()
  }
}
</script>
<template>
  <Modal :title="title" :width="550">
    <template v-if="history">
      <div class="row">
        <strong class="grow ellipsis">{{ a.draft.name }}</strong><button
          v-if="a.live"
          class="text-btn"
          @click="intoClipboard(publishedLink(a))"
        >
          <Link2 />复制使用链接
        </button>
      </div>
      <Empty v-if="!a.releases.length" title="暂未发布" detail="首次发布后就可以查看和回滚历史版本。" />
      <label class="field" v-if="a.releases.length > 1" style="margin-top: 18px"
        ><span>比较基准</span
        ><select v-model.number="compare">
          <option v-for="v of [...a.releases].reverse()" :value="v.v">
            v{{ v.v }} · {{ v.note || dateTime(v.at) }}
          </option>
        </select></label
      >
      <div v-if="a.pilot" class="info">
        v{{ a.pilot.v }} 试点中 · {{ a.pilot.members.map(member).join('、') }}
        <button v-if="publish" class="text-btn" @click="stopPilot">停止试点，恢复原版</button>
      </div>
      <div class="versions">
        <div class="version" v-for="r in [...a.releases].reverse()" :key="r.v">
          <div class="row wrap">
            <strong>{{ formatVersion(r.v) }}</strong>
            <span class="state-dot live" v-if="r.v === a.live">当前在线</span>
            <small>{{ scope[r.audience] }}</small>
            <button v-if="r.v !== a.live" class="text-btn push" @click="show('rollback', { id, v: r.v })">
              <RotateCcw />回滚至此版
            </button>
          </div>
          <p>{{ r.note || (r.restored ? '从 ' + formatVersion(r.restored) + ' 回滚' : '未填写版本说明') }}</p>
          <p class="hint">
            {{ r.by }} · {{ dateTime(r.at) }} · {{ r.runId ? '试跑 ' + r.runId : '无试跑记录' }}
          </p>
          <p class="hint" v-if="r.score">
            发布时检查 · 通过 {{ r.score.passed }} · 未通过 {{ r.score.failed }} · 未验证
            {{ r.score.untested }}
          </p>
          <div class="row">
            <Btn class="text-btn" :why="skillBindingIssue(r.config, id)" @click="restore(r.v)"
              >恢复到草稿</Btn
            >
          </div>
          <details v-if="r.v !== compare">
            <summary>与 v{{ compare }} 比较</summary>
            <ConfigDiff :before="a.releases.find((x) => x.v === compare)?.config" :after="r.config" />
          </details>
          <details>
            <summary>查看版本配置</summary>
            <div class="detail">
              <p class="hint">版本中的正文与绑定来自发布记录。资源名称、环境详情与可用状态按当前团队显示。</p>
              <ConfigDiff :after="r.config" :after-label="formatVersion(r.v)" />
            </div>
          </details>
        </div>
      </div>
    </template>
    <div class="stack" v-else>
      <div class="info" :class="{ warn: rollback }">
        <strong>{{ config.name }} · {{ formatVersion(a.releases.length + 1) }}</strong>
        {{
          rollback
            ? '回滚将发布一个新版本，保留当前草稿和修订号。请核对使用范围，已撤销的授权不会恢复。'
            : '发布后，新会话会使用这份配置。之后编辑草稿不会影响已发布版本。'
        }}
      </div>
      <div class="summary-table">
        <div><span>模型</span>{{ modelName(config.model) }}</div>
        <div v-if="config.requireLookup"><span>查询依据</span>须取得本轮知识库命中或只读工具结果</div>
        <div><span>回复方式</span>{{ config.delivery === 'complete' ? '整段返回' : '流式返回 · SSE' }}</div>
        <template v-for="(value, label) in bindings" :key="label">
          <div v-if="value">
            <span>{{ label }}</span>
            <div class="selection">{{ value }}</div>
          </div>
        </template>
        <div v-if="current"><span>配置变化</span>{{ change.join('、') || '配置未变' }}</div>
        <div v-if="!rollback">
          <span>本次试跑</span>
          <div v-if="ratings.total">
            完成 {{ ratings.total }} 次 · 符合预期 {{ ratings.good }} ·
            <strong :class="{ 'danger-text': ratings.bad }">不符合预期 {{ ratings.bad }}</strong>
            · 未评价 {{ ratings.unrated }}
          </div>
          <div v-else>暂无当前草稿已完成的试跑，建议先试跑</div>
        </div>
        <div v-if="score && !rollback" :class="{ 'danger-text': score.failed }">
          <span>逐题检查</span>通过 {{ score.passed }} · 未通过 {{ score.failed }} · 未验证
          {{ score.untested }}
        </div>
      </div>
      <p v-if="!rollback && ratings.bad" class="info warn" role="status">
        当前草稿有 {{ ratings.bad }} 次试跑不符合预期。请核对回答和查询来源，再决定是否发布。
      </p>
      <details v-if="current && change.length">
        <summary>核对配置差异</summary>
        <ConfigDiff :before="current.config" :after="config" />
      </details>
      <p v-if="releaseSkills.issue" class="info warn">{{ releaseSkills.issue }}</p>
      <div v-else-if="releaseSkills.restricted?.length" class="info">
        <strong>专属技能仍按原范围使用</strong>
        <div v-for="item in releaseSkills.restricted">{{ item }}</div>
        发布不会扩大技能授权。若指定了工号，工号还须绑定此 Agent。
      </div>
      <p class="info warn" v-if="score?.failed && !rollback">
        有测试未通过。建议先在编辑页打开「测试集」，核对回答后再决定是否发布。
      </p>
      <label class="field"
        ><span>使用范围</span
        ><select v-model="audience">
          <option value="team">团队全员</option>
          <option value="private">仅负责人（{{ member(a.owner) }}）</option>
          <option value="selected">指定成员与负责人</option>
        </select></label
      >
      <div class="stack small" v-if="audience === 'selected'">
        <label v-for="m of team.members.filter((m) => m.id !== a.owner)" :key="m.id" class="row"
          ><input type="checkbox" v-model="members" :value="m.id" />{{ m.name }}
          <span class="hint">{{ m.id.slice(-5) }}</span></label
        >
        <p class="hint" v-if="team.members.length === 1">
          当前只有负责人，请先邀请其他成员，或选择仅负责人。
        </p>
      </div>
      <details v-if="a.live && !a.pilot && !rollback">
        <summary>仅向部分成员试点（可选）</summary>
        <p class="hint">勾选成员先用新版，其余成员使用原版。可在版本记录中停止试点。</p>
        <label class="web-check" v-for="m in team.members.filter((m) => !m.digital)" :key="m.id"
          ><input type="checkbox" :value="m.id" v-model="pilot" />{{ m.name }}</label
        >
      </details>
      <p v-if="a.pilot" class="info warn">
        正在试点 v{{ a.pilot.v }}。此次正式发布将结束试点并按所选范围上线。
      </p>
      <label class="field" v-if="request"
        ><span>指派审核人</span
        ><select v-model="reviewer">
          <option value="">自动匹配有权处理的审核人</option>
          <option v-for="m in reviewers" :key="m.id" :value="m.id">{{ m.name }}</option>
        </select></label
      >
      <p v-if="request && !reviewers.length" class="info warn">
        请管理员分配另一位在岗发布人，并核对技能发布权。
        <button
          v-if="team.members.some((m) => m.id === state.me.id && m.role === 'owner')"
          class="text-btn"
          @click="openTeam"
        >
          前往团队与权限
        </button>
      </p>
      <p class="info" v-if="requiredReview">
        {{
          team.requireReview
            ? '此团队要求由另一位发布人审核后上线。'
            : publish
              ? '你有绑定权，提交后需由获得技能发布权的发布人或管理员审核。'
              : '提交后，由具备所需技能发布权的发布人或管理员审核。'
        }}
      </p>
      <label v-else class="web-check"
        ><input type="checkbox" v-model="request" />先提交审核，由发布人确认后上线</label
      >
      <p class="hint" v-if="team.requireTests">
        需成功试跑并通过全部必过题。回滚时可以先恢复到草稿，重新测试再提交。
      </p>
      <label class="field"
        ><span>版本说明</span
        ><textarea rows="3" v-model="note" maxlength="240" placeholder="记录这次上线的主要变化（选填）" />
      </label>
    </div>
    <template #footer>
      <button class="secondary" @click="close">{{ history ? '关闭' : '取消' }}</button>
      <button v-if="history" class="primary" @click="show('publish', { id })">
        <Plus />{{ requiredReview ? '申请发布' : '发布新版本' }}
      </button>
      <Btn v-if="!history" class="primary" :why="can" @click="release"
        >{{ request ? '提交审核' : rollback ? '确认回滚并发布' : '确认发布' }}<ArrowRight
      /></Btn>
    </template>
  </Modal>
</template>
<style scoped>
.version {
  padding: 18px 0;
  border-bottom: 1px solid var(--line);
}
.version p {
  margin-top: 6px;
  overflow-wrap: anywhere;
}
.version:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.version details {
  margin-top: 11px;
}
.version summary {
  cursor: pointer;
  color: var(--purple);
  font-size: 13px;
}
.version .detail :is(.hint) {
  margin: 10px 0;
}
.selection {
  min-width: 0;
  white-space: pre-line;
}
</style>
