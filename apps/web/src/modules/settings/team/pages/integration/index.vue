<script setup lang="ts">
import { NTable } from 'naive-ui'
import { computed, onMounted, onScopeDispose, ref } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { can } from '../../../../../utils/request/platform.ts'
import { moment, pendingReason, useSubmission } from '../../../../management/governance/public.ts'
import { cancelMode, commitMode, integrationStatus, listSpaces, previewMode } from '../../client.ts'

const { run, error, success, busy } = useOperation()
const submit = useSubmission()
const status = ref<Awaited<ReturnType<typeof integrationStatus>>>()
const spaces = ref<Awaited<ReturnType<typeof listSpaces>>>()
const pending = computed(() => spaces.value?.pending)
const sources: Record<string, string> = {
  enterprise: '企业单点登录',
  rehearsal: '本机演练',
  unconfigured: '未配置',
}
const reasons: Record<string, string> = {
  checkpoint: '等待企业提交完整目录基线',
  revision: '存在相互冲突的版本',
  unresolved: '还有待处理的目录事件',
  handover: '等待有效的交接确认',
  cutoff: '交接前的目录尚未对齐',
}
const mode = (value: string) => (value === 'push' ? '企业推送' : '手工维护')
const target = computed(() => (spaces.value?.mode === 'push' ? 'manual' : 'push'))
const now = ref(Date.now())
const interval = window.setInterval(() => {
  now.value = Date.now()
}, 1000)
onScopeDispose(() => window.clearInterval(interval))
const reviewReason = computed(
  () =>
    (busy.value && pendingReason) ||
    (!pending.value?.ready && '请先解决目录差异，由发起人重新预览。') ||
    (pending.value && pending.value.expiresAt <= now.value && '预览已过期，请联系发起人重新预览。'),
)

