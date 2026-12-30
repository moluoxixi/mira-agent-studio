<script setup lang="ts">
import { NCheckbox, NCheckboxGroup, NInput, NRadio, NRadioGroup } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ArrowRight, RefreshCw, Send } from '@lucide/vue'
import { can, principal } from '../../../../../utils/request/platform'
import { current, go } from '../../../../../router/navigation'
import { useLatest } from '../../../../../composables/useLatest'
import { useExpiration, useResourceAction } from '../../../authoring/public'
import CatalogMaintenance from '../../components/CatalogMaintenance/index.vue'
import CapabilitySearch from '../../components/CapabilitySearch/index.vue'
import ReviewLookup from '../../components/ReviewLookup/index.vue'
import CapabilityPreview from '../../components/CapabilityPreview/index.vue'
import { ResourceNotice } from '../../../authoring/ui'
import {
  copyScope,
  receiptVersion,
  decisions,
  modes,
  modeDetails,
  transferable,
  type Asset,
  type Kind,
  type Offer,
} from '../../assets'
import {
  acceptOffer,
  copyableFiles,
  decideOffer,
  listAssets,
  listDestinations,
  listOffers,
  offerAsset,
  readDistribution,
  resolveOffer,
  type Destination,
  type OfferTotals,
} from '../../client'

