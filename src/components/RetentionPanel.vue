<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CalendarClock, ChevronRight, ShieldCheck, RefreshCw } from '@lucide/vue'
import { admin, api, attempt, dateTime, go, refresh, state, team, toast } from '../studio'
import {
  retentionScopes,
  holdReasons,
  holdLabels,
  copyLabels,
  type RetentionSetting,
  type RetentionView,
  type RetentionPreview,
  type RetentionPolicy,
} from '../../shared/retention'
import { policyMinute } from '../../shared/policy-doc'
import Modal from './Modal.vue'

const data = ref<RetentionView>()
const draft = ref<RetentionPolicy>()
const busy = ref(false)
const paused = ref(false)
const reason = ref<keyof typeof holdReasons>('review')
const until = ref('')
const peek = ref<RetentionPreview>()
const confirmed = ref(false)
const previewKey = ref('')
const scope = computed(() => draft.value && retentionScopes[draft.value.kind])
const policy = computed(
  () =>
    draft.value && {
      ...draft.value,
      hold: paused.value ? { reason: reason.value, until: new Date(until.value).getTime() } : undefined,
    },
)
const signature = computed(() => JSON.stringify(policy.value))
const preview = computed(() => (previewKey.value === signature.value ? peek.value : undefined))
const previous = computed(() => data.value?.policies.find((p) => p.kind === draft.value?.kind))
const reports = computed(() =>
  Object.entries(holdLabels)
    .map(([k, label]) => ({
      label,
      n: preview.value?.held[k as keyof typeof holdLabels] || 0,
    }))
    .filter((r) => r.n),
)
const copies = computed(() =>
  Object.entries(copyLabels)
    .map(([k, label]) => ({
      label,
      n: preview.value?.copies[k as keyof typeof copyLabels] || 0,
    }))
    .filter((r) => r.n),
)
const lock = computed(() => (busy.value ? '正在处理，请等待请求完成' : ''))
const invalid = computed(() => {
  if (lock.value) return lock.value
  const p = policy.value
  if (!p || !Number.isInteger(p.days) || p.days < 1 || p.days > 3650) return '请输入 1 至 3650 的整数天数'
  if (
    p.hold &&
    (!Number.isFinite(p.hold.until) ||
      p.hold.until <= Date.now() ||
      p.hold.until > Date.now() + 365 * 86400000)
  )
    return '请选择未来 365 天内的暂停截止时间'
  return ''
})
const applyWhy = computed(
  () => invalid.value || (!preview.value?.count ? '当前没有可清理项，请调整期限或待例外结束后重新预览' : ''),
)
let request = 0
function close() {
  if (busy.value) return
  draft.value = undefined
  peek.value = undefined
  confirmed.value = false
}
function back() {
  if (confirmed.value) confirmed.value = false
  else if (preview.value) peek.value = undefined
  else close()
}
function open(p: RetentionSetting) {
  const { kind, days, automatic, revision, keepPinned } = p
  draft.value = { kind, days, automatic, revision, keepPinned }
  paused.value = !!p.hold && p.hold.until > Date.now()
  reason.value = p.hold?.reason || 'review'
  until.value = policyMinute(paused.value ? p.hold!.until : Date.now() + 7 * 86400000)
  peek.value = undefined
  confirmed.value = false
}
async function load() {
  const id = team.value.id,
    n = ++request
  if (!admin.value) return
  busy.value = true
  const view = await attempt(() => api<RetentionView>('retention', { team: id, op: 'list' }))
  if (request !== n || id !== team.value.id || !admin.value) return
  data.value = view
  busy.value = false
}
watch(
  () => [team.value.id, state.value.me.id, admin.value].join('/'),
  () => {
    ++request
    busy.value = false
    close()
    data.value = undefined
    void load()
  },
  { immediate: true },
)
watch(
  () => state.value.stamp,
  () => {
    if (!draft.value && !busy.value) void load()
  },
)
watch(signature, () => {
  confirmed.value = false
  peek.value = undefined
})
async function send(op: 'preview' | 'save' | 'apply') {
  if (invalid.value || !policy.value || !admin.value) return
  const p = preview.value
  if (op !== 'preview' && !p) return
  if (op === 'apply' && (!confirmed.value || applyWhy.value)) return
  const id = team.value.id,
    key = signature.value,
    n = ++request
  busy.value = true
  const view = await attempt(() =>
    api<RetentionView>('retention', {
      team: id,
      op,
      policy: policy.value,
      at: p?.at,
      token: p?.token,
      confirmed: op !== 'preview',
    }),
  )
  if (n !== request || id !== team.value.id || !admin.value) return
  busy.value = false
  if (!view) {
    peek.value = undefined
    confirmed.value = false
    // A concurrent policy edit invalidates this draft. Refresh the revision
    // without silently applying the old settings over another administrator's.
    const version = draft.value?.revision
    await load()
    if (draft.value && previous.value && previous.value.revision !== version) open(previous.value)
    return
  }
  data.value = view
  if (op === 'preview') {
    if (key === signature.value) {
      previewKey.value = key
      peek.value = view.preview
    }
    return
  }
  close()
  toast(op === 'save' ? '已保存策略，本次未清理' : '已按预览处理 ' + p!.count + ' 项')
  await attempt(() => refresh(id))
}
</script>

