import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { act } from '../../../../composables/useWorkspace'
import { clone } from '../../../../utils/clone'
import { team, state } from '../../../../composables/useSession'
import { ui } from '../../../../composables/useUi'
import type { Service, Source } from '@mira/contracts/mcp'
import type { ToolDraft, ToolSpec } from '@mira/contracts/authoring'
import { blankSpec, toolIssue } from '@mira/domain/tool-spec'
import { uses } from './useServices'

export function useToolBuilder(
  service: Service | undefined,
  draft: ToolDraft | undefined,
  finish: (ready: boolean, id?: string) => void,
  connection?: Source,
) {
  const original = service || team.value.services.find((s) => s.id === draft?.target?.id)
  const spec = ref(clone(draft?.spec || original?.api?.spec || blankSpec()))
  if (connection?.operation && !original && !draft) {
    spec.value.method = connection.operation.method
    spec.value.path = connection.operation.path
  }
  const initialSpec = JSON.stringify(spec.value)
  const source = ref(original?.source || draft?.source || connection?.id || '')
  const busy = ref(false),
    confirmed = ref(false)
  const revision = original?.api?.version
  const stale = !!draft?.target && revision !== draft.target.version
  const connections = computed(() =>
    state.value.sources.filter((s) => s.operation && (!original || s.id === original.source)),
  )
  const endpoint = computed(() => connections.value.find((s) => s.id === source.value))
  const used = computed(() => (original?.capabilities[0] ? uses(original, original.capabilities[0]) : []))
  const content = computed(() => JSON.stringify({ spec: spec.value, source: source.value }))
  const start = content.value
  watch(
    content,
    (v) => {
      ui.dirty = v !== start
      confirmed.value = false
    },
    { flush: 'sync' },
  )
  onBeforeUnmount(() => {
    ui.dirty = false
  })
  const pending = computed(() =>
    ui.pending ? '正在保存，请稍候' : busy.value ? '正在提取，请等待或停止' : '',
  )
  const issue = computed(() => {
    if (stale) return '原工具已换版，请将草稿另存为新工具或查看最新版本'
    const problem = toolIssue(spec.value)
    if (problem) return problem
    const op = endpoint.value?.operation
    if (!op) return '请先登记并选择业务 HTTP 接口'
    if (!original && team.value.services.some((s) => s.source === source.value))
      return '该连接已有工具，请从工具列表进入对应版本进行编辑'
    if (op.path !== spec.value.path || op.method !== spec.value.method)
      return '接口路径或方法与所选连接不一致'
    if (spec.value.method === 'POST') {
      if (!op.personal) return '写入工具必须使用按人或岗位授权的连接'
      if (spec.value.inputs.some((f) => f.name === 'operationId' || f.field === 'operationId'))
        return '操作编号由系统提供，请移除 operationId 入参'
      if (
        ['operationId', 'status', 'receipt'].some(
          (name) => !spec.value.outputs.some((f) => f.name === name && f.type === 'string' && f.required),
        )
      )
        return '请将 operationId、status、receipt 设为必须返回的文本字段'
    }
    if (!op.personal && (!spec.value.inputs.length || spec.value.inputs.some((f) => f.type === 'boolean')))
      return '公开接口需要明确的查询编号，不能用空查询或布尔值'
    return ''
  })
  function fill(value: ToolSpec) {
    if (
      (JSON.stringify(spec.value) !== initialSpec || draft || original) &&
      !window.confirm('将当前字段替换为所选定义？保存之前，当前生效版本不变。')
    )
      return false
    spec.value = clone(value)
    confirmed.value = false
    return true
  }
  async function submit(ready: boolean) {
    if (pending.value || (ready && (!confirmed.value || issue.value))) return
    const asCopy = stale && !ready
    const result = await act(
      {
        op: ready ? 'service.define' : 'service.draft',
        spec: spec.value,
        source: asCopy ? '' : source.value,
        sourceAt: endpoint.value?.at,
        confirmed: confirmed.value,
        id: asCopy ? undefined : original?.id,
        at: original?.at,
        draft: asCopy ? undefined : draft?.id,
        draftAt: asCopy ? undefined : draft?.at,
      },
      ready
        ? '工具已生成。请从工具详情中单独授权。'
        : asCopy
          ? '已另存新草稿，需选择新连接'
          : '已保存工具草稿',
    )
    if (result) finish(ready, ready ? result : undefined)
  }
  async function discard() {
    if (!draft || pending.value || !window.confirm('将永久删除此草稿，生效中的工具不变。确认删除？')) return
    if (await act({ op: 'service.discard', draft: draft.id, draftAt: draft.at }, '已删除草稿')) finish(false)
  }
  return {
    original,
    spec,
    source,
    busy,
    confirmed,
    stale,
    connections,
    endpoint,
    used,
    pending,
    issue,
    fill,
    submit,
    discard,
  }
}
