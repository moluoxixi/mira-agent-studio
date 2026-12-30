<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NInput } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import type { ResourceCommand } from '@mira/contracts/operations'
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import { Earth, Eye, Plus, RefreshCw, Undo2 } from '@lucide/vue'
import type { JobSummary } from '@mira/contracts/platform'
import { can, PlatformError } from '../../../../../utils/request/platform'
import { go } from '../../../../../router/navigation'
import { availableAgentTitles } from '../../../../workbench/agent/public'
import { platformJobs, toolLabel } from '../../../../workbench/tasks/public'
import { environmentBindings, type Binding } from '../../../../settings/environments/public'
import { useResourceAction } from '../../composables/useResourceAction'
import { useExpiration } from '../../composables/useExpiration'
import { usePublishedSite } from '../../composables/usePublishedSite'
import ResourceNotice from '../../components/ResourceNotice/index.vue'
import { frameBody, inventorySku, siteStates, type Edit, type Site } from '../../manifest'
import {
  listSites,
  previewSite,
  readLiveSite,
  saveSite,
  publishSite,
  reviewSite,
  withdrawSite,
  editModels,
  editSite,
  commitEdit,
  restoreDraft,
  lookupStock,
  type EditorModel,
  type InputPage,
} from '../../client'

const props = defineProps<{ siteId?: string; version: number }>()
const rows = ref<Site[]>([])
const jobs = ref<JobSummary[]>([])
const titles = ref(new Map<string, string>())
const selected = ref<Site>()
let visibility = 0
const form = ref<InputPage>()
const selectedJob = computed(() => jobs.value.find((job) => job.jobId === form.value?.jobId))
const original = ref('')
const models = ref<EditorModel[]>([])
const environments = ref<Binding[]>([])
const env = ref('')
const model = ref(0)
const instruction = ref('')
const candidate = ref<Edit>()
const expired = useExpiration(() => [candidate.value?.expiresAt])
const prior = ref(1)
const edited = computed(() => !!form.value && JSON.stringify(form.value) !== original.value)
const op = useResourceAction(() => edited.value || !!instruction.value.trim() || !!candidate.value)
const { frame, stock, published, clearFrame, recheck } = usePublishedSite(readLiveSite, (page) => {
  rows.value = rows.value.filter((s) => s.siteId !== page.siteId)
  selected.value = undefined
  op.success = ''
  op.error = '当前版本已不可用或无法确认访问权限。网页和库存已关闭，请刷新清单。'
})
watch(
  () => candidate.value && expired(candidate.value.expiresAt),
  (elapsed) => {
    if (!elapsed) return
    candidate.value = undefined
    op.success = ''
    op.error = '候选已过期，预览已关闭。请核对修改说明后重新生成。'
  },
)
const dirty = computed(() => op.reason || (op.unsaved && '请先保存或放弃未提交的内容'))
const reviewed = computed(
  () =>
    !published.value &&
    frame.value?.siteId === selected.value?.siteId &&
    frame.value?.version === selected.value?.version,
)
const ready = computed(() => dirty.value || (!reviewed.value && '请先打开当前版本的私有预览，核对页面内容'))
const skuReason = computed(
  () =>
    selected.value &&
    !inventorySku(selected.value.sku) &&
    '商品编码不符合库存查询要求，请由作者编辑后另存新稿',
)
const draftReason = computed(() => {
  const draft = form.value
  if (!draft?.jobId) return '请先选择已完成的来源任务'
  return (
    op.reason ||
    (!draft.title.trim() && '请为网页填写标题') ||
    (!inventorySku(draft.sku) && '商品编码限 2 至 32 位大写字母、数字、短横线或下划线，首位为字母或数字') ||
    (!draft.html.trim() && '请先填写页面内容') ||
    (!edited.value && '修改网页内容后可另存草稿')
  )
})
const editReason = computed(
  () =>
    op.reason ||
    (!environments.value.length && '请先为当前空间绑定可用的编辑环境') ||
    (!models.value[model.value] && '请先启用并授权可用于编辑的模型') ||
    (!instruction.value.trim() && '请描述想要修改的地方'),
)
function clear() {
  editOpen.value = false
  form.value = undefined
  clearFrame()
  candidate.value = undefined
  instruction.value = ''
  environments.value = []
  models.value = []
  prior.value = 1
}
function choose(site: Site) {
  if (!op.discard()) return
  clear()
  selected.value = site
  op.error = op.success = ''
}
function refresh() {
  if (!op.discard()) return
  clear()
  selected.value = undefined
  rows.value = []
  const epoch = visibility
  return op.run(async () => {
    rows.value = await listSites()
    if (props.siteId) {
      if (!Number.isSafeInteger(props.version) || props.version <= 0)
        throw Error('网页链接缺少有效的版本，请从清单重新打开')
      const page = await readLiveSite(props.siteId, props.version)
      if (document.hidden || epoch !== visibility) return
      selected.value = rows.value.find((s) => s.siteId === page.siteId) ?? {
        siteId: page.siteId,
        title: page.title,
        version: page.version,
        sku: page.sku,
        liveVersion: page.liveVersion,
        state: page.state,
      }
      frame.value = page
      published.value = true
    } else selected.value = rows.value[0]
  })
}
function change(
  site: Site,
  work: (command: ResourceCommand, s: Site) => Promise<Pick<Site, 'siteId'>>,
  message: string,
) {
  return op.submit(async (command) => {
    const result = await work(command, site)
    clear()
    selected.value = undefined
    rows.value = await listSites()
    selected.value = rows.value.find((r) => r.siteId === result.siteId)
  }, message)
}
function preview(site: Site) {
  if (!op.discard()) return
  clear()
  return op.submit(async (command) => {
    const epoch = visibility
    const page = await previewSite(command, site)
    if (!document.hidden && epoch === visibility) frame.value = page
  }, '仅供本人和获准审核人预览，页面不会收到真实库存。')
}
function live(site: Site) {
  if (!op.discard() || !site.liveVersion) return
  clear()
  const version = site.liveVersion
  const epoch = visibility
  return op.run(async () => {
    const page = await readLiveSite(site.siteId, version)
    if (document.hidden || epoch !== visibility) return
    frame.value = page
    published.value = true
  })
}
function query() {
  const current = frame.value
  if (!current || !published.value) return
  stock.value = undefined
  return op.submit(async (command) => {
    try {
      const result = await lookupStock(command, current)
      if (frame.value === current && !document.hidden) stock.value = result
    } catch (error) {
      stock.value = undefined
      if (error instanceof PlatformError && [401, 403, 404].includes(error.status)) clearFrame()
      throw error
    }
  })
}
function compose(site?: Site) {
  if (!op.discard()) return
  const source = site && reviewed.value ? frame.value : undefined
  if (site && !source) return
  clear()
  selected.value = site
  return op.run(async () => {
    const tasks = (await platformJobs()).filter((j) => j.state === 'succeeded')
    op.guard()
    const names = await availableAgentTitles(tasks)
    op.guard()
    jobs.value = tasks
    titles.value = names
    const initial = {
      jobId: site?.jobId ?? jobs.value[0]?.jobId ?? '',
      title: site?.title ?? '',
      sku: site?.sku ?? '',
      html: source ? frameBody(source.html) : '',
    }
    form.value = initial
    original.value = JSON.stringify(initial)
  })
}
function cancelEdit() {
  if (op.discard()) clear()
}
function save() {
  if (!form.value || draftReason.value) return
  const input = { ...form.value },
    site = selected.value
  return op.submit(async (command) => {
    const stored = await saveSite(command, input, site)
    clear()
    rows.value = [stored, ...rows.value.filter((s) => s.siteId !== stored.siteId)]
    selected.value = stored
  }, '已保存为私有草稿。预览并提交审核后才会发布。')
}
function withdraw(site: Site) {
  if (!window.confirm('撤回后，已发布的链接和库存查询将立即失效。确认撤回吗？')) return
  return change(site, withdrawSite, '已撤回当前线上版本')
}
function edit() {
  if (!op.discard()) return
  clear()
  return op.run(async () => {
    models.value = await editModels()
    environments.value = await environmentBindings()
    env.value = environments.value[0]?.environmentId ?? ''
    model.value = 0
    editOpen.value = true
  })
}
const editOpen = ref(false)
function generate(site: Site) {
  if (editReason.value) return
  const goal = instruction.value.trim(),
    target = env.value,
    choice = models.value[model.value]
  return op.submit(async (command) => {
    candidate.value = await editSite(command, site, goal, target, choice)
  }, '已生成候选网页。请核对内容后另存草稿。')
}
function commit(site: Site) {
  if (!candidate.value?.editId || expired(candidate.value.expiresAt)) return
  const id = candidate.value.editId
  return change(site, (request, s) => commitEdit(request, s, id), '已另存草稿，已发布版本保持不变')
}
function restore(site: Site) {
  const version = prior.value
  if (!Number.isInteger(version) || version < 1 || version >= site.version) return
  return change(
    site,
    (request, s) => restoreDraft(request, s, version),
    '已从旧版本生成草稿。发布前请重新预览、送审。',
  )
}
function publication(site: Site, approve?: boolean) {
  const message =
    approve === undefined
      ? '送审后将暂时锁定此草稿，确认送审吗？'
      : approve
        ? '发布后，当前空间获准的用户即可访问此版本。确认批准吗？'
        : '退回后，作者可修改并重新送审。确认退回吗？'
  if (!window.confirm(message)) return
  if (approve === undefined) return change(site, publishSite, '已提交独立审核')
  return change(site, (request, s) => reviewSite(request, s, approve), approve ? '已批准发布' : '已退回作者')
}
function jobLabel(job: JobSummary) {
  return [
    titles.value.get(job.basisId) ?? job.agentId,
    job.tool ? toolLabel(job.tool) : '对话',
    new Date(job.updatedMs).toLocaleString('zh-CN'),
    '版本 ' + job.version,
    '第 ' + job.round + ' 轮',
    job.jobId,
  ].join(' · ')
}
const link = computed(() =>
  frame.value && published.value
    ? location.origin + location.pathname + '#authoring/' + frame.value.siteId + '/' + frame.value.version
    : '',
)
const previewWindow = ref<HTMLIFrameElement>()
const previewDocument = computed(() => {
  const source = candidate.value ?? frame.value
  return source && { nonce: crypto.randomUUID(), html: source.html }
})
// The sandbox receives only the verified document. Inventory stays in the authenticated parent.
function deliverPage(event: MessageEvent) {
  const view = previewDocument.value
  if (
    !view ||
    !previewWindow.value?.contentWindow ||
    event.source !== previewWindow.value.contentWindow ||
    event.origin !== 'null' ||
    event.data !== view.nonce ||
    event.ports.length !== 1
  )
    return
  const port = event.ports[0]!
  port.postMessage(view.html)
  port.close()
}
function protectPage() {
  if (document.hidden) {
    visibility++
    clearFrame()
  }
}
document.addEventListener('visibilitychange', protectPage)
window.addEventListener('focus', recheck)
window.addEventListener('message', deliverPage)
onScopeDispose(() => {
  document.removeEventListener('visibilitychange', protectPage)
  window.removeEventListener('focus', recheck)
  window.removeEventListener('message', deliverPage)
})
onMounted(refresh)
</script>