<template>
  <section v-if="admin" class="retention stack" aria-labelledby="retention-title">
    <header class="row wrap">
      <div class="grow">
        <h3 id="retention-title">到期后，哪些资料可以清理</h3>
        <p class="hint">按团队设置。先查看数量和例外，再决定是否清理。未设置的类别不会自动执行。</p>
      </div>
      <span :title="lock || undefined"
        ><Btn class="secondary sm" :why="lock" @click="load"><RefreshCw />刷新策略</Btn></span
      >
    </header>
    <p v-if="!data" role="status" class="info">
      {{ busy ? '正在核对团队策略…' : '读取失败，请刷新策略重试' }}
    </p>
    <template v-else>
      <div class="policies">
        <button
          v-for="p in data.policies"
          :key="p.kind"
          class="policy"
          type="button"
          @click="open(p)"
          :aria-label="'配置' + retentionScopes[p.kind].name + '保留期限'"
        >
          <span
            ><strong>{{ retentionScopes[p.kind].name }}</strong
            ><small
              >{{ retentionScopes[p.kind].owner }} · {{ retentionScopes[p.kind].visibility }}</small
            ></span
          >
          <span class="term"
            ><b>{{ p.days }}</b> 天<small>{{ retentionScopes[p.kind].clock }}</small></span
          >
          <span class="schedule">
            <span v-if="p.failed" class="warning">清理失败，将自动重试</span>
            <span v-else-if="p.hold && p.hold.until > Date.now()" class="warning"
              >{{ holdReasons[p.hold.reason] }} · 暂停至 {{ dateTime(p.hold.until) }}</span
            >
            <span v-else-if="p.automatic && p.due" class="auto"
              ><CalendarClock />下次 {{ dateTime(p.due) }}</span
            >
            <span v-else>{{ p.revision ? '手动清理' : '建议期限 · 未设置' }}</span>
            <small v-if="p.last">上次 {{ dateTime(p.last.at) }} · 处理 {{ p.last.count }} 项</small>
            <small v-else>{{ p.keepPinned ? '保留置顶内容' : '尚无清理记录' }}</small>
          </span>
          <span class="configure">配置<ChevronRight /></span>
        </button>
      </div>
      <div class="related">
        <div>
          <b
            >日志 ·
            {{ data.logDays[0] === data.logDays[1] ? data.logDays[0] : data.logDays.join(' 至 ') }} 天</b
          >
          <p>团队管理员在「保留与归档」按类别设置。按原业务权限查阅，受保护审计保留。</p>
          <button class="text-btn" type="button" @click="go('logs')">前往日志中心<ChevronRight /></button>
        </div>
        <div>
          <b>备份 · 新快照保留 {{ data.backupDays }} 天</b>
          <p>部署管理员在恢复设置中管理快照。旧快照按原期限过期，恢复前核对删除和撤权记录。</p>
          <button v-if="state.me.operator" class="text-btn" type="button" @click="go('platform')">
            前往平台管理<ChevronRight />
          </button>
        </div>
      </div>
      <details class="protection">
        <summary><ShieldCheck />存储保护与清理边界</summary>
        <div class="stack small">
          <p v-if="data.central">
            中心存储对业务记录{{ data.objects ? '及对象副本' : '' }}加密。{{
              data.pendingObjects ? '仍有旧对象等待回收，请联系部署管理员核查。' : ''
            }}
          </p>
          <p v-else>
            本机数据库{{
              data.secureDelete ? '已开启删除覆盖' : '未开启删除覆盖'
            }}。正文未做整库加密，请由部署管理员核实磁盘加密、文件访问和备份保护。
          </p>
          <p>
            连接凭据单独加密，{{
              data.managedKey ? '使用部署提供的主密钥。' : '由本机服务保管连接密钥。'
            }}请将密钥和备份分开保管。
          </p>
          <p>
            成员离开后撤销私人入口，在途任务结束后清理残留。已发送到外部系统或个人设备的副本须由接收方另行处理。
          </p>
        </div>
      </details>
    </template>
  </section>
  <Modal v-if="draft && scope && admin" :title="scope.name + '保留策略'" :exit="close" :width="650">
    <div class="settings stack">
      <template v-if="!preview">
        <p>{{ scope.owner }}负责 · {{ scope.visibility }}</p>
        <div class="fields">
          <label class="field"
            ><span>保留天数</span
            ><input type="number" inputmode="numeric" min="1" step="1" max="3650" v-model.number="draft.days"
          /></label>
          <label class="field"
            ><span>处理方式</span
            ><select v-model="draft.automatic">
              <option :value="false">仅手动确认</option>
              <option :value="true">每天自动检查并清理</option>
            </select></label
          >
        </div>
        <div class="rule">
          <p>
            <b>{{ scope.clock }} {{ draft.days || '—' }} 天</b> · {{ scope.action }}
          </p>
          <p>{{ scope.exception }}</p>
          <p v-if="draft.automatic">保存后首次自动检查在 24 小时后。暂停期间不会清理，到期后恢复。</p>
        </div>
        <div class="stack small">
          <label v-if="draft.kind === 'chat' || draft.kind === 'memory'" class="row">
            <input type="checkbox" v-model="draft.keepPinned" />保留已置顶的{{ scope.name }}
          </label>
          <label class="row"><input type="checkbox" v-model="paused" />因例外暂停这类资料的到期清理</label>
          <div v-if="paused" class="fields">
            <label class="field"
              ><span>暂停原因</span
              ><select v-model="reason">
                <option v-for="(name, value) in holdReasons" :key="value" :value="value">{{ name }}</option>
              </select></label
            >
            <label class="field"
              ><span>暂停至（本地时间）</span><input type="datetime-local" v-model="until"
            /></label>
          </div>
          <p class="hint">暂停仅影响本类到期计划。主动删除原资料、撤权及其关联副本清理仍然生效。</p>
          <p v-if="invalid && !busy" role="alert" class="warning">{{ invalid }}</p>
        </div>
      </template>
      <div v-else class="preview stack small" role="status">
        <h3>
          {{ confirmed ? '确认立即清理' + scope.name : '脱敏预览' }} · {{ preview.count }} {{ scope.unit }}
        </h3>
        <p>
          <template v-if="previous && previous.days !== draft.days"
            >期限从 {{ previous.days }} 天调整为 {{ draft.days }} 天</template
          ><template v-else>保留 {{ draft.days }} 天</template> ·
          {{ draft.automatic ? '每日自动' : '手动确认' }}{{ draft.keepPinned ? ' · 保留置顶' : '' }}
        </p>
        <p v-if="policy?.hold" class="warning">
          {{ holdReasons[policy.hold.reason] }} · 暂停至 {{ dateTime(policy.hold.until) }}
        </p>
        <p>
          {{ scope.clock }}满 {{ draft.days }} 天才会处理，本次截止到 {{ dateTime(preview.cutoff) }}。预览有效
          10 分钟。
        </p>
        <p>{{ scope.action }}</p>
        <p v-if="copies.length">一并处理　{{ copies.map((r) => r.label + ' ' + r.n).join('、') }}</p>
        <p v-if="reports.length" class="warning">
          本次跳过　{{ reports.map((r) => r.label + ' ' + r.n).join('、') }}
        </p>
        <p v-if="!preview.count && !reports.length">还没有到期的资料。可以只保存当前策略。</p>
        <p v-if="confirmed" class="warning">立即执行后无法撤销。未结回执、必要审计与独立账单保留。</p>
        <p v-else-if="draft.automatic">
          仅保存策略也会启用自动清理。首次检查在保存满 24 小时且暂停期结束后进行。
        </p>
      </div>
    </div>
    <template #footer>
      <div class="actions row wrap">
        <span :title="lock || undefined"
          ><Btn class="secondary" :why="lock" @click="back">{{
            confirmed ? '返回预览' : preview ? '返回修改' : '取消'
          }}</Btn></span
        >
        <span v-if="!preview" :title="invalid || undefined"
          ><Btn class="primary" :why="invalid" @click="send('preview')">预览影响</Btn></span
        >
        <template v-else-if="!confirmed">
          <span :title="lock || undefined"
            ><Btn :class="preview.count ? 'secondary' : 'primary'" :why="lock" @click="send('save')"
              >仅保存策略</Btn
            ></span
          >
          <span :title="applyWhy || undefined"
            ><Btn class="primary" :why="applyWhy" @click="confirmed = true">保存并清理</Btn></span
          >
        </template>
        <span v-else :title="applyWhy || undefined"
          ><Btn class="primary erase" :why="applyWhy" @click="send('apply')"
            >确认清理 {{ preview.count }} 项</Btn
          ></span
        >
      </div>
    </template>
  </Modal>
