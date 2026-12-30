<script setup lang="ts">
import { NInput, NTable } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import { computed, onMounted, ref } from 'vue'
import { RefreshCw, ShieldCheck } from '@lucide/vue'
import { current } from '../../../../../router/navigation'
import { can } from '../../../../../utils/request/platform'
import { useExpiration, useResourceAction } from '../../../../resources/authoring/public'
import { ResourceNotice } from '../../../../resources/authoring/ui'
import SuiteMatrix from '../../components/SuiteMatrix/index.vue'
import {
  bindEnvironment,
  checkEnvironment,
  environmentCatalog,
  inspectEnvironment,
  publishEnvironment,
  resourceStates,
  saveEnvironment,
  type Inventory,
} from '../../client'
import {
  checkSuite,
  checkpointLabel,
  engines,
  providers,
  publishReason,
  suiteChange,
  suiteReason,
  type Binding,
  type Catalog,
  type Suite,
} from '../../suite'

const [, linkedSuite, linkedRevision] = current.value.split('/')
const catalog = ref<Catalog>()
const inventory = ref<Inventory>()
const draft = ref<Suite>()
const name = ref('')
const original = computed(() => catalog.value?.suites.find((s) => s.suiteId === draft.value?.suiteId))
const linkedBinding = computed(() =>
  catalog.value?.bindings.some((b) => b.suiteId === linkedSuite && b.revision === Number(linkedRevision)),
)
const withdrawCurrent = computed(
  () => can('runtime.withdraw') && (original.value?.published || original.value?.evidence === 'expired'),
)
const expired = useExpiration(() => [original.value?.expiresAt])
const stale = computed(
  () =>
    !!original.value?.expiresAt &&
    expired(original.value.expiresAt) &&
    original.value.recheck !== 'create' &&
    '检查已过期，请刷新目录并重新演练',
)
const changed = computed(
  () =>
    !!draft.value &&
    !!original.value &&
    JSON.stringify(suiteChange(draft.value)) !== JSON.stringify(suiteChange(original.value)),
)
const op = useResourceAction(() => changed.value || !!name.value.trim())
const clean = computed(() => op.reason || (changed.value && '请先保存或还原配置'))
const pendingName = computed(() => !!name.value.trim() && '请先绑定环境或清空环境标识')
const invalidName = computed(() =>
  !/^[-_a-zA-Z0-9]{1,96}$/.test(name.value.trim())
    ? '请填写不超过 96 位的字母、数字、横线或下划线'
    : catalog.value?.bindings.some((b) => b.environmentId === name.value.trim())
      ? '此名称已使用，请更换环境标识'
      : false,
)
function select(suite: Suite) {
  if (!op.discard()) return
  draft.value = { ...suite }
  name.value = ''
}
async function read() {
  if (can('runtime.catalog')) {
    const value = await environmentCatalog()
    const active =
      value.suites.find((s) => s.suiteId === (draft.value?.suiteId ?? linkedSuite)) ?? value.suites[0]
    catalog.value = value
    draft.value = { ...active }
    name.value = ''
  }
  if (can('runtime.inspect')) inventory.value = await inspectEnvironment()
}
function refresh() {
  if (!op.discard()) return
  catalog.value = undefined
  inventory.value = undefined
  return op.run(read)
}
function configure() {
  if (!draft.value || checkSuite(draft.value)) return
  const copy = { ...draft.value }
  return op.submit(async (command) => {
    await saveEnvironment(command, copy)
    await read()
  }, '配置已保存。请核对新修订的验证状态。')
}
function recheck(s: Suite) {
  const first = s.recheck === 'create'
  if (
    !window.confirm(
      first
        ? '这会在独立工作区运行一次合成任务，保存后销毁实例。演练占用本地预算，确认开始吗？'
        : '这会在另一节点恢复刚才保存的工作区，核对原生线程后销毁实例。确认继续演练吗？',
    )
  )
    return
  const target = { ...s }
  return op.submit(
    async (command) => {
      await checkEnvironment(command, target)
      await read()
    },
    first
      ? '已提交保存与销毁演练。节点完成后请刷新，再发起跨节点恢复。'
      : '已提交恢复演练。请等待另一节点收尾，再刷新核对结果。',
  )
}
function publish(s: Pick<Suite, 'suiteId' | 'revision' | 'sequence' | 'checkNo'>, value: boolean) {
  const pin = { suiteId: s.suiteId, revision: s.revision, sequence: s.sequence, checkNo: s.checkNo }
  if (
    value &&
    pin.sequence &&
    !window.confirm('确认重发此修订吗？此前的环境和任务仍然停用，需要使用新标识重新绑定。')
  )
    return
  if (
    !value &&
    !window.confirm('撤回 ' + pin.suiteId + ' 修订 ' + pin.revision + ' 后，关联环境将不可使用。确认撤回吗？')
  )
    return
  return op.submit(
    async (command) => {
      await publishEnvironment(command, pin, value)
      await read()
    },
    value ? '已发布演练修订' : '已撤回该修订',
  )
}
function bind() {
  if (!draft.value || invalidName.value) return
  const copy = { ...draft.value },
    id = name.value.trim()
  return op.submit(async (command) => {
    await bindEnvironment(command, copy, id)
    await read()
  }, '已绑定到当前空间')
}
function groups(binding: Pick<Binding, 'suiteId' | 'revision'>) {
  return (
    catalog.value?.bindings.filter((b) => b.suiteId === binding.suiteId && b.revision === binding.revision) ??
    []
  ).length
}
const time = (ms: number | null) => (ms ? new Date(ms).toLocaleString('zh-CN') : '—')
onMounted(refresh)
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>运行环境</h1>
        <p>保存组合参数，核对验证结果，再发布并绑定到当前空间。</p>
      </div>
      <Btn :why="op.reason" @click="refresh"><RefreshCw :size="15" aria-hidden="true" />刷新</Btn>
    </header>
    <ResourceNotice :op="op" />
    <p v-if="!can('runtime.catalog') && !can('runtime.inspect')" class="p-muted">
      请联系管理员开通环境目录查看权限，以核对当前修订。
    </p>
    <SuiteMatrix
      v-if="catalog && draft"
      :catalog="catalog"
      :selected="draft.suiteId"
      :why="op.reason"
      @select="select"
    />
    <section v-if="catalog && draft && original" class="p-stack p-panel">
      <div class="p-row p-between">
        <h2>{{ draft.suiteId }} · {{ providers[draft.provider] }} · {{ engines[draft.engine] }}</h2>
        <span class="p-muted">{{ draft.revision ? '当前修订 ' + draft.revision : '首次配置' }}</span>
      </div>
      <p
        v-if="draft.suiteId === linkedSuite && draft.revision !== Number(linkedRevision)"
        class="p-muted"
        role="status"
      >
        目录中选择的是 {{ linkedSuite }} 修订 {{ linkedRevision }}。这里展示当前配置。{{
          linkedBinding ? '原修订请在下方已绑定环境中核对。' : '当前空间没有该修订的可见绑定。'
        }}
      </p>
      <form v-if="can('runtime.configure')" class="p-stack" @submit.prevent="configure">
        <div class="p-form">
          <label class="p-field"
            >运行时限（秒）<BaseNumber
              v-model="draft.timeoutSeconds"
              required
              :min="draft.provider === 'fast' ? 60 : 2"
              :max="86400"
              :readonly="!!op.reason"
          /></label>
          <label class="p-field"
            >保存预留（秒）<BaseNumber
              v-model="draft.saveReserveSeconds"
              required
              :min="1"
              :max="draft.timeoutSeconds - 1"
              :readonly="!!op.reason"
          /></label>
          <label v-if="draft.provider === 'aliyun'" class="p-field"
            >空闲保留（秒）<BaseNumber
              v-model="draft.idleDestroySeconds"
              required
              :min="0"
              :max="86400"
              :readonly="!!op.reason"
          /></label>
          <div v-else class="p-field"><span>回收方式</span><strong>结束立即销毁</strong></div>
        </div>
        <div class="p-row p-between">
          <span v-if="checkSuite(draft)" class="p-error" role="alert">{{ checkSuite(draft) }}</span>
          <span v-else class="p-muted"
            >最迟运行至第 {{ draft.timeoutSeconds - draft.saveReserveSeconds }} 秒，余下时间保存工作区。</span
          >
          <div class="p-row">
            <Btn v-if="changed" :why="op.reason" @click="draft = { ...original }">还原配置</Btn>
            <Btn type="primary" attr-type="submit" :why="op.reason || pendingName || checkSuite(draft)">{{
              draft.revision ? '保存为新修订' : '保存配置'
            }}</Btn>
          </div>
        </div>
      </form>
      <div class="p-row p-between">
        <span class="p-row"
          ><ShieldCheck aria-hidden="true" :size="17" />{{
            suiteReason(original, catalog.rehearsal) || '已获准在本地演练安装中使用。'
          }}</span
        >
        <span v-if="original.checkNo" class="p-muted"
          >检查 {{ original.checkNo }} · 发布记录 {{ original.sequence }} · 有效至
          {{ time(original.expiresAt ?? null) }}</span
        >
        <Btn
          v-if="
            can('runtime.check') &&
            (original.recheck === 'create' ||
              original.recheck === 'restore' ||
              original.recheck === 'running')
          "
          :why="
            clean ||
            pendingName ||
            stale ||
            (original.recheck === 'running' && '请等待节点收尾后刷新目录，再进行下一步')
          "
          @click="recheck(original)"
        >
          {{
            original.recheck === 'restore'
              ? '换节点恢复'
              : original.recheck === 'running'
                ? '演练中'
                : '重新检查'
          }}
        </Btn>
        <Btn
          v-if="can('runtime.publish') && !original.published"
          :why="clean || pendingName || stale || publishReason(original, catalog.rehearsal)"
          @click="publish(original, true)"
          >{{ original.sequence ? '重发演练修订' : '发布演练修订' }}</Btn
        >
        <Btn
          v-if="withdrawCurrent"
          type="error"
          ghost
          :why="clean || pendingName"
          @click="publish(original, false)"
          >撤回 {{ original.suiteId }} 修订 {{ original.revision }}</Btn
        >
      </div>
      <p v-if="withdrawCurrent && groups(original)" class="p-muted">
        撤回后，绑定此修订的 {{ groups(original) }} 个环境将一并失效。
      </p>
      <form v-if="can('runtime.bind') && original.canBind" class="binding" @submit.prevent="bind">
        <label class="p-field"
          >环境标识<NInput
            v-model:value="name"
            maxlength="96"
            placeholder="如 sales-check"
            :readonly="!!op.reason"
            :input-props="{ required: true }"
        /></label>
        <Btn attr-type="submit" type="primary" :why="clean || stale || invalidName">绑定到当前空间</Btn>
      </form>
    </section>
    <section v-if="catalog" class="p-panel p-stack">
      <h2>已绑定环境</h2>
      <p v-if="!catalog.bindings.length" class="p-muted">
        发布运行组合后，选择该组合并填写环境标识即可绑定。
      </p>
      <div v-for="item of catalog.bindings" :key="item.environmentId" class="p-row p-between item">
        <span
          ><strong>{{ item.environmentId }}</strong> · {{ item.suiteId }} 修订 {{ item.revision }}</span
        >
        <Btn
          v-if="
            can('runtime.withdraw') &&
            (!withdrawCurrent || original?.suiteId !== item.suiteId || original.revision !== item.revision)
          "
          :why="clean || pendingName"
          :tip="'此修订关联 ' + groups(item) + ' 个环境，撤回后将一并失效'"
          @click="publish(item, false)"
          >撤回 {{ item.suiteId }} 修订 {{ item.revision }}（影响 {{ groups(item) }} 个环境）</Btn
        >
      </div>
    </section>
    <section v-if="inventory" class="p-panel p-stack">
      <h2>最近实例</h2>
      <p v-if="!inventory.resources.length" class="p-muted">当前空间还没有实例申请。</p>
      <div v-else class="p-table">
        <NTable>
          <thead>
            <tr>
              <th>资源</th>
              <th>状态</th>
              <th>持有代次</th>
              <th>最晚释放</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in inventory.resources" :key="r.resourceKey">
              <td>
                <details>
                  <summary>实例 {{ r.resourceKey.slice(-8) }}</summary>
                  <code>{{ r.resourceKey }}</code><br />申请号 {{ r.allocationId }}
                </details>
              </td>
              <td>{{ resourceStates[r.state] }}</td>
              <td>{{ r.ownerEpoch }}</td>
              <td>{{ time(r.holdUntil || r.expiresAt) }}</td>
            </tr>
          </tbody>
        </NTable>
      </div>
      <details :open="inventory.workspaces.some((w) => w.checkpointState === 'gap')">
        <summary>工作区（{{ inventory.workspaces.length }}）</summary>
        <p v-for="w in inventory.workspaces" :key="w.workspaceId" class="item">
          <strong>{{ w.suiteId }} 修订 {{ w.revision }} · 工作区 {{ w.workspaceId.slice(-8) }}</strong>
          <span :class="{ gap: w.checkpointState === 'gap' }">{{
            checkpointLabel(w.checkpointState, w.headVersion)
          }}</span>
          <small class="p-muted">写入代次 {{ w.writerEpoch }} · {{ w.workspaceId }}</small>
        </p>
      </details>
    </section>
  </div>
</template>
<style scoped>
.binding {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: end;
  background: var(--muted);
  padding: 16px;
  border-radius: 12px;
}
.binding label {
  flex: 1;
  min-width: min(240px, 100%);
}
.item {
  padding-top: 12px;
  border-top: 1px solid var(--line);
  overflow-wrap: anywhere;
}
.item :is(span, small) {
  display: block;
  margin-top: 5px;
}
.gap {
  color: var(--red);
}
details {
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
}
</style>
