<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { Pin, Plus } from '@lucide/vue'
import { requestId } from '../../../../../utils/request/platform.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { ui } from '../../../../../composables/useUi.ts'
import { leave } from '../../../../../router/navigation.ts'
import { staffMemories, type Commit } from '../../client.ts'
import { memoryWarning, type Employee, type Memory } from '../../plan.ts'
const props = defineProps<{
  employee: Employee
  manager: boolean
  personal: boolean
  wait: string
  commit: Commit
}>()
const { run, error, busy } = useOperation()
const scope = ref<'staff' | 'personal'>(props.manager ? 'staff' : 'personal')
const notes = ref<Memory[]>([]),
  editing = ref<Memory>(),
  deleting = ref(false)
const text = ref(''),
  evidence = ref(''),
  pinned = ref(false)
const wait = computed(() => props.wait || (busy.value ? '正在核对记忆范围，完成后可继续' : ''))
const invalid = computed(
  () =>
    wait.value ||
    (deleting.value
      ? !evidence.value.trim() && '请说明删除依据'
      : memoryWarning(
          text.value,
          evidence.value,
          pinned.value,
          notes.value.filter((i) => i.pinned && i.memoryId !== editing.value?.memoryId).length,
        )),
)
function cancel() {
  ui.dirty = false
  editing.value = undefined
}
function show(next: 'staff' | 'personal') {
  if (!leave() || busy.value) return
  cancel()
  scope.value = next
  notes.value = []
  return run(async () => {
    notes.value = await staffMemories(props.employee.staffId, next)
  })
}
function edit(item?: Memory, remove = false) {
  if (!leave()) return
  cancel()
  editing.value = item ?? { text: '', pinned: false, evidence: '', revision: 0, memoryId: requestId() }
  text.value = editing.value.text
  pinned.value = editing.value.pinned
  evidence.value = ''
  deleting.value = remove
}
async function save() {
  if (!editing.value || invalid.value) return
  const del = deleting.value
  const reply = await props.commit(
    del ? 'memories/delete' : 'memories/save',
    {
      staffId: props.employee.staffId,
      memoryId: editing.value.memoryId,
      expectedRevision: editing.value.revision,
      evidence: evidence.value,
      ...(del ? {} : { text: text.value, scope: scope.value, pinned: pinned.value }),
    },
    del ? '记忆已删除。' : '已记录本次人工核实。',
  )
  if (reply) {
    cancel()
    await show(scope.value)
  }
}
onMounted(() => show(scope.value))
</script>
<template>
  <section class="p-stack">
    <div class="p-between">
      <div class="p-row">
        <Btn
          v-if="manager"
          :why="wait"
          class="secondary"
          :aria-pressed="scope === 'staff'"
          @click="show('staff')"
          >岗位记忆</Btn
        >
        <Btn
          v-if="personal"
          :why="wait"
          class="secondary"
          :aria-pressed="scope === 'personal'"
          @click="show('personal')"
          >我的私人记忆</Btn
        >
      </div>
      <Btn
        class="primary"
        :why="wait || (notes.length >= 100 && '本范围已有 100 条记忆，请先删除不再使用的内容')"
        @click="edit()"
        ><Plus />新增记忆</Btn
      >
    </div>
    <p class="p-muted">
      {{
        scope === 'personal'
          ? '仅供本人有效委托使用，岗位交接时不会转给新主管。'
          : '仅供岗位办理使用，主管交接时保留。'
      }}
      每轮最多引用 5 条，最多置顶 3 条。
    </p>
    <p class="p-error" role="alert" v-if="error">{{ error }}</p>
    <section v-if="editing" class="p-stack" @input="ui.dirty = true">
      <h3>{{ deleting ? '删除记忆' : editing.revision ? '修订记忆' : '新增记忆' }}</h3>
      <p v-if="editing.revision" class="p-muted">
        本轮引用了这条记忆的未结事项将转为人工接管。请在事项中核对原任务和已发生的操作。
      </p>
      <template v-if="!deleting">
        <label class="p-field"
          >记忆内容（{{ Array.from(text).length }} / 500）<textarea
            v-model="text"
            rows="4"
            maxlength="1000"
          />
        </label>
        <label class="p-row"><input type="checkbox" v-model="pinned" />置顶</label>
      </template>
      <p v-else>{{ editing.text }}</p>
      <label class="p-field"
        >{{ deleting ? '删除依据' : '核实依据'
        }}<textarea v-model="evidence" maxlength="2000" placeholder="说明已经核对的事实和依据" />
      </label>
      <div class="p-actions">
        <Btn class="secondary" :why="wait" @click="cancel">取消</Btn>
        <Btn :class="deleting ? 'danger' : 'primary'" :why="invalid" @click="save">{{
          deleting ? '确认删除' : '保存记忆'
        }}</Btn>
      </div>
    </section>
    <p v-else-if="!notes.length && !error" class="p-muted">
      {{ busy ? '正在核对…' : '本范围尚未登记记忆。' }}
    </p>
    <article v-for="note in notes" :key="note.memoryId" class="p-stack">
      <p><Pin v-if="note.pinned" aria-label="已置顶" />{{ note.text }}</p>
      <p class="p-muted">依据　{{ note.evidence }}</p>
      <div class="p-row">
        <Btn class="secondary" :why="wait" @click="edit(note)">修订</Btn
        ><Btn class="danger" :why="wait" @click="edit(note, true)">删除</Btn>
      </div>
    </article>
  </section>
</template>
<style scoped>
[aria-pressed='true'] {
  background: var(--lav);
  color: var(--accent);
}
article {
  border-top: 1px solid var(--line);
  padding-top: 15px;
}
article p {
  white-space: pre-wrap;
}
article svg {
  color: var(--purple);
  margin-right: 6px;
}
</style>
