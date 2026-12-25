<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RefreshCw, Search, ShieldCheck } from '@lucide/vue'
import { admin } from '../../../../../permissions/access'
import { requestImpact } from '../../api'
import { attempt, toast } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { go } from '../../../../../router/navigation'
import { refresh } from '../../../../../composables/useWorkspace'
import { state, team } from '../../../../../composables/useSession'
import { impactCycleDays, impactGrantKinds, type ImpactGrant, type ImpactView } from '@mira/domain/impact'
import ImpactDetails from '../ImpactDetails/index.vue'
import Modal from '../../../../../components/Modal/index.vue'

const view = ref<ImpactView>(),
  selected = ref<string[]>([]),
  sources = ref<string[]>([])
const history = ref(false),
  confirming = ref(false),
  busy = ref(false),
  changed = ref(false)
const code = ref(''),
  query = ref(''),
  filter = ref(''),
  kind = ref(''),
  limit = ref(40)
const id = team.value.id,
  user = state.value.me.id
const live = () => admin.value && team.value.id === id && state.value.me.id === user
const grants = computed(() => view.value?.grants || [])
const records = computed(() =>
  (view.value?.records || []).filter((r) => !code.value || r.codes.includes(code.value)),
)
const filtered = computed(() =>
  grants.value.filter((g) => {
    const text = query.value.trim().toLowerCase()
    if (code.value && g.code !== code.value) return false
    if (sources.value.length) return sources.value.includes(g.id)
    if (kind.value && kind.value !== g.kind) return false
    if (
      (filter.value === 'direct' && !g.direct) ||
      (filter.value === 'indirect' && g.direct) ||
      (filter.value === 'due' && !g.due) ||
      (filter.value === 'risk' && !g.flags.length) ||
      (filter.value === 'revoke' && !g.revoke)
    )
      return false
    return !text || [g.code, g.name, g.owner, g.source, g.purpose].join(' ').toLowerCase().includes(text)
  }),
)
const rows = computed(() => filtered.value.slice(0, limit.value))
const checked = computed(() => rows.value.filter((g) => selected.value.includes(g.id)))
const due = computed(() => grants.value.filter((g) => g.due && (!code.value || code.value === g.code)).length)
const reason = computed(() =>
  busy.value ? '正在更新，完成后即可操作' : changed.value ? '清单已变化，请刷新并重新勾选' : '',
)
const actionWhy = computed(
  () =>
    reason.value ||
    (!checked.value.length
      ? '请先勾选要复核或回收的授权'
      : checked.value.length > 100
        ? '每次最多处理 100 项，请减少选择'
        : ''),
)
const revokeWhy = computed(
  () =>
    actionWhy.value ||
    (checked.value.some((g) => !g.revoke)
      ? '只可回收有独立授权的项目，请取消勾选间接权限并定位其直接来源'
      : ''),
)
const all = computed(
  () => !!rows.value.length && rows.value.slice(0, 100).every((g) => selected.value.includes(g.id)),
)
function clearSelection() {
  selected.value = []
  confirming.value = false
}
watch([query, filter, code, kind, sources, history], () => {
  clearSelection()
  limit.value = 40
})
function locate(g: ImpactGrant) {
  code.value = g.code
  query.value = kind.value = filter.value = ''
  sources.value = g.sourceIds
}
function reset() {
  code.value = query.value = kind.value = filter.value = ''
  sources.value = []
}
function toggleAll() {
  selected.value = all.value ? [] : rows.value.slice(0, 100).map((g) => g.id)
}
function date(at?: number) {
  return at ? dateTime(at).split(' ')[0] : '—'
}
async function load(op: 'list' | 'review' | 'revoke' = 'list') {
  if (!live() || busy.value) return
  if ((op === 'review' && actionWhy.value) || (op === 'revoke' && revokeWhy.value)) return
  busy.value = true
  confirming.value = false
  const scope = code.value
  try {
    const result = await attempt(async () => {
      try {
        return await requestImpact<ImpactView>(
          {
            team: id,
            op,
            ids: op === 'list' ? undefined : checked.value.map((g) => g.id),
            code: scope,
            stamp: op === 'list' ? undefined : view.value?.stamp,
          },
          user,
        )
      } catch (error) {
        if ((error as { status?: number }).status === 409) changed.value = true
        if ((error as { status?: number }).status === 403) view.value = undefined
        throw error
      }
    })
    if (!result || !live() || scope !== code.value) return
    view.value = result
    changed.value = false
    clearSelection()
    if (op !== 'list') {
      sources.value = []
      toast(op === 'review' ? '已保留所选授权并登记复核时间' : '已回收所选授权，请核对受影响的岗位和计划')
      await attempt(() => refresh(id))
    }
  } finally {
    busy.value = false
    if (live() && scope !== code.value) void load()
  }
}
onMounted(() => void load())
watch(code, () => {
  changed.value = true
  void load()
})
watch(
  () => state.value.stamp,
  () => {
    if (!live()) {
      view.value = undefined
      clearSelection()
      return
    }
    if (!busy.value) {
      if (selected.value.length) changed.value = true
      else void load()
    }
  },
)
</script>
<template>
  <section v-if="admin" class="impact-panel stack">
    <header class="row wrap">
      <div class="lead">
        <h3>{{ history ? '权限变更记录' : '按工号复核权限' }}</h3>
        <p class="hint">
          {{
            history
              ? '核对实际变更及责任人。记录不包含业务正文和个人委托。'
              : '每 ' + impactCycleDays + ' 天复核一次，权限变化后重新核对。复核保留现有范围，不会续期。'
          }}
        </p>
      </div>
      <div class="row wrap">
        <button class="secondary" @click="history = !history">
          {{ history ? '返回权限清单' : '变更记录' }}
        </button>
        <Btn class="secondary" :why="busy && '正在读取，完成后可刷新'" @click="load()"
          ><RefreshCw />刷新清单</Btn
        >
      </div>
    </header>
    <p v-if="!view" class="info">{{ busy ? '正在核对当前授权…' : '未能读取权限，请刷新清单重试。' }}</p>
    <template v-else>
      <label v-if="view.employees.length" class="field staff-filter"
        >工号与负责人
        <select v-model="code" @change="sources = []">
          <option value="">全部工号 · {{ view.employees.length }} 人</option>
          <option v-for="e in view.employees" :key="e.code" :value="e.code">
            {{ e.code }} · {{ e.name }} · {{ e.owner }} · {{ e.status }}
          </option>
        </select>
      </label>
      <template v-if="history">
        <div v-if="records.length" class="ledger">
          <details v-for="event in records" :key="event.id" class="record">
            <summary>
              <strong>{{ event.title }}</strong> · {{ event.by }}
              <small>{{ dateTime(event.at) }} · 涉及 {{ event.items.length }} 项</small>
            </summary>
            <div class="stack">
              <small class="mono">记录编号 {{ event.id }}</small
              ><ImpactDetails :items="event.items" :changes="event.changes" />
            </div>
          </details>
        </div>
        <p v-else class="info">当前范围暂无变更记录。</p>
        <p class="hint">显示当前范围最近 50 条记录。可按工号筛选。</p>
      </template>
      <div v-else-if="!view.employees.length" class="info">
        <p>团队还没有数字员工。配置岗位和助手后，可在这里查清每一项授权的来源。</p>
        <button class="text-btn" @click="go('staff')">前往数字员工</button>
      </div>
      <template v-else>
        <div v-if="sources.length" class="info row wrap">
          <span>仅显示这项权限的直接来源。收回助手绑定会影响该助手的全部下游能力。</span>
          <button class="text-btn" @click="sources = []">返回该工号全部授权</button>
        </div>
        <div v-else class="filters">
          <label class="search"
            ><Search :size="17" /><input
              v-model="query"
              type="search"
              aria-label="搜索授权"
              placeholder="工号、资源、来源或责任人"
          /></label>
          <select v-model="kind" aria-label="资源类型">
            <option value="">全部资源</option>
            <option v-for="(name, key) in impactGrantKinds" :key="key" :value="key">{{ name }}</option>
          </select>
          <select v-model="filter" aria-label="复核范围">
            <option value="">全部授权</option>
            <option value="due">待复核 · {{ due }}</option>
            <option value="risk">有风险提示</option>
            <option value="direct">直接授权</option>
            <option value="indirect">间接授权</option>
            <option value="revoke">可单独回收</option>
          </select>
        </div>
        <p v-if="changed && !busy" class="info warn" role="alert">
          清单已变化，请刷新后重新核对。尚未修改所选权限。
        </p>
        <div v-if="rows.length" class="stack">
          <div class="row wrap actions">
            <label class="row"
              ><input type="checkbox" :checked="all" @change="toggleAll" />选择本页{{
                rows.length > 100 ? '前 100 项' : ''
              }}</label
            >
            <small>已选 {{ checked.length }} / {{ filtered.length }}</small>
            <div class="row wrap">
              <Btn class="secondary" :why="actionWhy" @click="confirming = true"
                ><ShieldCheck />复核并保留</Btn
              >
              <Btn class="secondary revoke" :why="revokeWhy" @click="load('revoke')">回收所选权限</Btn>
            </div>
          </div>
          <div class="ledger">
            <article v-for="g in rows" :key="g.id" class="grant" :class="{ picked: selected.includes(g.id) }">
              <label>
                <input
                  v-model="selected"
                  type="checkbox"
                  :value="g.id"
                  :aria-label="'选择 ' + g.code + ' ' + g.name + ' ' + g.source"
                />
                <span
                  ><small>{{ g.code }} · {{ impactGrantKinds[g.kind] }}</small
                  ><strong>{{ g.name }}</strong
                  ><small>{{ g.purpose }}</small></span
                >
              </label>
              <div class="origin" :class="{ indirect: !g.direct }">
                <b>{{ g.direct ? '直接授权' : '间接授权' }}</b><span>{{ g.source }}</span
                ><small>责任人 {{ g.owner }}</small>
                <button v-if="!g.direct && g.sourceIds.length" class="text-btn" @click="locate(g)">
                  定位直接来源
                </button>
              </div>
              <div>
                <span>{{ g.state }}</span><small>{{
                  g.until ? '到期 ' + dateTime(g.until) : '未设置到期日'
                }}</small>
                <small>{{ g.used ? '上次使用 ' + date(g.used) : '暂无岗位使用记录' }}</small>
                <small v-if="g.revoke">{{ g.revoke }}</small>
              </div>
              <div>
                <b :class="{ waiting: g.due }">{{ g.due ? '待复核' : '下次 ' + date(g.next) }}</b>
                <small v-if="g.reviewed">{{ g.reviewer }} · {{ date(g.reviewed) }} 复核</small>
                <small v-if="g.flags.length" class="waiting">{{ g.flags.join(' · ') }}</small>
              </div>
            </article>
          </div>
          <button v-if="limit < filtered.length" class="secondary" @click="limit += 40">再显示 40 项</button>
          <p class="hint">
            闲置按至少
            {{ impactCycleDays }} 天无岗位使用记录识别。授权清单不提供资料原文，个人委托不计入使用记录。
          </p>
        </div>
        <p v-else class="info">没有匹配的授权。<button class="text-btn" @click="reset">清除筛选</button></p>
      </template>
    </template>
    <Modal v-if="confirming" title="复核并保留授权" :exit="() => (confirming = false)" :width="530">
      <div class="stack">
        <p>确认已核对以下 {{ checked.length }} 项授权的职责、责任人和期限。已到期的授权不会恢复。</p>
        <div v-for="g in checked" :key="g.id">
          {{ g.code }} · {{ g.name }}<small>{{ g.source }} · {{ g.state }}</small>
        </div>
      </div>
      <template #footer
        ><button class="secondary" @click="confirming = false">取消</button>
        <Btn class="primary" :why="actionWhy" @click="load('review')">确认保留</Btn>
      </template>
    </Modal>
  </section>
