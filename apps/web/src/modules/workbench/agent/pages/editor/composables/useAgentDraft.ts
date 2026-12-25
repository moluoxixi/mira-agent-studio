import { operations, requestState } from '../../../api'
import { computed, reactive, ref, onBeforeUnmount, watch, watchEffect } from 'vue'
import { emptyConfig, same, type Agent, type State, isEditor } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import { current, active, go } from '../../../../../../router/navigation'
import { team, state } from '../../../../../../composables/useSession'
import { clone } from '../../../../../../utils/clone'
import { act, refresh } from '../../../../../../composables/useWorkspace'
import { ui, toast, attempt } from '../../../../../../composables/useUi'
import { skillBindingIssue } from '../../../../../resources/skills/public'
export function useAgentDraft() {
  const blank: AgentConfig = { ...emptyConfig(team.value.defaultModel), delivery: 'stream' }
  const config = reactive<AgentConfig>(clone(active.value?.draft || ui.copy || blank))
  const original = ref(clone(active.value?.draft || blank))
  ui.copy = null
  const saving = ref(false)
  let mounted = true
  const belongsHere = () => {
    const path = current.value
    const teamId = team.value.id
    const user = state.value.me.id
    return () => mounted && current.value === path && team.value.id === teamId && state.value.me.id === user
  }
  const bindIssue = computed(() => skillBindingIssue(config, active.value?.id))
  const disabled = computed(() =>
    !config.name.trim()
      ? '请填写 Agent 名称后保存'
      : saving.value
        ? '正在保存，请稍候'
        : ui.dirty
          ? bindIssue.value
          : '',
  )
  const rev = ref(active.value?.rev)
  const conflict = ref<{ latest?: Agent }>()
  function replaceConfig(draft: AgentConfig) {
    for (const key of [
      'library',
      'soul',
      'delivery',
      'requireLookup',
      'links',
      'execution',
      'environment',
      'approve',
    ] as const)
      if (!(key in draft)) delete config[key]
    Object.assign(config, clone(draft))
    original.value = clone(draft)
  }
  watchEffect(() => {
    ui.dirty = !same(config, original.value)
  })
  onBeforeUnmount(() => {
    mounted = false
    ui.dirty = false
  })
  watch(
    () => active.value?.rev,
    (n) => {
      if (!n || n === rev.value || !active.value || ui.dirty || saving.value) return
      replaceConfig(active.value.draft)
      rev.value = n
    },
  )
  async function compareLatest(isCurrent: () => boolean) {
    const snapshot = await requestState<State>({ team: team.value.id })
    if (!isCurrent()) return
    if (!isEditor(snapshot.role)) throw Error('编辑权限已改变，请联系团队管理员')
    const latest = snapshot.team.agents.find((a) => a.id === active.value?.id)
    if (latest && latest.rev === rev.value) throw Error('绑定的模型或资源已变化，请核对后重新选择')
    conflict.value = { latest }
  }
  async function useLatest() {
    if (!confirm('放弃当前页面还没有保存的修改，载入团队中的草稿？')) return
    await attempt(async () => {
      const isCurrent = belongsHere()
      await refresh()
      if (!isCurrent()) return
      if (!active.value) go('agents', true)
      else ui.editorKey++
    })
  }
  async function saveCopy() {
    const isCurrent = belongsHere()
    const id = await act(
      { op: operations.save, config: { ...clone(config), name: config.name.trim().slice(0, 32) + ' 副本' } },
      '已另存为新草稿，原 Agent 未变更',
    )
    if (!id || !isCurrent()) return
    ui.editorKey++
    go('edit/' + id, true)
  }
  async function save(notify = true): Promise<Agent | undefined> {
    if (disabled.value) {
      toast(disabled.value, true)
      return
    }
    if (!ui.dirty && active.value) {
      if (notify) toast('已保存最新草稿')
      return active.value
    }
    saving.value = true
    try {
      const isCurrent = belongsHere()
      const creating = !active.value
      const expected = (rev.value || 0) + 1
      const snapshot = clone(config)
      const id = await act(
        { op: operations.save, id: active.value?.id, rev: rev.value, config: snapshot },
        undefined,
        creating ? undefined : () => compareLatest(isCurrent),
      )
      if (!id || !isCurrent()) return
      const agent = team.value.agents.find((a) => a.id === id)
      if (!agent) return
      if (creating) {
        const path = 'edit/' + id + '/' + team.value.id
        history.replaceState(null, '', '#' + path)
        current.value = path
      }
      // Refresh can race another editor. Never advance the revision to an
      // unseen draft or publish a snapshot that no longer matches the fields.
      if (agent.rev !== expected) {
        conflict.value = { latest: agent }
        return
      }
      rev.value = agent.rev
      if (!same(snapshot, config)) {
        original.value = clone(agent.draft)
        toast('上一份草稿已保存。页面还有新修改，请再次保存后继续。')
        return
      }
      replaceConfig(agent.draft)
      if (notify) toast('草稿已保存')
      return agent
    } finally {
      saving.value = false
    }
  }
  return { config, disabled, bindIssue, save, conflict, useLatest, saveCopy }
}