</template>
<style scoped>
.retention {
  gap: 20px;
  min-width: 0;
}
.retention header .grow {
  flex: 1 1 300px;
}
.retention header p {
  margin-top: 6px;
}
.policies {
  border: 1px solid var(--line);
  border-radius: 15px;
  overflow: hidden;
}
.policy {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(110px, 0.8fr) minmax(155px, 1fr) auto;
  gap: 20px;
  width: 100%;
  align-items: center;
  text-align: left;
  padding: 17px 20px;
}
.policy + .policy {
  border-top: 1px solid var(--line);
}
.policy:hover {
  background: var(--muted);
}
.policy:focus-visible {
  outline-offset: -4px;
}
.policy > span,
.settings p,
.related > div {
  min-width: 0;
  overflow-wrap: anywhere;
}
.policy small,
.settings p,
.related p,
.protection p {
  font-size: 13px;
  line-height: 1.65;
  color: var(--text);
}
.policy small {
  display: block;
  margin-top: 3px;
}
.term,
.schedule,
.preview {
  font-variant-numeric: tabular-nums;
}
.term b {
  font-size: 17px;
}
.configure,
.auto,
.protection summary {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--dark);
}
.configure svg,
.auto svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}
.related,
.fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}
.related p {
  margin: 4px 0;
}
.related .text-btn {
  padding: 4px 0;
  font-size: 13px;
}
.protection {
  border-top: 1px solid var(--line);
  padding-top: 16px;
}
.protection summary {
  cursor: pointer;
  color: var(--text);
}
.protection summary::after {
  content: '展开';
  color: var(--dark);
  font-size: 12px;
  margin-left: 8px;
}
.protection[open] summary::after {
  content: '收起';
}
.protection > div {
  margin-top: 10px;
}
.settings {
  padding-top: 16px;
  gap: 16px;
}
.settings .field,
.settings input,
.settings select {
  min-width: 0;
  max-width: 100%;
}
.settings label.row {
  cursor: pointer;
}
.rule {
  padding-left: 14px;
  border-left: 3px solid var(--purple);
}
.rule p + p {
  margin-top: 5px;
}
.preview {
  padding: 15px;
  background: var(--muted);
  border-radius: 12px;
}
.warning,
.settings .warning {
  color: #974700;
}
.actions {
  justify-content: flex-end;
  gap: 8px;
  width: 100%;
}
.actions .erase {
  background: var(--red);
}
@media (max-width: 780px) {
  .policy {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px 14px;
    padding: 15px;
  }
  .term {
    text-align: right;
  }
  .term small {
    max-width: 108px;
  }
  .schedule {
    font-size: 13px;
  }
  .configure {
    justify-self: end;
  }
  .related {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 520px) {
  .fields {
    grid-template-columns: 1fr;
    gap: 12px;
  }
  .actions :deep(button) {
    padding: 8px 11px;
    font-size: 13px;
  }
  .actions {
    gap: 6px;
  }
}
</style>
