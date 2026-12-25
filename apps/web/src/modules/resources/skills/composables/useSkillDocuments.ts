import { computed, ref, watch, type ComputedRef } from 'vue'
import type { Skill, SkillDocument, SkillVersion } from '@mira/contracts/skills'
import { state, team } from '../../../../composables/useSession'
import { attempt, ui, close, toast } from '../../../../composables/useUi'
import { refresh } from '../../../../composables/useWorkspace'
import { download as saveFile } from '../../../../utils/files/download'
import { useVisibleCheck } from '../../../../composables/useVisibleCheck'
import { useLatest } from '../../../../composables/useLatest'
import { getSkillFiles } from '../client'
import { identical } from '../documentBytes'

export function useSkillDocuments(
  skill: Skill | undefined,
  version: ComputedRef<SkillVersion | undefined>,
  rights: { downloadable: boolean; edit: boolean; grant: boolean },
) {
  const resolved = ref<SkillVersion>()
  const files = ref<SkillDocument[]>([])
  const saved = ref<SkillDocument[]>([])
  const problem = ref('')
  const loading = ref(false)
  const session = () => [team.value.id, state.value.me.id, skill?.id, version.value?.v].join('/')
  const reads = useLatest(session)
  const downloads = useLatest(session)
  const checks = useLatest(session)
  const accessNote = ref('')
  const writeIssue = ref('')
  const allowExport = ref(rights.downloadable)
  const dialog = ui.payload
  async function checkAccess() {
    const target = version.value
    if (!skill) return true
    if (!target || ui.payload !== dialog) return false
    const current = checks.begin()
    try {
      const { access } = await getSkillFiles(skill.id, target.v, 'access')
      if (!current() || ui.payload !== dialog) return false
      if (!access) throw Error('无法核实权限')
      allowExport.value = rights.downloadable && access.export
      writeIssue.value =
        (rights.edit && !access.edit) || (rights.grant && !access.grant)
          ? '编辑或授权权限已变更，请联系负责人并重新打开 Skill。'
          : ''
      accessNote.value =
        writeIssue.value || (rights.downloadable && !access.export ? '复制导出权限已被收回。' : '')
      return allowExport.value
    } catch (error) {
      if (!current() || ui.payload !== dialog) return false
      if (![401, 403, 404].includes((error as { status?: number })?.status || 0)) {
        accessNote.value = '暂时无法核实权限，当前内容已保留。恢复连接后会自动重试。'
        return false
      }
      reads.cancel()
      downloads.cancel()
      resolved.value = undefined
      files.value = saved.value = []
      allowExport.value = false
      close()
      toast('此版本已不可读，文件已关闭。请核对登录状态和阅读权限。', true)
      await attempt(() => refresh(team.value.id), { background: true })
      return false
    }
  }
  if (skill && version.value) useVisibleCheck(checkAccess)
  const changed = computed(
    () =>
      files.value.length !== saved.value.length || files.value.some((f, i) => !identical(f, saved.value[i])),
  )
  const why = computed(() => (loading.value ? '正在加载当前版本，完成后可继续' : problem.value))
  async function load() {
    const target = version.value
    const current = reads.begin()
    resolved.value = undefined
    problem.value = ''
    files.value = []
    saved.value = []
    loading.value = false
    if (!skill || !target) return
    if (!target.deferred && !target.packageFiles?.length) {
      files.value = saved.value = [...(target.files || [])]
      resolved.value = target
      return
    }
    loading.value = true
    const result = await attempt(() =>
      getSkillFiles(skill.id, target.v, target.deferred ? 'version' : 'read'),
    )
    if (!current()) return
    loading.value = false
    const full = target.deferred ? result?.version : target
    if (
      !full ||
      full.v !== target.v ||
      full.deferred ||
      result?.packageFiles?.length !== (full.packageFiles?.length || 0)
    ) {
      problem.value = '未能读取完整文件，请重新加载此版本或检查阅读权限'
      return
    }
    files.value = saved.value = [...(full.files || []), ...result.packageFiles]
    resolved.value = full
  }
  watch(version, load, { immediate: true, flush: 'sync' })
  async function download() {
    const target = resolved.value
    if (!allowExport.value || !target || !skill || why.value || ui.pending) return
    const current = downloads.begin()
    await attempt(async () => {
      const { packageFiles } = await getSkillFiles(skill.id, target.v, 'export')
      if (!current()) return
      const { packageSkill } = await import('../skillPackage')
      if (!current()) return
      saveFile(
        skill.slug + '-v' + target.v + '.zip',
        new Blob([packageSkill(skill, target, packageFiles)], { type: 'application/zip' }),
      )
    })
  }
  return {
    accessNote,
    writeIssue,
    allowExport,
    checkAccess,
    resolved,
    files,
    changed,
    problem,
    why,
    loading,
    load,
    download,
  }
}