const offers = ref<Offer[]>([])
const totals = ref<OfferTotals>()
const cursor = ref<string>()
const rows = ref<Record<Kind, Asset[]>>({ skill: [], soul: [] })
const spaces = ref<Destination[]>([])
const route = current.value.split('/')
const pinned = ref(route[1] === 'in' ? route[2] : undefined)
const tab = ref<'out' | 'in' | 'review' | 'send'>(route[1] === 'skill' || route[1] === 'soul' ? 'send' : 'in')
const kind = ref<Kind>(route[1] === 'soul' ? 'soul' : 'skill')
const mode = ref<Offer['mode']>('reference')
const target = ref('')
const expires = ref('')
const expired = useExpiration(() => [
  Date.parse(expires.value),
  ...offers.value.map((offer) => offer.expiresMs),
])
// 仅普通入口尚未选过版本时允许默认选中首项，失效或主动清空后保留空选择。
const selected = ref(tab.value === 'send' ? route.slice(2).join('/') : undefined)
const unavailable = ref('')
const files = ref<string[]>([])
const loaded = ref(false)
const portable = ref<string[]>([])
const op = useResourceAction(
  () => !!target.value || !!expires.value || mode.value !== 'reference' || !!portable.value.length,
)
const actor = principal.value!.actor
const space = principal.value!.space!
const owner = (type: Kind) => can(type + 's.grant') && can(type + 's.list')
const choices = computed(() =>
  owner(kind.value) ? transferable(rows.value[kind.value], offers.value, actor, kind.value) : [],
)
const active = computed(() => choices.value.find((row) => row.id + '/' + row.revision === selected.value))
const sent = computed(() => offers.value.filter((o) => o.source === space))
const queue = computed(() => sent.value.filter((o) => o.state === 'pending'))
const inbound = computed(() => offers.value.filter((o) => o.target === space))
const items = computed(() =>
  tab.value === 'review' ? queue.value : tab.value === 'out' ? sent.value : inbound.value,
)
const author = computed(() => can('catalog.submit') && (owner('skill') || owner('soul')))
const issue = computed(
  () =>
    op.reason ||
    (!active.value && (unavailable.value || '请选择本人已发布的版本')) ||
    (!spaces.value.some((s) => s.spaceId === target.value) && '请选择目标空间') ||
    (!Number.isFinite(Date.parse(expires.value)) && '请填写授权截止时间') ||
    (expired(Date.parse(expires.value)) && '截止时间需要晚于当前时间') ||
    (mode.value === 'copy' && kind.value === 'skill' && !loaded.value && '请先核对允许复制的文件'),
)
const latest = useLatest(() => kind.value + '|' + mode.value + '|' + selected.value)
function clearFiles() {
  portable.value = []
  files.value = []
  loaded.value = false
}
function resetDelivery() {
  target.value = ''
  expires.value = ''
  mode.value = 'reference'
  clearFiles()
}
watch(mode, clearFiles, { flush: 'sync' })
watch(
  [kind, selected],
  ([type], [previous]) => {
    if (type !== previous) selected.value = ''
    if (selected.value) unavailable.value = ''
    resetDelivery()
  },
  { flush: 'sync' },
)
function choose(field: 'kind' | 'version', value: string) {
  if (value === (field === 'kind' ? kind.value : (selected.value ?? '')) || !op.discard()) return
  if (field === 'version') selected.value = value
  else if ((value === 'skill' || value === 'soul') && owner(value)) kind.value = value
}
function reset() {
  rows.value = { skill: [], soul: [] }
  resetDelivery()
}
async function loadOffers(after?: string) {
  if (!after) {
    offers.value = []
    totals.value = undefined
    cursor.value = undefined
  }
  if (pinned.value) {
    const match = await readDistribution(pinned.value)
    if (match.target !== space || match.version !== Number(route[3]))
      throw Error('当前无法核对该接收记录，请重新搜索后再试。')
    offers.value = [match]
    return
  }
  const page = await listOffers(tab.value === 'send' ? 'in' : tab.value, after)
  const existing = new Set(offers.value.map((item) => item.itemId))
  if (page.items.some((item) => existing.has(item.itemId))) throw Error('分发记录已变化，请刷新后重新查看')
  offers.value.push(...page.items)
  totals.value = page.totals
  cursor.value = page.next
}
function more() {
  if (!cursor.value || op.reason) return
  return op.run(() => loadOffers(cursor.value))
}
function open(next: typeof tab.value) {
  if ((next === tab.value && !pinned.value) || !op.discard()) return
  reset()
  pinned.value = undefined
  tab.value = next
  op.error = op.success = ''
  return op.run(next === 'send' ? form : () => loadOffers())
}
async function form() {
  spaces.value = []
  for (const type of ['skill', 'soul'] as const) if (owner(type)) rows.value[type] = await listAssets(type)
  if (selected.value === undefined) {
    if (!owner(kind.value)) kind.value = owner('skill') ? 'skill' : 'soul'
    const first = choices.value[0]
    if (first) selected.value = first.id + '/' + first.revision
  } else if (selected.value && !active.value) {
    selected.value = ''
    unavailable.value = '所选版本已失效或不可分发，请重新选择资源类型和已发布版本。'
  }
  if (can('spaces.list')) spaces.value = (await listDestinations()).filter((s) => s.spaceId !== space)
}
function refresh() {
  if (!can('catalog.list') || !op.discard()) return
  reset()
  return op.run(async () => {
    await loadOffers()
    if (tab.value === 'send' && author.value) await form()
    else if (tab.value === 'send') tab.value = 'in'
  })
}
function inspect() {
  const item = active.value
  if (!item || op.reason) return
  return op.run(async () => {
    const keep = latest.begin()
    const next = await copyableFiles(item)
    if (!keep()) return
    files.value = next
    loaded.value = true
  })
}
function inspectScope(item: Offer) {
  if (op.reason || !scopeIssue(item)) return
  return op.run(async () => {
    const current = await readDistribution(item.itemId)
    if (
      !copyScope(current) ||
      current.source !== item.source ||
      current.target !== item.target ||
      current.author !== item.author ||
      current.title !== item.title ||
      current.kind !== item.kind ||
      current.mode !== item.mode ||
      current.version !== item.version ||
      current.revision !== item.revision ||
      current.digest !== item.digest ||
      current.state !== item.state ||
      current.received !== item.received ||
      current.localId !== item.localId ||
      current.expiresMs !== item.expiresMs
    )
      throw Error('分发版本或许可已变化，请刷新后重新核对')
    item.portable = current.portable
  })
}
function submit() {
  if (issue.value || !active.value || !author.value) return
  const details = {
    id: active.value.id,
    kind: kind.value,
    version: active.value.revision,
    mode: mode.value,
    target: target.value,
    expiresMs: Date.parse(expires.value),
    portable: [...portable.value],
  }
  return op.submit(async (command) => {
    await offerAsset(command, details)
    reset()
    tab.value = 'out'
    await loadOffers()
  }, '已送交独立审核。批准后接收方才可使用。')
}
function decide(item: Offer, result: 'approved' | 'rejected' | 'withdrawn') {
  if (result === 'approved' && scopeIssue(item)) return
  const hint =
    result === 'withdrawn'
      ? '撤回后，引用和共享会失效，已生成的独立副本继续保留。'
      : result === 'approved'
        ? '批准后，目标空间可以接收该版本。'
        : '退回后，提交人需要重新申请。'
  if (!window.confirm(hint + '确认处理「' + item.title + '」吗？')) return
  return op.submit(async (command) => {
    await decideOffer(command, item, result)
    await loadOffers()
  }, decisions[result])
}
function accept(item: Offer) {
  if (disabled(item) || scopeIssue(item)) return
  if (
    item.mode === 'copy' &&
    !window.confirm(
      '将接收「' +
        item.title +
        '」版本 ' +
        item.version +
        ' 的 ' +
        copyScope(item)?.length +
        ' 份文件。独立副本在撤回后仍保留，由本空间负责维护，不能再次分发。确认接收吗？',
    )
  )
    return
  return op.submit(async (command) => {
    await acceptOffer(command, item)
    await loadOffers()
  }, '已核对接收回执，使用前请核验当前权限和版本。')
}
function validate(item: Offer) {
  return op.run(() => resolveOffer(item), '已按当前权限核对该版本，可以使用。')
}
const destination = (id: string) => spaces.value.find((s) => s.spaceId === id)?.name ?? id
const disabled = (item: Offer) => op.reason || (expired(item.expiresMs) && '授权已到期，请来源空间重新分发')
const scopeIssue = (item: Offer) => !copyScope(item) && '请先点击「核对复制文件」查看获准范围'
onMounted(async () => {
  await refresh()
  if (!pinned.value || !offers.value.length || op.error) return
  await nextTick()
  document.getElementById?.('offer-' + pinned.value)?.focus()
})
</script>

