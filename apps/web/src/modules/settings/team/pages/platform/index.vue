<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NInput, NTable } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, ref } from 'vue'
import { Plus, UsersRound } from '@lucide/vue'
import { can, principal, switchSpace } from '../../../../../utils/request/platform.ts'
import { go, leave } from '../../../../../router/navigation.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import {
  pendingReason,
  protectChanges,
  submissionRejected,
  useSubmission,
} from '../../../../management/governance/public.ts'
import { listSpaces, listPeople, listCandidates, changeSpace } from '../../client.ts'

type SpacePage = Awaited<ReturnType<typeof listSpaces>>
type Space = SpacePage['items'][number]
type Action = keyof typeof changeSpace
const { run, error, success, busy } = useOperation()
const submit = useSubmission()
const directory = ref<SpacePage>()
const selected = ref<Space>()
const people = ref<Awaited<ReturnType<typeof listPeople>>>()
const options = ref<Awaited<ReturnType<typeof listCandidates>>>()
const action = ref<Action>()
const title = ref('')
const member = ref('')
const role = ref('member')
const roles: Record<string, string> = {
  owner: '负责人',
  manager: '管理员',
  developer: '开发者',
  member: '成员',
}
const labels = {
  create: '新建空间',
  add: '添加成员',
  role: '调整角色',
  rename: '修改名称',
  transfer: '交接负责人',
  appoint: '指定负责人',
  remove: '移除成员',
}
const manual = computed(() => directory.value?.mode === 'manual')
const owner = computed(() => principal.value?.actor === selected.value?.owner)
const locked = computed(() => (busy.value && pendingReason) || (action.value && '请先保存或取消当前修改。'))
const readOnly = computed(
  () =>
    selected.value?.state === 'disabled' ||
    !!selected.value?.gap ||
    (!manual.value && (!!directory.value?.gap || (directory.value?.validUntil ?? 0) <= Date.now())),
)
const canAdd = computed(
  () =>
    can('spaces.add') &&
    manual.value &&
    !readOnly.value &&
    (selected.value?.state !== 'unclaimed' || can('spaces.appoint')),
)
const incomplete = computed(() =>
  (action.value === 'create' || action.value === 'rename') && !title.value.trim()
    ? '请先填写空间名称。'
    : action.value !== 'rename' && !member.value
      ? '请先选择一位在职成员。'
      : false,
)
const initial = ref({ title: '', member: '', role: 'member' })
const awaitingReceipt = ref(false)
protectChanges(
  () =>
    !!action.value &&
    (awaitingReceipt.value ||
      title.value !== initial.value.title ||
      member.value !== initial.value.member ||
      role.value !== initial.value.role),
)

