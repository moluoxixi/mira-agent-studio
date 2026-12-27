<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowRight, RefreshCw, Send } from '@lucide/vue'
import { can, principal } from '../../../../../utils/request/platform'
import { current, go } from '../../../../../router/navigation'
import { useLatest } from '../../../../../composables/useLatest'
import { useExpiration, useResourceAction } from '../../../authoring/public'
import { ResourceNotice } from '../../../authoring/ui'
import {
  copyScope,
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
  resolveOffer,
  type Destination,
} from '../../client'

const offers = ref<Offer[]>([])
const rows = ref<Record<Kind, Asset[]>>({ skill: [], soul: [] })
const spaces = ref<Destination[]>([])
const route = current.value.split('/')
const tab = ref<'out' | 'in' | 'review' | 'send'>(route[1] ? 'send' : can('catalog.review') ? 'review' : 'in')
const kind = ref<Kind>(route[1] === 'soul' ? 'soul' : 'skill')
const mode = ref<Offer['mode']>('reference')
const target = ref('')
const expires = ref('')
const expired = useExpiration(() => [
  Date.parse(expires.value),
  ...offers.value.map((offer) => offer.expiresMs),
])
const selected = ref('')
const files = ref<string[]>([])
const loaded = ref(false)
const portable = ref<string[]>([])
const op = useResourceAction(() => !!target.value || !!expires.value || !!portable.value.length)
const actor = principal.value!.actor
const space = principal.value!.space!
const choices = computed(() => transferable(rows.value[kind.value], offers.value, actor, kind.value))
const active = computed(() => choices.value.find((row) => row.id + '/' + row.revision === selected.value))
const sent = computed(() => offers.value.filter((o) => o.source === space))
const queue = computed(() => sent.value.filter((o) => o.state === 'pending'))
const inbound = computed(() => offers.value.filter((o) => o.target === space))
const items = computed(() =>
  tab.value === 'review' ? queue.value : tab.value === 'out' ? sent.value : inbound.value,
)
const owner = (type: Kind) => can(type + 's.grant') && can(type + 's.list')
const author = computed(() => can('catalog.submit') && (owner('skill') || owner('soul')))
const issue = computed(
  () =>
    op.reason ||
    (!active.value && '请选择本人已发布的版本') ||
    (!target.value && '请选择目标空间') ||
    (!Number.isFinite(Date.parse(expires.value)) && '请填写授权截止时间') ||
    (expired(Date.parse(expires.value)) && '截止时间需要晚于当前时间') ||
    (mode.value === 'copy' && kind.value === 'skill' && !loaded.value && '请先核对允许复制的文件'),
)
const latest = useLatest(() => kind.value + '|' + mode.value + '|' + selected.value)
function reset() {
  target.value = ''
  expires.value = ''
  portable.value = []
  files.value = []
  loaded.value = false
  mode.value = 'reference'
}
watch(
  [kind, selected, mode],
  () => {
    files.value = []
    portable.value = []
    loaded.value = false
  },
  { flush: 'sync' },
)
watch(
  kind,
  () => {
    selected.value = ''
    mode.value = 'reference'
  },
  { flush: 'sync' },
)
function open(next: typeof tab.value) {
  if (next === tab.value || !op.discard()) return
  reset()
  tab.value = next
  op.error = op.success = ''
  if (next === 'send') return op.run(form)
}
async function form() {
  for (const type of ['skill', 'soul'] as const) if (owner(type)) rows.value[type] = await listAssets(type)
  if (!owner(kind.value)) kind.value = owner('skill') ? 'skill' : 'soul'
  if (route[1] === kind.value && route[2] && route[3]) selected.value = route[2] + '/' + route[3]
  if (!active.value && choices.value.length)
    selected.value = choices.value[0].id + '/' + choices.value[0].revision
  if (can('spaces.list')) spaces.value = (await listDestinations()).filter((s) => s.spaceId !== space)
}
function refresh() {
  if (!op.discard()) return
  reset()
  return op.run(async () => {
    offers.value = []
    offers.value = await listOffers()
    if (tab.value === 'send' && author.value) await form()
    else if (tab.value === 'send') tab.value = 'in'
    else if (tab.value === 'review' && !queue.value.length) tab.value = inbound.value.length ? 'in' : 'out'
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
  return op.submit(async (key) => {
    await offerAsset(key, details)
    reset()
    tab.value = 'out'
    offers.value = await listOffers()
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
  return op.submit(async (key) => {
    await decideOffer(key, item, result)
    offers.value = await listOffers()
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
  return op.submit(async (key) => {
    await acceptOffer(key, item)
    offers.value = await listOffers()
  }, '已接收，可在当前空间使用指定版本。')
}
function validate(item: Offer) {
  return op.run(() => resolveOffer(item), '已按当前权限核对该版本，可以使用。')
}
const destination = (id: string) => spaces.value.find((s) => s.spaceId === id)?.name ?? id
const disabled = (item: Offer) => op.reason || (expired(item.expiresMs) && '授权已到期，请来源空间重新分发')
const scopeIssue = (item: Offer) => !copyScope(item) && '未取得完整复制范围，请刷新后核对获准文件'
onMounted(refresh)
</script>

<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>资源广场</h1>
        <p>接收其他空间的技能与角色，核对版本、使用期限和复制范围。</p>
      </div>
      <div class="p-row">
        <Btn class="secondary" :why="op.reason" @click="refresh"
          ><RefreshCw :size="15" aria-hidden="true" />刷新</Btn
        >
        <Btn v-if="author" class="primary" :why="op.reason" @click="open('send')"
          ><Send :size="15" aria-hidden="true" />分发资源</Btn
        >
      </div>
    </header>
    <nav class="p-tabs" aria-label="资源分发">
      <Btn :aria-pressed="tab === 'in'" :why="op.reason" @click="open('in')"
        >收到的资源 · {{ inbound.length }}</Btn
      >
      <Btn :aria-pressed="tab === 'out'" :why="op.reason" @click="open('out')"
        >本空间分发 · {{ sent.length }}</Btn
      >
      <Btn
        v-if="can('catalog.review')"
        :aria-pressed="tab === 'review'"
        :why="op.reason"
        @click="open('review')"
        >待审核 · {{ queue.length }}</Btn
      >
      <Btn v-if="tab === 'send' && author" aria-pressed="true">新申请</Btn>
    </nav>
    <ResourceNotice :op="op" />
    <form v-if="tab === 'send' && author" class="p-stack p-panel" @submit.prevent="submit">
      <h2>分发已发布版本</h2>
      <div class="p-form">
        <label class="p-field"
          >类型<select v-model="kind">
            <option v-if="owner('skill')" value="skill">技能</option>
            <option v-if="owner('soul')" value="soul">Soul 角色</option>
          </select></label
        >
        <label class="p-field"
          >已发布版本<select v-model="selected" required>
            <option value="">选择本人发布的版本</option>
            <option v-for="v in choices" :key="v.id + '/' + v.revision" :value="v.id + '/' + v.revision">
              {{ v.title }} · 版本 {{ v.revision }}
            </option>
          </select></label
        >
      </div>
      <p v-if="!choices.length && !op.busy" class="p-muted">
        请先在当前空间发布本人的资产。接收的引用和副本不能再次分发。
      </p>
      <div class="p-form">
        <label class="p-field"
          >目标空间<select v-model="target" required>
            <option value="">选择目标空间</option>
            <option v-for="s in spaces" :key="s.spaceId" :value="s.spaceId">{{ s.name }}</option>
          </select></label
        >
        <label class="p-field"
          >授权截止时间<input type="datetime-local" required v-model="expires" :readonly="!!op.reason"
        /></label>
      </div>
      <p v-if="!spaces.length && !op.busy" class="p-muted">
        未找到可授权的其他空间，请先核对空间列表权限和成员范围。
      </p>
      <fieldset class="choices">
        <legend>交付方式</legend>
        <template v-for="(label, value) in modes" :key="value">
          <label
            v-if="value !== 'copy' || (can(kind + 's.copy') && can(kind + 's.read'))"
            :class="{ picked: mode === value }"
          >
            <strong class="p-row"
              ><input v-model="mode" type="radio" :value="value" name="delivery" />{{ label }}</strong
            >
            <span>{{ modeDetails[value] }}</span>
          </label>
        </template>
      </fieldset>
      <div v-if="kind === 'skill' && mode === 'copy'" class="p-stack">
        <div class="p-row">
          <strong>允许随副本带出的文件</strong>
          <Btn class="secondary" :why="op.reason || (!active && '请选择技能版本')" @click="inspect"
            >核对配套文件</Btn
          >
        </div>
        <p class="p-muted">SKILL.md 将随包复制。额外文件默认不包含，请逐项选择。</p>
        <label v-for="file of files" :key="file" class="p-row"
          ><input v-model="portable" type="checkbox" :value="file" />{{ file }}</label
        >
      </div>
      <div class="p-actions">
        <Btn class="secondary" :why="op.reason" @click="open('out')">取消</Btn
        ><Btn class="primary" type="submit" :why="issue">提交审核</Btn>
      </div>
    </form>
    <template v-else>
      <p v-if="!items.length && !op.busy" class="p-muted p-panel">
        {{
          tab === 'in'
            ? '暂无可接收的资源。其他空间批准分发后，可在此查看。'
            : tab === 'out'
              ? '当前空间还没有分发记录。'
              : '当前没有待审核的申请。'
        }}
      </p>
      <article v-for="item in items" :key="item.itemId" class="p-panel p-stack">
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
        <div class="p-row p-between">
          <details :open="item.mode === 'copy' && !item.received && (tab === 'in' || tab === 'review')">
            <summary>核对版本与许可</summary>
            <template v-if="item.mode === 'copy'">
              <p v-if="scopeIssue(item)" class="p-error">{{ scopeIssue(item) }}</p>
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
              <Btn v-if="can('catalog.resolve')" class="secondary" :why="op.reason" @click="validate(item)"
                >核对可用性</Btn
              >
              <Btn
                v-if="item.mode === 'copy' && can(item.kind + 's.list')"
                class="secondary"
                @click="go(item.kind + 's/' + item.localId)"
                >打开独立副本</Btn
              >
            </template>
            <span v-else-if="item.received === 'revoked'">已停止使用</span>
            <Btn
              v-else-if="can('catalog.accept')"
              class="primary"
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
              <Btn class="secondary" :why="disabled(item)" @click="decide(item, 'rejected')">退回</Btn>
              <Btn class="primary" :why="disabled(item) || scopeIssue(item)" @click="decide(item, 'approved')"
                >批准分发</Btn
              >
            </template>
          </div>
          <Btn
            v-else-if="item.state === 'approved' && can('catalog.withdraw')"
            class="danger"
            :why="op.reason"
            @click="decide(item, 'withdrawn')"
            >撤回分发</Btn
          >
        </div>
      </article>
    </template>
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
.choices label {
  display: grid;
  align-content: start;
  gap: 10px;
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