async function load() {
  if (can('integration.status')) status.value = await integrationStatus()
  if (can('spaces.list')) spaces.value = await listSpaces()
}
function intoClipboard(value: string) {
  return run(async () => {
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      throw Error('复制失败，请手动选择补发号。')
    }
  }, '补发号已复制。')
}
function preview() {
  if (!spaces.value) return
  const fields = { expectedRevision: spaces.value.settingsRevision, mode: target.value }
  void run(async () => {
    await submit(previewMode, fields)
    await load()
  }, '预览已更新，当前维护方式保持不变。')
}
function finish(commit: boolean) {
  if (!spaces.value || !pending.value) return
  const { digest, previewId, mode: next } = pending.value
  const fields = { digest, previewId, expectedRevision: spaces.value.settingsRevision }
  if (commit && !window.confirm('确认已核对全部差异，并将全企业的空间维护切换为“' + mode(next) + '”？'))
    return
  void run(
    async () => {
      if (commit) await submit(commitMode, fields)
      else await submit(cancelMode, fields)
      await load()
    },
    commit ? '维护方式已切换。' : '预览已撤销。',
  )
}
onMounted(() => run(load))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>企业接入</h1>
        <p>检查身份来源和目录同步。切换维护方式会影响企业内的全部空间。</p>
      </div>
      <Btn :why="busy && pendingReason" @click="run(load)">刷新状态</Btn>
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <p v-if="success" role="status" class="p-success">{{ success }}</p>
    <section v-if="status" class="p-panel p-stack">
      <div class="p-between">
        <h2>{{ status.tenant }} · 身份来源</h2>
        <span class="p-badge">{{ sources[status.source] }}</span>
      </div>
      <dl class="p-form">
        <div>
          <dt>身份版本</dt>
          <dd>{{ status.authorityEpoch || '未登记' }}</dd>
        </div>
        <div>
          <dt>身份变更通知</dt>
          <dd>{{ status.events ? '已配置' : '未配置' }}</dd>
        </div>
        <div>
          <dt>企业目录推送</dt>
          <dd>{{ status.directory ? '已配置' : '未配置' }}</dd>
        </div>
      </dl>
      <p v-if="!status.events" class="p-muted">
        身份变更不会通过此通道自动通知工作台。请联系企业身份管理员配置通知。
      </p>
      <p v-if="!status.directory" class="p-muted">
        目录推送未配置，不影响手工维护空间。如需自动同步，请联系企业目录管理员。
      </p>
      <p v-if="status.gap || status.frozen" class="p-error" role="alert">
        身份事件{{ status.frozen ? '已冻结' : '存在缺口' }}。请让企业管理员核对源记录并补发缺失事件。
      </p>
      <p v-else-if="status.source === 'rehearsal'" class="p-muted">
        当前使用本机演练账号，仍需单独核验企业登录和事件来源。
      </p>
    </section>
    <section v-if="spaces" class="p-panel p-stack">
      <div class="p-between">
        <h2>空间维护方式 · {{ mode(spaces.mode) }}</h2>
        <Btn
          v-if="can('spaces.mode') && (!pending || pending.proposedByMe)"
          type="primary"
          :why="busy && pendingReason"
          @click="preview"
          >{{ pending ? '重新预览' : '预览切换到' + mode(target) }}</Btn
        >
      </div>
      <p v-if="spaces.mode === 'push'" class="p-muted">
        当前目录有效至 {{ moment(spaces.validUntil) }}。名称和成员由企业维护。
      </p>
      <p v-else class="p-muted">已授权成员可在平台维护空间名称、成员和角色。</p>
      <div v-if="spaces.repairFrom" class="p-actions">
        <span
          >补发号 <code>{{ spaces.repairFrom }}</code> · 从该目录检查点之后核对</span
        >
        <Btn :why="busy && pendingReason" @click="intoClipboard(spaces.repairFrom)">复制补发号</Btn>
      </div>
      <p
        v-if="
          spaces.gap ||
          spaces.items.some((space) => space.gap) ||
          (spaces.mode === 'push' && spaces.validUntil <= now)
        "
        class="p-error"
      >
        目录已过期或缺失。请让企业管理员补发完整目录和交接确认。
      </p>
      <template v-if="pending">
        <div class="p-between">
          <h3>待切换到{{ mode(pending.mode) }} · 第 {{ pending.modeEpoch }} 版</h3>
          <span class="p-badge">{{ pending.ready ? '等待独立复核' : '等待企业补齐资料' }}</span>
        </div>
        <p class="p-muted">预览有效至 {{ moment(pending.expiresAt) }}，需要另一位有权限的人员复核并确认。</p>
        <ul v-if="!pending.ready">
          <li v-for="item in pending.unmatched" :key="String(item)">
            {{ reasons[String(item)] ?? '未匹配的目录记录 · ' + String(item) }}
          </li>
          <li v-for="id in pending.affectedOwners" :key="String(id)">请先为 {{ id }} 指定有效负责人。</li>
        </ul>
        <div v-if="spaces.changes.length" class="p-table">
          <NTable>
            <thead>
              <tr>
                <th>空间</th>
                <th>目录编号</th>
                <th>新增成员</th>
                <th>移除成员</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="change in spaces.changes" :key="change.spaceId">
                <td>{{ change.name }}</td>
                <td>{{ change.externalSpaceId }}</td>
                <td>+{{ change.added }}</td>
                <td>−{{ change.removed }}</td>
                <td>{{ change.state === 'disabled' ? '停用' : '启用' }}</td>
              </tr>
            </tbody>
          </NTable>
        </div>
        <div class="p-actions">
          <Btn
            v-if="can('spaces.mode') && pending.proposedByMe"
            :why="busy && pendingReason"
            @click="finish(false)"
            >撤销预览</Btn
          >
          <Btn
            v-if="can('spaces.mode.review') && !pending.proposedByMe"
            type="primary"
            :why="reviewReason"
            @click="finish(true)"
            >复核并切换</Btn
          >
        </div>
      </template>
      <p v-else class="p-muted">没有待复核的切换申请。</p>
    </section>
  </div>
</template>

<style scoped>
dl,
dd {
  margin: 0;
}
dt {
  color: var(--soft);
  font-size: 13px;
}
dd {
  margin-top: 5px;
  font-weight: 550;
}
li {
  margin-block: 5px;
  overflow-wrap: anywhere;
}
</style>