async function select(row: Space) {
  selected.value = row
  people.value = undefined
  if (can('spaces.members')) people.value = await listPeople(row.spaceId)
}
async function load(after?: string, id?: string) {
  const page = await listSpaces(after)
  if (after) page.items = [...(directory.value?.items ?? []), ...page.items]
  directory.value = page
  if (after) return
  const row =
    page.items.find((item) => item.spaceId === (id ?? selected.value?.spaceId ?? principal.value?.space)) ??
    page.items[0]
  if (row) await select(row)
  else {
    selected.value = undefined
    people.value = undefined
  }
}
async function morePeople() {
  if (!selected.value || !people.value?.next) return
  const page = await listPeople(selected.value.spaceId, people.value.next)
  people.value = { items: [...people.value.items, ...page.items], next: page.next }
}
async function moreOptions() {
  const page = await listCandidates(options.value?.next)
  options.value = { items: [...(options.value?.items ?? []), ...page.items], next: page.next }
}
function edit(kind: Action, actor = '', previous = 'member') {
  void run(async () => {
    member.value = actor
    role.value = previous
    title.value = kind === 'rename' ? (selected.value?.name ?? '') : ''
    options.value = undefined
    initial.value = { title: title.value, member: actor, role: previous }
    awaitingReceipt.value = false
    action.value = kind
    if ((kind === 'add' || kind === 'create') && can('spaces.candidates')) await moreOptions()
  })
}
function save() {
  const kind = action.value
  if (!kind || incomplete.value) return undefined
  const row = selected.value
  const fields =
    kind === 'create'
      ? { name: title.value.trim(), owner: member.value }
      : {
          spaceId: row?.spaceId,
          expectedRevision: row?.revision,
          ...(kind === 'rename' ? { name: title.value.trim() } : { actor: member.value }),
          ...(kind === 'role' ? { role: role.value } : {}),
        }
  return run(async () => {
    awaitingReceipt.value = true
    const result = await submit(changeSpace[kind], fields).catch((cause) => {
      awaitingReceipt.value = !submissionRejected(cause)
      throw cause
    })
    awaitingReceipt.value = false
    action.value = undefined
    if (
      kind === 'remove' &&
      member.value === principal.value?.actor &&
      row?.spaceId === principal.value?.space
    )
      await switchSpace(null)
    else await load(undefined, result.spaceId)
  }, '空间变更已保存。')
}
onMounted(() => run(() => load()))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>业务空间</h1>
        <p>按业务范围管理成员和负责人。切换空间后，资源和任务会随之改变。</p>
      </div>
      <div class="p-row">
        <Btn :why="locked" @click="run(() => load())">刷新</Btn>
        <Btn v-if="can('spaces.create') && manual" type="primary" :why="locked" @click="edit('create')"
          ><Plus :size="16" />新建空间</Btn
        >
      </div>
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <p v-if="success" role="status" class="p-success">{{ success }}</p>
    <div v-if="directory && !manual" class="p-row">
      <span class="p-badge">企业推送</span>
      <span>名称和成员由企业目录维护，本地只管理角色与负责人。</span>
      <Btn
        v-if="can('integration.status') || can('spaces.mode.review')"
        :why="locked"
        @click="go('integration')"
        >接入状态</Btn
      >
    </div>
    <form v-if="action" class="p-panel p-stack" @submit.prevent="save">
      <h2>{{ labels[action] }} · {{ action === 'create' ? '手工维护' : selected?.name }}</h2>
      <div class="p-form">
        <label v-if="action === 'create' || action === 'rename'" class="p-field"
          >空间名称<NInput v-model:value="title" maxlength="120" :input-props="{ required: true }"
        /></label>
        <label v-if="action === 'create' || action === 'add'" class="p-field">
          {{ action === 'create' ? '初始负责人' : '在职成员' }}
          <BaseSelect
            v-if="options"
            v-model:value="member"
            required
            :options="[
              { value: '', label: '选择企业成员' },
              ...options.items.map((item) => ({ value: item.actor, label: item.actor })),
            ]"
          />
          <TrimInput
            v-else
            v-model="member"
            placeholder="输入企业成员编号"
            :input-props="{ required: true }"
          />
        </label>
        <p v-else-if="member">成员 · {{ member }}</p>
        <label v-if="action === 'role'" class="p-field"
          >新角色
          <BaseSelect
            v-model:value="role"
            :options="[
              { value: 'member', label: '成员' },
              { value: 'developer', label: '开发者' },
              ...(owner ? [{ value: 'manager', label: '管理员' }] : []),
            ]"
          />
        </label>
      </div>
      <p v-if="action === 'remove'" class="p-error">
        移除后，该成员会立即失去空间访问权。{{
          member === selected?.owner ? '空间将暂停使用，直到指定新负责人。' : ''
        }}
      </p>
      <p v-if="action === 'transfer'" class="p-muted">交接后，你将转为普通成员。</p>
      <div class="p-actions">
        <Btn v-if="options?.next" :why="busy && pendingReason" @click="run(moreOptions)">更多成员</Btn>
        <Btn :why="busy && pendingReason" @click="action = undefined">取消</Btn>
        <Btn
          attr-type="submit"
          :type="action === 'remove' ? 'error' : 'primary'"
          :why="(busy && pendingReason) || incomplete"
          >确认{{ labels[action] }}</Btn
        >
      </div>
    </form>
    <div class="spaces">
      <nav class="p-stack" aria-label="空间列表">
        <Btn
          text
          v-for="item in directory?.items"
          :key="item.spaceId"
          class="space"
          :aria-pressed="item.spaceId === selected?.spaceId"
          :why="locked"
          @click="run(() => select(item))"
        >
          <UsersRound :size="17" /><strong>{{ item.name }}</strong>
          <span v-if="item.spaceId === principal?.space" class="p-badge">当前</span>
          <span v-else-if="item.state === 'unclaimed'" class="p-muted">待认领</span>
        </Btn>
        <Btn v-if="directory?.next" :why="locked" @click="run(() => load(directory?.next))">更多空间</Btn>
      </nav>
      <section v-if="selected" class="p-panel p-stack">
        <div class="p-between">
          <div>
            <h2>{{ selected.name }}</h2>
            <p class="p-muted">负责人 · {{ selected.owner ?? '待指定' }}</p>
          </div>
          <Btn
            v-if="selected.isMember === 1 && selected.spaceId !== principal?.space"
            :why="locked"
            @click="leave() && run(() => switchSpace(selected!.spaceId))"
            >切换到此空间</Btn
          >
        </div>
        <p v-if="readOnly" class="p-error">
          空间已停用或企业数据不完整。请联系企业管理员恢复同步，再修改权限。
        </p>
        <p v-else-if="selected.state === 'unclaimed'" class="p-muted">
          负责人已离开。请指定一位在职成员，恢复空间使用。
        </p>
        <div class="p-row">
          <Btn v-if="canAdd" type="primary" :why="locked" @click="edit('add')">添加成员</Btn>
          <Btn
            v-if="manual && can('spaces.rename') && !readOnly && selected.state === 'active'"
            :why="locked"
            @click="edit('rename')"
            >修改名称</Btn
          >
        </div>
        <div v-if="people?.items.length" class="p-table">
          <NTable>
            <thead>
              <tr>
                <th>成员</th>
                <th>角色</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in people.items" :key="item.actor">
                <td>{{ item.actor }} {{ item.actor === principal?.actor ? '（我）' : '' }}</td>
                <td>{{ roles[item.role] }}</td>
                <td>
                  <div v-if="!readOnly" class="p-row">
                    <template v-if="item.actor !== principal?.actor && item.role !== 'owner'">
                      <Btn
                        v-if="
                          can('spaces.role') &&
                          selected.state === 'active' &&
                          (owner || item.role !== 'manager')
                        "
                        :why="locked"
                        @click="edit('role', item.actor, item.role)"
                        >调整角色</Btn
                      >
                      <Btn
                        v-if="can('spaces.transfer') && owner"
                        :why="locked"
                        @click="edit('transfer', item.actor)"
                        >交接</Btn
                      >
                      <Btn
                        v-if="can('spaces.appoint') && selected.state === 'unclaimed'"
                        :why="locked"
                        @click="edit('appoint', item.actor)"
                        >指定负责人</Btn
                      >
                    </template>
                    <Btn
                      v-if="manual && can('spaces.remove')"
                      type="error"
                      ghost
                      :why="locked"
                      @click="edit('remove', item.actor)"
                      >移除</Btn
                    >
                  </div>
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
        <p v-else-if="people" class="p-muted">暂无在职成员。</p>
        <Btn v-if="people?.next" :why="locked" @click="run(morePeople)">更多成员</Btn>
      </section>
      <p v-else-if="directory" class="p-muted">当前没有可见空间。请联系业务负责人加入空间。</p>
    </div>
  </div>
</template>

<style scoped>
.spaces {
  display: grid;
  grid-template-columns: minmax(180px, 25%) minmax(0, 1fr);
  align-items: start;
  gap: 24px;
}
:deep(.space) {
  white-space: normal;
  display: flex;
  gap: 10px;
  align-items: center;
  width: 100%;
  padding: 12px;
  border-radius: 10px;
  text-align: left;
  overflow-wrap: anywhere;
}
.space strong {
  flex: 1;
  font-weight: 550;
}
:deep(.space[aria-pressed='true']) {
  background: var(--lav);
  color: var(--accent);
}
@media (max-width: 800px) {
  .spaces {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