<template>
  <ResourceNotice :op="op" />
  <section class="p-panel p-stack">
    <div class="p-row p-between">
      <h2>网页清单</h2>
      <div class="p-row">
        <Btn :why="op.reason" @click="refresh"><RefreshCw :size="16" aria-hidden="true" />刷新</Btn>
        <Btn
          v-if="can('sites.saveDraft') && can('jobs.list')"
          type="primary"
          :why="op.reason"
          @click="compose()"
          ><Plus :size="16" aria-hidden="true" />新建网页</Btn
        >
      </div>
    </div>
    <p v-if="!rows.length && !op.busy" class="p-muted">
      尚无可查看的页面。完成一次任务后，可从任务记录建立私有草稿。
    </p>
    <div class="p-row">
      <Btn
        v-for="s in rows"
        :key="s.siteId"
        class="choice"
        :aria-pressed="selected?.siteId === s.siteId"
        :why="op.reason"
        @click="choose(s)"
        >{{ s.title }} · 版本 {{ s.version }} · {{ siteStates[s.state] }}</Btn
      >
    </div>
  </section>
  <form v-if="form" class="p-panel p-stack" @submit.prevent="save">
    <h2>{{ selected ? '另存新草稿' : '新建私有草稿' }}</h2>
    <label class="p-field"
      >来源任务
      <output v-if="op.reason"
        >{{ selectedJob ? jobLabel(selectedJob) : form.jobId }} · {{ op.reason }}</output
      >
      <BaseSelect
        v-else
        v-model:value="form.jobId"
        required
        :options="[
          { value: '', label: '选择已完成的任务' },
          ...jobs.map((job) => ({ value: job.jobId, label: jobLabel(job) })),
        ]"
    /></label>
    <p v-if="!jobs.length" class="p-muted">当前没有已完成的任务。请先在任务中心确认任务已成功结束。</p>
    <div class="p-form">
      <label class="p-field"
        >网页标题<NInput
          v-model:value="form.title"
          :readonly="!!op.reason"
          maxlength="128"
          placeholder="如 门店盘点"
          :input-props="{ required: true }"
      /></label>
      <label class="p-field"
        >查询商品编码<TrimInput
          v-model="form.sku"
          :readonly="!!op.reason"
          minlength="2"
          maxlength="32"
          placeholder="如 MILK-01"
          :input-props="{ required: true }"
      /></label>
    </div>
    <label class="p-field"
      >页面内容（HTML）<NInput
        type="textarea"
        v-model:value="form.html"
        :rows="9"
        :readonly="!!op.reason"
        maxlength="131072"
        placeholder="使用示例内容编排网页。不要填写真实业务数据或访问凭据。"
        :input-props="{ required: true, spellcheck: 'false' }"
      />
    </label>
    <div class="p-actions">
      <Btn :why="op.reason" @click="cancelEdit">取消</Btn
      ><Btn attr-type="submit" type="primary" :why="draftReason">保存草稿</Btn>
    </div>
  </form>
  <template v-else-if="selected">
    <section class="p-panel p-stack">
      <div class="p-row p-between">
        <h2>{{ selected.title }}</h2>
        <span class="p-badge">{{ siteStates[selected.state] }} · 版本 {{ selected.version }}</span>
      </div>
      <div class="p-row">
        <Btn v-if="selected.jobId && can('jobs.read')" @click="go('tasks/' + selected.jobId)"
          >查看来源任务</Btn
        >
        <Btn
          v-if="
            can('sites.preview') && (selected.jobId || (selected.state === 'pending' && can('sites.review')))
          "
          :why="op.reason"
          @click="preview(selected)"
          ><Eye :size="16" aria-hidden="true" />私有预览</Btn
        >
        <Btn v-if="selected.liveVersion && can('sites.read')" :why="op.reason" @click="live(selected)"
          ><Earth :size="16" aria-hidden="true" />查看线上版本 {{ selected.liveVersion }}</Btn
        >
        <Btn
          v-if="selected.jobId && selected.liveVersion && can('sites.withdraw')"
          type="error"
          ghost
          :why="dirty"
          @click="withdraw(selected)"
          >撤回发布</Btn
        >
      </div>
      <div v-if="selected.jobId && selected.state !== 'pending'" class="p-row">
        <Btn
          v-if="selected.state === 'draft' && can('sites.publish')"
          type="primary"
          :why="ready || skuReason"
          @click="publication(selected)"
          >提交发布审核</Btn
        >
        <Btn
          v-if="can('sites.saveDraft') && can('jobs.list') && can('siteedit.saveDraft')"
          :why="ready"
          @click="compose(selected)"
          >编辑内容</Btn
        >
        <Btn
          v-if="can('siteedit.aiEdit') && can('models.use')"
          :why="
            dirty ||
            skuReason ||
            (!can('runtime.catalog') && '请先开通编辑环境查看权限') ||
            (!can('models.list') && '请先开通模型列表查看权限')
          "
          @click="edit"
          >使用 AI 编辑</Btn
        >
      </div>
      <details
        v-if="
          selected.jobId &&
          selected.version > 1 &&
          selected.state !== 'pending' &&
          can('siteedit.restoreAsDraft')
        "
      >
        <summary>将旧版本另存为草稿</summary>
        <div class="p-row restore">
          <label class="p-field"
            >旧版本号<BaseNumber v-model="prior" :readonly="!!op.reason" :min="1" :max="selected.version - 1"
          /></label>
          <Btn
            :why="
              dirty ||
              ((!Number.isInteger(prior) || prior < 1 || prior >= selected.version) &&
                '请填写早于当前版本的正整数')
            "
            @click="restore(selected)"
            ><Undo2 :size="16" aria-hidden="true" />另存新稿</Btn
          >
        </div>
      </details>
      <div v-if="!selected.jobId && selected.state === 'pending' && can('sites.review')" class="p-row">
        <Btn :why="ready" @click="publication(selected, false)">退回修改</Btn>
        <Btn type="primary" :why="ready || skuReason" @click="publication(selected, true)">批准发布</Btn>
      </div>
    </section>
    <section v-if="editOpen" class="p-panel p-stack">
      <h2>隔离编辑</h2>
      <p class="p-muted">仅使用当前草稿和示例内容。生成候选会占用算力并调用模型，保存前不影响线上版本。</p>
      <form v-if="!candidate" class="p-stack" @submit.prevent="generate(selected)">
        <div class="p-form">
          <label class="p-field"
            >运行环境
            <output v-if="op.reason">{{ env }} · {{ op.reason }}</output>
            <BaseSelect
              v-else
              v-model:value="env"
              :options="[
                { value: '', label: '选择环境' },
                ...environments.map((e) => ({
                  value: e.environmentId,
                  label: e.environmentId + ' · ' + e.suiteId + ' 修订 ' + e.revision,
                })),
              ]"
          /></label>
          <label class="p-field"
            >模型
            <output v-if="op.reason"
              >{{ models[model]?.model }} · 版本 {{ models[model]?.version }} · {{ op.reason }}</output
            >
            <BaseSelect
              v-else
              v-model:value="model"
              :options="models.map((m, i) => ({ value: i, label: m.model + ' · 版本 ' + m.version }))"
          /></label>
        </div>
        <label class="p-field"
          >修改说明<NInput
            type="textarea"
            v-model:value="instruction"
            :readonly="!!op.reason"
            maxlength="4096"
            :rows="4"
            placeholder="描述需要保留和调整的元素"
            :input-props="{ required: true }"
          />
        </label>
        <div class="p-actions">
          <Btn :why="op.reason" @click="cancelEdit">取消</Btn
          ><Btn attr-type="submit" type="primary" :why="editReason">生成候选</Btn>
        </div>
      </form>
      <div v-else class="p-row p-between">
        <span>仅含示例内容，候选有效至 {{ new Date(candidate.expiresAt).toLocaleString('zh-CN') }}</span>
        <div class="p-row">
          <Btn :why="op.reason" @click="cancelEdit">放弃候选</Btn>
          <Btn
            v-if="can('siteedit.saveDraft')"
            type="primary"
            :why="op.reason || (expired(candidate.expiresAt) && '候选已过期，请放弃候选后重新生成')"
            @click="commit(selected)"
            >另存为新草稿</Btn
          >
        </div>
      </div>
    </section>
    <section v-if="frame || candidate" class="p-panel p-stack">
      <div class="p-row p-between">
        <h2>
          {{ candidate ? '候选预览' : published ? '已发布页面' : '私有预览' }} ·
          {{ candidate?.title ?? frame?.title }}
        </h2>
        <a v-if="link" :href="link">当前版本链接</a>
      </div>
      <iframe
        v-if="previewDocument"
        :key="previewDocument.nonce"
        ref="previewWindow"
        :title="candidate?.title ?? frame?.title"
        sandbox="allow-scripts"
        credentialless
        referrerpolicy="no-referrer"
        :src="'/site-frame.html#' + previewDocument.nonce"
      />
      <div v-if="published && frame && can('sites.query')" class="projection p-row p-between">
        <span>使用当前访问者权限查询 {{ frame.sku }}，网页脚本无法读取结果。</span>
        <strong v-if="stock" role="status">{{ stock.sku }} 可用库存 {{ stock.quantity }}</strong>
        <Btn
          :why="
            op.reason ||
            (!inventorySku(frame.sku) && '商品编码不符合库存查询要求，请联系作者修正并重新发布') ||
            (!can('enterprise.read') && '请联系管理员开通当前门店的库存查询权限')
          "
          @click="query"
          >查询库存</Btn
        >
      </div>
    </section>
  </template>
</template>
<style scoped>
iframe {
  width: 100%;
  height: clamp(320px, 56vh, 680px);
  background: white;
  border: 1px solid var(--line);
  border-radius: 10px;
}
:deep(.choice[aria-pressed='true']) {
  color: var(--dark);
  background: var(--lav);
  border-color: var(--purple);
}
.projection {
  background: var(--muted);
  padding: 14px;
  border-radius: 10px;
}
summary {
  cursor: pointer;
  color: var(--text);
}
.restore {
  padding-top: 12px;
  align-items: end;
}
:deep(textarea[spellcheck='false']) {
  font-family: ui-monospace, Menlo, monospace;
}
</style>