</template>
<style scoped>
.impact-panel {
  min-width: 0;
  overflow-wrap: anywhere;
}
.impact-panel > header {
  gap: 16px;
  margin-bottom: 4px;
}
.lead {
  flex: 1 1 270px;
}
.lead p {
  margin-top: 5px;
}
.staff-filter {
  max-width: 440px;
}
.filters {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(110px, 160px) minmax(140px, 185px);
  gap: 10px;
}
.filters > * {
  min-width: 0;
}
.search {
  position: relative;
}
.search svg {
  position: absolute;
  top: 50%;
  left: 12px;
  transform: translateY(-50%);
  color: var(--soft);
}
.search input {
  padding-left: 38px;
}
.actions {
  gap: 12px;
}
.actions > div {
  margin-left: auto;
}
.ledger {
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
}
.grant,
.record {
  padding: 16px;
}
.grant + .grant,
.record + .record {
  border-top: 1px solid var(--line);
}
.grant {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr) minmax(0, 1.1fr) minmax(0, 0.85fr);
  gap: 16px;
  align-items: start;
  font-size: 13px;
}
.grant:hover {
  background: var(--muted);
}
.grant.picked {
  background: var(--lav);
}
.grant label {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  cursor: pointer;
}
.grant label input {
  margin-top: 4px;
  flex: none;
}
.grant label span {
  min-width: 0;
}
.grant strong {
  font-size: 14px;
}
.grant small,
.grant span,
.grant strong,
.record summary small {
  display: block;
}
.grant small {
  font-size: 12px;
  line-height: 1.65;
  color: var(--text);
}
.origin {
  border-left: 2px solid var(--purple);
  padding-left: 12px;
}
.origin b {
  color: var(--dark);
}
.origin.indirect {
  border-left-style: dashed;
  border-color: var(--dim);
}
.indirect b {
  color: var(--text);
}
.grant .waiting,
.revoke {
  color: #994800;
}
.record summary {
  cursor: pointer;
}
.record[open] summary {
  margin-bottom: 16px;
}
@media (max-width: 1000px) {
  .grant {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 680px) {
  .filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .search {
    grid-column: 1/-1;
  }
  .grant {
    grid-template-columns: 1fr;
    gap: 10px;
  }
  .grant > div {
    margin-left: 25px;
  }
  .actions > div {
    margin-left: 0;
  }
  .actions {
    align-items: flex-start;
  }
}
</style>
