<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  Plus,
  Search,
  Boxes,
  Bot,
  NotebookPen,
  BookOpenText,
  Cable,
  ArrowRight,
  RefreshCw,
  Copy,
  Eye,
} from '@lucide/vue'
import type { SkillListing as Contribution } from '@mira/domain/skill-distribution'
import { type CatalogKind, catalogLabels, catalogMcp, reviewLabel } from '@mira/domain/web'
import { last, liveOf } from '@mira/domain/types'
import { team, state } from '../../../composables/useSession'
import { admin, edit, publish } from '../../../permissions/access'
import { go, current } from '../../../router/navigation'
import { ui, attempt, intoClipboard, show } from '../../../composables/useUi'
import { requestCatalog } from './api'
import { act } from '../../../composables/useWorkspace'
import { dateTime } from '../../../utils/time'
import { online } from '../../workbench/agent/public'
import Avatar from '../../../components/Avatar/index.vue'
import Modal from '../../../components/Modal/index.vue'
import Empty from '../../../components/Empty/index.vue'
import { SkillDistribution } from '../skills/ui'
import { InboxTarget } from '../../workbench/inbox/ui'
import { useInboxTarget } from '../../workbench/inbox/public'
const [, route, itemId] = current.value.split('/')
const { target, missing, deny } = useInboxTarget(route === 'review' ? itemId : '')
const icons = { skill: Boxes, agent: Bot, prompt: NotebookPen, knowledge: BookOpenText, mcp: Cable }
const q = ref(''),
  category = ref(''),
  items = ref<Contribution[]>([]),
  ready = ref(false)
const tabs = computed(() => [
  '已上架',
  ...(publish.value ? ['企业 Skill 中心'] : []),
  ...(edit.value ? ['我的贡献'] : []),
  ...(publish.value ? ['待我审核', '团队记录'] : []),
])
const tab = ref(
  current.value === 'catalog/distribution' && publish.value
    ? '企业 Skill 中心'
    : route === 'review' && publish.value
      ? '待我审核'
      : current.value === 'catalog/mine' && edit.value
        ? '我的贡献'
        : '已上架',
)
const stat = { ...reviewLabel, removed: '已下架' }
const audienceNames = { team: '仅本团队', selected: '指定团队', public: '全平台成员' }
const activeTypes = Object.fromEntries(
  Object.entries(catalogLabels).filter(([key]) => key !== 'knowledge'),
) as Omit<typeof catalogLabels, 'knowledge'>
const filterTypes = computed(() =>
  ['我的贡献', '团队记录'].includes(tab.value) && items.value.some((c) => c.kind === 'knowledge')
    ? catalogLabels
    : activeTypes,
)
const results = computed(() =>
  items.value.filter((c) => {
    if (
      (q.value &&
        !(c.name + ' ' + c.description + ' ' + c.teamName)
          .toLowerCase()
          .includes(q.value.trim().toLowerCase())) ||
      (category.value && category.value !== c.kind)
    )
      return false
    if (tab.value === '我的贡献') return c.user === state.value.me.id && c.team === team.value.id
    if (c.historyOnly) return tab.value === '团队记录' && c.team === team.value.id
    if (tab.value === '待我审核') return c.status === 'pending' && c.team === team.value.id
    if (tab.value === '团队记录') return c.team === team.value.id
    return c.status === 'approved'
  }),
)
const initial = ref('')
const refreshKey = ref(0)
let seq = 0
async function load() {
  if (missing.value) return
  const id = team.value.id,
    n = ++seq
  const rows = await attempt(() => requestCatalog<Contribution[]>({ team: id }))
  if (id !== team.value.id || seq !== n || missing.value) return
  items.value = rows || []
  ready.value = true
  if (!target.value) return
  const item = items.value.find((c) => c.team === id && c.id === target.value && c.status === 'pending')
  if (
    !item ||
    item.historyOnly ||
    !publish.value ||
    (team.value.requireReview && item.user === state.value.me.id) ||
    team.value.absences?.some((a) => a.user === state.value.me.id && a.until > Date.now())
  ) {
    return deny()
  }
  if (modal.value === 'inspect' && picked.value?.revision === item.revision) picked.value = item
  else inspect(item)
}
function reload() {
  refreshKey.value++
  void load()
}
type Candidate = { id: string; name: string; v: number; body: string; desc?: string }
const modal = ref(''),
  picked = ref<Contribution>(),
  note = ref(''),
  name = ref(''),
  reason = ref(''),
  slug = ref(''),
  copyScope = ref('personal')