<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>资源广场</h1>
        <p v-if="can('catalog.list')">接收其他空间的技能与角色，核对版本、使用期限和复制范围。</p>
        <p v-else>按当前空间的授权核对资源和版本。</p>
      </div>
      <div v-if="can('catalog.list')" class="p-row">
        <Btn :why="op.reason" @click="refresh"><RefreshCw :size="15" aria-hidden="true" />刷新</Btn>
        <Btn v-if="author" type="primary" :why="op.reason" @click="open('send')"
          ><Send :size="15" aria-hidden="true" />分发资源</Btn
        >
      </div>
    </header>
    <CapabilitySearch purpose="browse" />
    <ReviewLookup v-if="can('capabilities.reviewDescription') && !can('capabilities.search')" />
    <CatalogMaintenance :show-health="route[1] === 'health'" />
    <section v-if="can('catalog.list')" class="p-stack">
      <nav class="p-tabs" aria-label="资源分发">
        <Btn text :aria-pressed="tab === 'in'" :why="op.reason" @click="open('in')"
          >收到的资源<template v-if="totals"> · {{ totals.inbound }}</template></Btn
        >
        <Btn text :aria-pressed="tab === 'out'" :why="op.reason" @click="open('out')"
          >本空间分发<template v-if="totals"> · {{ totals.sent }}</template></Btn
        >
        <Btn
          text
          v-if="can('catalog.review')"
          :aria-pressed="tab === 'review'"
          :why="op.reason"
          @click="open('review')"
          >待审核<template v-if="totals"> · {{ totals.pending }}</template></Btn
        >
        <Btn text v-if="tab === 'send' && author" aria-pressed="true">新申请</Btn>
      </nav>
      <ResourceNotice :op="op" />
      <form v-if="tab === 'send' && author" class="p-stack p-panel" @submit.prevent="submit">
        <h2>分发已发布版本</h2>
        <p v-if="op.reason" role="status">
          {{ op.reason }}。<template v-if="active">
            {{ kind === 'skill' ? '技能' : 'Soul 角色' }}「{{ active.title }}」· 版本 {{ active.revision }} ·
            {{ modes[mode] }}
            <template v-if="target"> · 目标空间 {{ destination(target) }}</template>
            <template v-if="expires"> · 截止 {{ expires.replace('T', ' ') }}</template>
            <template v-if="mode === 'copy' && kind === 'skill'">
              · 复制文件 {{ ['SKILL.md', ...portable].join('、') }}
            </template>
          </template>
        </p>
        <div v-else class="p-form">
          <label class="p-field"
            >类型<BaseSelect
              :value="kind"
              @update:value="choose('kind', $event)"
              :options="[
                ...(!owner(kind) ? [{ value: kind, label: '请选择可分发的类型' }] : []),
                ...(owner('skill') ? [{ value: 'skill', label: '技能' }] : []),
                ...(owner('soul') ? [{ value: 'soul', label: 'Soul 角色' }] : []),
              ]"
          /></label>
          <label class="p-field"
            >已发布版本<BaseSelect
              :value="selected ?? ''"
              required
              @update:value="choose('version', $event)"
              :options="[
                { value: '', label: '选择本人发布的版本' },
                ...choices.map((v) => ({
                  value: v.id + '/' + v.revision,
                  label: v.title + ' · 版本 ' + v.revision,
                })),
              ]"
          /></label>
        </div>
        <p v-if="unavailable" class="p-error" role="alert">{{ unavailable }}</p>
        <CapabilityPreview v-if="active" :target="{ kind, id: active.id, version: active.revision }" />
        <p v-if="!unavailable && !choices.length && !op.busy" class="p-muted">
          请先在当前空间发布本人的资产。接收的引用和副本不能再次分发。
        </p>
        <div v-if="!op.reason" class="p-form">
          <label class="p-field"
            >目标空间<BaseSelect
              v-model:value="target"
              required
              :options="[
                { value: '', label: '选择目标空间' },
                ...spaces.map((s) => ({ value: s.spaceId, label: s.name })),
              ]"
          /></label>
          <label class="p-field"
            >授权截止时间<NInput
              placeholder=""
              v-model:value="expires"
              :input-props="{ type: 'datetime-local', required: true }"
          /></label>
        </div>
        <p v-if="!spaces.length && !op.busy" class="p-muted">
          未找到可授权的其他空间，请先核对空间列表权限和成员范围。
        </p>
        <fieldset v-if="!op.reason" class="choices">
          <legend>交付方式</legend>
          <NRadioGroup v-model:value="mode" name="delivery" class="delivery">
            <template v-for="(label, value) in modes" :key="value">
              <NRadio
                :value="value"
                v-if="value !== 'copy' || (can(kind + 's.copy') && can(kind + 's.read'))"
                :class="{ picked: mode === value }"
              >
                <strong>{{ label }}</strong>
                <span>{{ modeDetails[value] }}</span>
              </NRadio>
            </template>
          </NRadioGroup>
        </fieldset>
        <div v-if="!op.reason && kind === 'skill' && mode === 'copy'" class="p-stack">
          <div class="p-row">
            <strong>允许随副本带出的文件</strong>
            <Btn :why="op.reason || (!active && '请选择技能版本')" @click="inspect">核对配套文件</Btn>
          </div>
          <p class="p-muted">SKILL.md 将随包复制。额外文件默认不包含，请逐项选择。</p>
          <NCheckboxGroup v-model:value="portable" class="p-row"
            ><NCheckbox v-for="file of files" :key="file" :value="file">{{ file }}</NCheckbox></NCheckboxGroup
          >
        </div>
        <div class="p-actions">
          <Btn :why="op.reason" @click="open('out')">取消</Btn
          ><Btn type="primary" attr-type="submit" :why="issue">提交审核</Btn>
        </div>
      </form>
      <template v-else>
        <p v-if="!items.length && !op.busy && !op.error" class="p-muted p-panel">
          {{
            tab === 'in'
              ? '暂无可接收的资源。其他空间批准分发后，可在此查看。'
              : tab === 'out'
                ? '当前空间还没有分发记录。'
                : '当前没有待审核的申请。'
          }}
        </p>
        <article
          v-for="item in items"
          :id="'offer-' + item.itemId"
          :key="item.itemId"
          tabindex="-1"
          class="p-panel p-stack"
        >
          <div class="p-row p-between">
            <h2>{{ item.title }} · 版本 {{ item.version }}</h2>
            <span class="p-badge"
              >{{ item.kind === 'skill' ? '技能' : 'Soul 角色' }} · {{ modes[item.mode] }}</span
            >
          </div>
          <div class="p-row">
            <strong>{{ destination(item.source) }}</strong><ArrowRight
              :size="16"
              aria-label="分发至"
            /><strong>{{ destination(item.target) }}</strong>
            <span class="p-muted"
              >{{ decisions[item.state] }} · {{ item.author }} 提交 ·
              {{ new Date(item.expiresMs).toLocaleString('zh-CN') }} 到期</span
            >
          </div>
          <p class="p-muted">{{ modeDetails[item.mode] }}</p>
          <template v-if="tab === 'in'">
            <CapabilityPreview
              v-if="
                item.localId &&
                item.received === 'installed' &&
                (item.mode === 'copy' || (item.state === 'approved' && !expired(item.expiresMs)))
              "
              :target="{ kind: item.kind, id: item.localId, version: receiptVersion(item) }"
            />
            <CapabilityPreview
              v-else-if="item.state === 'approved' && !item.received && !expired(item.expiresMs)"
              :target="{ kind: item.kind, itemId: item.itemId, version: item.version }"
            />
          </template>
          <div class="p-row p-between">
            <details :open="item.mode === 'copy' && !item.received && (tab === 'in' || tab === 'review')">
              <summary>核对版本与许可</summary>
              <template v-if="item.mode === 'copy'">
                <Btn
                  v-if="scopeIssue(item) && (item.received || tab !== 'in' || !expired(item.expiresMs))"
                  :why="op.reason"
                  @click="inspectScope(item)"
                  >核对复制文件</Btn
                >
                <template v-else-if="item.received || tab !== 'in' || !expired(item.expiresMs)">
                  <p>
                    {{
                      item.received === 'installed'
                        ? '已复制'
                        : item.state === 'approved'
                          ? '获准复制'
                          : '申请复制'
                    }}
                    · {{ copyScope(item)?.length }} 份文件
                  </p>
                  <ul class="scope-list">
                    <li v-for="path in copyScope(item)" :key="path">
                      <code>{{ path }}</code>
                    </li>
                  </ul>
                </template>
                <p v-else>许可已到期，请来源空间重新分发。</p>
              </template>
              <p v-else>不复制源文件。</p>
              <p>申请修订 {{ item.revision }} · {{ item.itemId }}</p>
              <code>{{ item.digest }}</code>
              <p v-if="item.localId && tab === 'in'">本地标识 {{ item.localId }}</p>
            </details>
            <div v-if="tab === 'in'" class="p-row">
              <template v-if="item.received === 'installed'">
                <span>已接收</span>
                <Btn v-if="can('catalog.resolve')" :why="op.reason" @click="validate(item)">核对可用性</Btn>
                <Btn
                  v-if="item.mode === 'copy' && can(item.kind + 's.list')"
                  @click="go(item.kind + 's/' + item.localId)"
                  >打开独立副本</Btn
                >
              </template>
              <span v-else-if="item.received === 'revoked'">已停止使用</span>
              <Btn
                v-else-if="can('catalog.accept')"
                type="primary"
                :why="
                  disabled(item) ||
                  scopeIssue(item) ||
                  (item.mode === 'copy' &&
                    (!can(item.kind + 's.save') || !can(item.kind + 's.publish')) &&
                    '请取得本地保存和发布权限后再接收副本')
                "
                @click="accept(item)"
                >接收{{ modes[item.mode] }}</Btn
              >
            </div>
            <div v-else-if="item.state === 'pending' && can('catalog.review')" class="p-row">
              <span v-if="item.author === actor" class="p-muted">等待其他审核人处理</span>
              <template v-else>
                <Btn :why="disabled(item)" @click="decide(item, 'rejected')">退回</Btn>
                <Btn
                  type="primary"
                  :why="disabled(item) || scopeIssue(item)"
                  @click="decide(item, 'approved')"
                  >批准分发</Btn
                >
              </template>
            </div>
            <Btn
              v-else-if="item.state === 'approved' && can('catalog.withdraw')"
              type="error"
              ghost
              :why="op.reason"
              @click="decide(item, 'withdrawn')"
              >撤回分发</Btn
            >
          </div>
        </article>
        <Btn v-if="cursor" :why="op.reason" @click="more">继续加载</Btn>
        <Btn v-else-if="pinned" :why="op.reason" @click="open('in')">查看全部收到的资源</Btn>
      </template>
    </section>
  </div>
</template>
<style scoped>
.choices {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(205px, 100%), 1fr));
  gap: 12px;
  border: 0;
  margin: 0;
  padding: 0;
}
.choices legend {
  margin-bottom: 10px;
  color: var(--text);
}
.choices .delivery {
  display: contents;
}
.choices .n-radio {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 16px;
  cursor: pointer;
}
.choices .picked {
  background: var(--lav);
  border-color: var(--purple);
}
.choices span {
  display: block;
  margin-top: 8px;
  color: var(--text);
  font-size: 13px;
  line-height: 1.7;
}
details {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  font-size: 13px;
  color: var(--text);
}
.scope-list {
  display: grid;
  gap: 4px;
  padding: 0 0 0 20px;
  margin: 6px 0 10px;
}
.scope-list code {
  overflow-wrap: anywhere;
  white-space: normal;
}
summary {
  cursor: pointer;
}
</style>