const kind = ref<CatalogKind>('skill'),
  source = ref(''),
  visibility = ref('team'),
  targets = ref(''),
  description = ref(''),
  summary = ref(''),
  delivery = ref<'request' | 'direct'>('request'),
  confirmed = ref(false)
const crossSkill = computed(() => kind.value === 'skill' && visibility.value !== 'team')
const external = (c: Contribution) => c.kind === 'skill' && c.team !== team.value.id
watch(
  [() => team.value.id, () => state.value.me.id, () => state.value.role],
  () => {
    items.value = []
    ready.value = false
    modal.value = ''
    picked.value = undefined
    initial.value = ''
    if (!tabs.value.includes(tab.value)) tab.value = '已上架'
    void load()
  },
  { immediate: true },
)
watch(
  () => state.value.stamp,
  () => {
    if (modal.value === 'inspect' && !target.value) closeDetail()
    void load()
  },
)
const choices = computed<Candidate[]>(() => {
  switch (kind.value) {
    case 'skill':
      return team.value.skills
        .filter((s) => s.enabled && s.scope === 'team' && !s.distribution)
        .map((s) => ({
          id: s.id,
          name: s.name,
          v: last(s.versions).v,
          desc: last(s.versions).description,
          body: last(s.versions).content,
        }))
    case 'agent':
      return online.value.map((a) => {
        const r = liveOf(a)!
        return { id: a.id, name: r.config.name, v: r.v, desc: r.config.description, body: r.config.prompt }
      })
    case 'prompt':
      return (team.value.prompts || [])
        .filter((p) => p.scope === 'team')
        .map((p) => ({ id: p.id, name: p.name, v: last(p.versions).v, body: last(p.versions).body }))
    case 'mcp':
      return admin.value
        ? team.value.services
            .filter((s) => s.enabled && catalogMcp(s))
            .map((s) => ({
              id: s.id,
              name: s.name,
              v: s.at,
              body: '仅提供接入说明。接收团队需要有独立授权的相同服务才能接入。',
              desc: s.description,
            }))
        : []
    case 'knowledge':
      return []
  }
})
const pickedSource = computed(() => choices.value.find((x) => x.id === source.value))
const needsDesc = computed(() => kind.value === 'prompt')
const busy = computed(() => (ui.pending ? '请等待当前操作完成' : ''))
const submitWhy = computed(
  () =>
    busy.value ||
    (!pickedSource.value
      ? '请选择团队资源'
      : needsDesc.value && !description.value.trim()
        ? '请介绍这份资源的用途'
        : visibility.value === 'selected' && !targets.value.trim()
          ? '请填写接收团队 ID'
          : !confirmed.value
            ? '请先核对共享范围和内容'
            : ''),
)
const approveWhy = computed(
  () =>
    busy.value ||
    (picked.value?.user === state.value.me.id && team.value.requireReview ? '需由另一位发布人审核' : ''),
)
const installWhy = computed(() => {
  if (!picked.value) return ''
  const c = picked.value
  if (busy.value) return busy.value
  if (!edit.value) return '请由团队编辑者添加到本团队'
  if (c.historyOnly || c.kind === 'knowledge') return '旧版共享记录仅供查阅，请在知识库中申请授权'
  if (c.kind === 'mcp' && !admin.value) return '请由管理员接入服务'
  if (c.kind === 'skill' && (!slug.value || team.value.skills.some((s) => s.slug === slug.value)))
    return '请填写未被使用的英文标识'
  if (c.kind !== 'mcp' && !name.value.trim()) return '请填写名称'
  return ''
})
function reset() {
  source.value = choices.value[0]?.id || ''
  description.value = ''
  summary.value = ''
  delivery.value = 'request'
  confirmed.value = false
}
function audienceChanged() {
  confirmed.value = false
  delivery.value = 'request'
}
function submitForm() {
  visibility.value = tab.value === '企业 Skill 中心' ? 'selected' : 'team'
  targets.value = ''
  note.value = ''
  kind.value = 'skill'
  reset()
  modal.value = 'submit'
}
async function submit() {
  const id = await act(
    {
      op: 'catalog.submit',
      kind: kind.value,
      source: source.value,
      version: pickedSource.value?.v,
      description: description.value,
      audience: visibility.value,
      delivery: crossSkill.value && visibility.value === 'selected' ? delivery.value : 'request',
      summary: crossSkill.value ? summary.value : '',
      targets: targets.value.split(/[,，\s]+/).filter(Boolean),
      note: note.value,
    },
    '已提交共享审核',
  )
  if (id) {
    modal.value = ''
    tab.value = '我的贡献'
    category.value = ''
    q.value = ''
    await load()
  }
}
function inspect(c: Contribution) {
  if (external(c) && publish.value) {
    choose('企业 Skill 中心')
    initial.value = c.id
    return
  }
  picked.value = c
  reason.value = ''
  copyScope.value = 'personal'
  slug.value = c.slug || ''
  if (team.value.skills.some((s) => s.slug === slug.value))
    slug.value =
      slug.value.slice(0, 50).replace(/-+$/, '') +
      '-copy-' +
      c.id.slice(0, 4).toLowerCase().replace(/\W|_/g, 'x')
  name.value = c.name
  modal.value = 'inspect'
}
function closeDetail() {
  modal.value = target.value = ''
  picked.value = undefined
  reason.value = ''
}
watch(missing, () => {
  closeDetail()
  items.value = []
})
async function decide(status: string) {
  const c = picked.value
  if (!c || missing.value || busy.value) return
  const share = c.kind === 'skill' && c.audience !== 'team'
  if (
    status === 'approved' &&
    !confirm(
      share
        ? c.delivery === 'direct'
          ? '确认向每个指定团队批准一份独立副本？接收方可保留正文，后续须单独跟进处置。'
          : '确认上架 Skill 摘要并逐团队审核分发？不再属于可见范围的团队将失去旧引用。'
        : '确认将此资源的快照共享给「' + audienceNames[c.audience] + '」？',
    )
  )
    return
  if (
    status === 'removed' &&
    !confirm(
      share
        ? '确认撤回全部团队的引用和未接收批准？独立副本不会被删除，需跟进处置。'
        : '确认下架？其他团队之前已安装的副本不会被删除。',
    )
  )
    return
  if (
    await act({ op: 'catalog.decide', id: picked.value?.id, status, reason: reason.value }, '已更新共享状态')
  ) {
    closeDetail()
    await load()
  } else if (target.value) await load()
}
async function install() {
  const c = picked.value!
  const id = await act(
    {
      op: 'catalog.install',
      id: c.id,
      name: name.value,
      scope: copyScope.value,
      slug: slug.value,
    },
    '已添加到当前团队',
  )
  if (!id) return
  modal.value = ''
  if (c.kind === 'mcp') show('connect', { id })
  else if (c.kind === 'agent') go('edit/' + id)
  else go(c.kind === 'prompt' ? 'prompts' : 'skills')
}
function openLibrary() {
  closeDetail()
  go('knowledge')
}
function choose(value: string) {
  initial.value = ''
  tab.value = value
  category.value = ''
  q.value = ''
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>资源广场</h1>
      <p>复用已审核的 Agent、Skill、角色模板和 MCP 服务。知识文档请在知识库中查看。</p>
    </div>
    <div v-if="!missing && !target" class="row">
      <Btn class="ico" tip="刷新广场" @click="reload"><RefreshCw /></Btn
      ><button class="primary" v-if="edit" @click="submitForm"><Plus />贡献资源</button>
    </div>
  </header>
  <InboxTarget v-if="missing" list="catalog" label="查看资源广场" />
  <p v-else-if="target && !ready" class="hint" role="status">正在核对共享申请…</p>
  <div v-else class="tool-row flexible">
    <div class="tabs slim">
      <button v-for="t of tabs" :class="{ active: tab === t }" @click="choose(t)">{{ t }}</button>
    </div>
    <div v-if="tab !== '企业 Skill 中心'" class="row wrap">
      <select class="auto" aria-label="资源类型" v-model="category">
        <option value="">所有类型</option>
        <option v-for="(label, k) in filterTypes" :value="k">{{ label }}</option>
      </select>
      <label class="search"><Search /><input placeholder="搜索名称或来源团队" v-model="q" /></label>
    </div>
  </div>
  <SkillDistribution
    v-if="!missing && tab === '企业 Skill 中心' && publish"
    :key="team.id + state.me.id"
    :listings="items.filter(external)"
    :initial="initial"
    :refresh-key="refreshKey"
    @consumed="initial = ''"
    @reload="load"
    @submit="submitForm"
  />
  <div class="web-grid" v-else-if="!missing && results.length">
    <div class="web-card stack" v-for="c of results" :key="c.id">
      <div class="row">
        <Avatar v-if="c.kind === 'agent'" :icon="c.icon" :size="43" /><span
          class="icon-sq"
          v-else
          :class="{ teal: c.kind === 'knowledge' || c.kind === 'mcp', blue: c.kind === 'prompt' }"
          ><component :is="icons[c.kind]"
        /></span>
        <div class="grow">
          <h3 class="ellipsis" :title="c.name">{{ c.name }}</h3>
          <small
            >{{ catalogLabels[c.kind] }} · 共享版 {{ c.revision
            }}{{ c.kind === 'skill' ? ' · 源 v' + c.version : '' }}</small
          >
        </div>
        <span v-if="tab !== '已上架'" class="pill" :class="c.status">{{
          c.historyOnly ? '仅留记录' : stat[c.status]
        }}</span>
      </div>
      <p class="clamp-three">{{ c.description }}</p>
      <div class="row bottom">
        <small class="grow ellipsis">{{ c.teamName }}</small><button class="text-btn" @click="inspect(c)">
          {{
            external(c) && publish
              ? '申请与接收'
              : !c.historyOnly && c.status === 'pending' && publish
                ? '查看申请'
                : '查看详情'
          }}<ArrowRight />
        </button>
      </div>
    </div>
  </div>
  <Empty
    v-else-if="!missing && ready"
    :title="tab === '待我审核' ? '暂无待审核的资源' : '还没有符合条件的资源'"
    :detail="
      tab === '已上架'
        ? '团队成员可贡献提示词、Skill、已发布助手的角色模板和资料。审核通过后会在这里展示。'
        : '请检查筛选条件，或稍后刷新。'
    "
  >
    <button class="secondary" v-if="edit && tab === '已上架'" @click="submitForm">贡献第一份资源</button>
  </Empty>
  <Modal v-if="modal === 'submit'" title="贡献资源" :width="570" :exit="() => (modal = '')">
    <div class="stack">
      <div class="form-cols">
        <label class="field"
          ><span>类型</span
          ><select v-model="kind" @change="reset">
            <template v-for="(label, k) in activeTypes"
              ><option v-if="admin || k !== 'mcp'" :value="k">
                {{ label }}
              </option></template
            >
          </select></label
        >
        <label class="field"
          ><span>团队资源</span
          ><select v-model="source" @change="confirmed = false">
            <option v-for="s in choices" :value="s.id">
              {{ s.name }}{{ kind === 'mcp' ? '' : ' · v' + s.v }}
            </option>
          </select></label
        >
      </div>
      <p v-if="!choices.length" class="info">
        暂无可用资源。请先将个人资源共享到团队，或创建并启用对应类型的资源。
      </p>
      <template v-else-if="pickedSource">
        <label class="field" v-if="needsDesc"
          ><span>用途说明</span
          ><input maxlength="180" v-model="description" placeholder="适合谁，在什么情况下使用？"
        /></label>
        <p v-else class="muted">{{ pickedSource.desc }}</p>
        <pre class="preview-text">{{ pickedSource.body }}</pre>
        <p class="hint" v-if="kind === 'agent'">
          会共享在线角色提示词与示例问题。模型、MCP 授权、Skills 和协作关系均由接收方另行配置。
        </p>
        <p class="hint" v-if="kind === 'skill' && !crossSkill">
          团队内共享当前版本的说明和文字附录。其他版本保持原状。
        </p>
        <label class="field"
          ><span>可见范围</span
          ><select v-model="visibility" @change="audienceChanged">
            <option v-for="(n, k) in audienceNames" :value="k">{{ n }}</option>
          </select></label
        >
        <label class="field" v-if="visibility === 'selected'"
          ><span>接收团队 ID</span
          ><textarea
            v-model="targets"
            @input="confirmed = false"
            rows="2"
            placeholder="请对方在企业 Skill 中心复制团队 ID，多个 ID 用逗号分隔"
          />
        </label>
        <template v-if="crossSkill">
          <label v-if="visibility === 'selected'" class="field"
            ><span>分发方式</span>
            <select v-model="delivery" @change="confirmed = false">
              <option value="request">逐团队申请和审批</option>
              <option value="direct">定向批准独立副本，每个团队一份</option>
            </select>
          </label>
          <label class="field"
            ><span>公开摘要（选填）</span>
            <input
              v-model="summary"
              maxlength="180"
              placeholder="仅写通用用途，不含业务数据或人员信息"
              @input="confirmed = false"
            />
          </label>
          <p class="info">
            目录只展示名称、来源、版本与公开摘要。跨团队仅分发说明和正文，全部附件、业务连接及数据权限均不随包分发。
          </p>
        </template>
        <label class="field"
          ><span>给审核人的说明</span
          ><input maxlength="240" v-model="note" placeholder="可说明来源、用途与更新内容"
        /></label>
        <label class="web-check"
          ><input type="checkbox" v-model="confirmed" />{{
            crossSkill
              ? '已检查正文，不含私密规则、凭据或个人信息。已核对接收范围和分发方式，收窄范围会撤回旧引用。'
              : '已核对内容及授权。可见范围内的成员能阅读正文并保留副本。新共享版本通过后会替换旧版。'
          }}</label
        >
      </template>
    </div>
    <template #footer
      ><button class="secondary" @click="modal = ''">取消</button
      ><Btn class="primary" :why="submitWhy" @click="submit">提交审核</Btn></template
    >
  </Modal>
  <Modal
    v-if="!missing && modal === 'inspect' && picked"
    :title="picked.name"
    :width="590"
    :exit="closeDetail"
  >
    <div class="stack">
      <div class="row wrap">
        <span class="pill" :class="picked.status">{{
          picked.historyOnly ? '仅留记录' : stat[picked.status]
        }}</span><small
          >{{ catalogLabels[picked.kind] }} · 第 {{ picked.revision }} 版 ·
          {{ audienceNames[picked.audience] }}</small
        >
      </div>
      <div class="summary-table">
        <div>
          <span>来源</span>{{ picked.teamName }}{{ picked.by ? ' · ' + picked.by : '' }} ·
          {{ dateTime(picked.at) }}
        </div>
        <div v-if="picked.kind === 'skill'"><span>来源版本</span>v{{ picked.version }}</div>
        <div v-if="picked.delivery">
          <span>分发方式</span
          >{{ picked.delivery === 'direct' ? '定向批准每个指定团队一份独立副本' : '逐团队申请和审批' }}
        </div>
        <div v-if="picked.requireLookup">
          <span>查询依据</span>新草稿将保留本轮必须查询的要求。请在本团队另行授权知识库或只读工具。
        </div>
        <div v-if="picked.summary"><span>公开摘要</span>{{ picked.summary }}</div>
        <div v-if="picked.targets.length"><span>接收方</span>{{ picked.targets.join('、') }}</div>
        <div><span>用途</span>{{ picked.description }}</div>
        <div v-if="picked.note"><span>说明</span>{{ picked.note }}</div>
        <div v-if="picked.reviewer">
          <span>处理人</span>{{ picked.reviewer }} · {{ picked.reason || stat[picked.status] }}
        </div>
      </div>
      <p v-if="picked.historyOnly" class="info">
        旧版记录仅供追溯，原有共享范围已停止生效。已交付到其他系统的副本无法自动收回。
      </p>
      <p v-else-if="external(picked)" class="info">请联系本团队发布人或管理员，在企业 Skill 中心申请使用。</p>
      <template v-else>
        <p v-if="picked.kind === 'skill' && picked.audience !== 'team'" class="hint">
          审核说明和正文。跨团队接收时不附带文件、业务连接或数据权限。
        </p>
        <div class="row">
          <strong class="grow">共享内容</strong
          ><button
            v-if="picked.status === 'approved' && picked.kind !== 'mcp'"
            class="text-btn"
            @click="intoClipboard(picked.body)"
          >
            <Copy />复制
          </button>
        </div>
        <pre class="preview-text">{{ picked.body }}</pre>
        <details v-for="f in picked.files">
          <summary>{{ f.name }}</summary>
          <pre class="preview-text">{{ f.text }}</pre>
        </details>
        <template v-if="picked.status === 'approved' && edit">
          <div class="role-note">
            <Eye :size="14" />
            {{
              picked.kind === 'mcp'
                ? '需要管理员为本团队单独登记相同来源，安装后还需逐项授权。'
                : '安装到「' + team.name + '」后为独立副本，不会随来源变动。'
            }}
          </div>
          <label v-if="picked.kind !== 'mcp'" class="field"
            ><span>保存名称</span><input v-model="name" :maxlength="picked.kind === 'agent' ? 36 : 40"
          /></label>
          <label class="field" v-if="picked.kind === 'skill'"
            ><span>英文标识</span><input v-model="slug" maxlength="64"
          /></label>
          <label class="field" v-if="['skill', 'prompt'].includes(picked.kind)"
            ><span>副本范围</span
            ><select v-model="copyScope">
              <option value="personal">仅自己</option>
              <option value="team">团队共享</option>
            </select></label
          >
        </template>
      </template>
      <label v-if="!picked.historyOnly && publish && picked.status === 'pending'" class="field"
        ><span>审核意见</span
        ><textarea
          rows="2"
          maxlength="240"
          v-model="reason"
          placeholder="请核对敏感内容和可见范围，驳回时填写原因"
        />
      </label>
    </div>
    <template #footer>
      <button class="secondary" @click="closeDetail">关闭</button>
      <Btn v-if="picked.historyOnly && picked.kind === 'knowledge'" class="primary" @click="openLibrary"
        >打开知识库</Btn
      >
      <template v-if="!picked.historyOnly && picked.status === 'pending'">
        <Btn v-if="picked.user === state.me.id" class="text-btn" :why="busy" @click="decide('withdrawn')"
          >撤回</Btn
        >
        <template v-if="publish"
          ><Btn
            class="secondary"
            :why="approveWhy || (!reason.trim() ? '请填写驳回原因' : '')"
            @click="decide('rejected')"
            >驳回</Btn
          ><Btn class="primary" :why="approveWhy" @click="decide('approved')">审核通过</Btn></template
        >
      </template>
      <template v-else-if="!picked.historyOnly && picked.status === 'approved'">
        <Btn
          v-if="picked.team === team.id && (picked.user === state.me.id || publish)"
          class="text-btn danger-text"
          :why="busy"
          @click="decide('removed')"
          >下架</Btn
        >
        <Btn v-if="edit && !external(picked)" class="primary" :why="installWhy" @click="install">{{
          picked.kind === 'agent' ? '创建草稿' : '添加到当前团队'
        }}</Btn>
      </template>
    </template>
  </Modal>
</template>
