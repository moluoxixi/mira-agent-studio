import { computed, ref, watch, onScopeDispose, type Ref } from 'vue'
import type {
  Skill,
  SkillDraft,
  SkillDraftSummary,
  SkillDocument,
  SkillVersion,
} from '@mira/contracts/skills'
import { exportSkill, importSkill } from '@mira/domain/skill'
import { missingSkillFiles } from '@mira/domain/skill-links'
import { skillFilesIssue } from '@mira/domain/skill-files'
import { ui, attempt, toast } from '../../../../composables/useUi'
import { team, state } from '../../../../composables/useSession'
import { useLatest } from '../../../../composables/useLatest'
import { draftRequest } from '../client'
import { identical } from '../documentBytes'

type EditorOptions = {
  skill?: Skill
  edit: boolean
  selected: Ref<SkillVersion | undefined>
  files: Ref<SkillDocument[]>
  blocked: Ref<string>
  resume?: SkillDraft
}
export function useSkillAuthor({ skill, edit, selected, files, blocked, resume }: EditorOptions) {
  const session = useLatest(() => [team.value.id, state.value.me.id].join('/'))
  const name = ref(skill?.name || ''),
    slug = ref(skill?.slug || '')
  const description = ref(''),
    content = ref(''),
    raw = ref<string>()
  const draft = ref<SkillDraftSummary>(),
    receipt = ref(''),
    revision = ref(0)
  const invalid = ref<string>(),
    rawIssue = ref('')
  const publishedFiles = ref<SkillDocument[]>([])
  const loaded = ref(false)
  const source = computed(
    () =>
      invalid.value ??
      exportSkill(
        { slug: slug.value },
        { description: description.value, content: content.value, manifest: raw.value },
      ),
  )
  const snapshot = () => ({ name: name.value, slug: slug.value, manifest: source.value, files: files.value })
  const saved = ref(snapshot())
  const dirty = computed(() => {
    const old = saved.value
    return (
      edit &&
      loaded.value &&
      (name.value !== old.name ||
        slug.value !== old.slug ||
        source.value !== old.manifest ||
        files.value.length !== old.files.length ||
        files.value.some((f, i) => !identical(f, old.files[i])))
    )
  })
  const changes = computed(() => {
    const before = publishedFiles.value
    const summary: string[] = []
    const original = selected.value
    if (!original || exportSkill({ slug: skill?.slug || '' }, original) !== source.value)
      summary.push((original ? '修改' : '新增') + ' SKILL.md')
    for (const f of files.value) {
      const previous = before.find((x) => x.name === f.name)
      if (!previous) summary.push('新增 ' + f.name)
      else if (!identical(f, previous)) summary.push('修改 ' + f.name)
    }
    for (const f of before) if (!files.value.some((x) => x.name === f.name)) summary.push('移除 ' + f.name)
    return summary
  })
  const missing = computed(() => missingSkillFiles(content.value, files.value))
  const stale = computed(() => !!draft.value?.source && draft.value.base !== selected.value?.v)
  function clearInvalid() {
    invalid.value = undefined
    rawIssue.value = ''
  }
  function readSource(text: string) {
    if (!edit) return
    try {
      const data = importSkill(text)
      if (skill && data.slug !== skill.slug) throw Error('已发布标识不可更改，请将 name 改回 ' + skill.slug)
      slug.value = data.slug
      description.value = data.description
      content.value = data.content
      raw.value = text
      clearInvalid()
    } catch (error) {
      invalid.value = text
      rawIssue.value = error instanceof Error ? error.message : '请检查 SKILL.md 文件格式'
    }
  }
  function restore(v?: SkillVersion) {
    if (skill && !v) {
      loaded.value = false
      description.value = ''
      content.value = ''
      raw.value = undefined
      clearInvalid()
      return
    }
    clearInvalid()
    name.value = skill?.name || ''
    slug.value = skill?.slug || ''
    description.value = v?.description || ''
    content.value = v?.content || ''
    raw.value = v?.manifest
    receipt.value = ''
    publishedFiles.value = files.value
    if (edit && resume && resume.source === skill?.id) {
      draft.value = resume
      name.value = resume.name
      slug.value = resume.slug
      readSource(resume.manifest)
      files.value = resume.files
    }
    saved.value = snapshot()
    loaded.value = true
  }
  // The document loader resolves metadata and complete attachments in one Vue tick.
  watch(selected, restore, { immediate: true, flush: 'sync' })
  watch([name, slug, description, content, files, invalid, raw], () => revision.value++, { flush: 'sync' })
  function undo() {
    if (!edit) return
    const last = saved.value
    name.value = last.name
    slug.value = last.slug
    files.value = last.files
    if (!draft.value) {
      const v = selected.value
      description.value = v?.description || ''
      content.value = v?.content || ''
      raw.value = v?.manifest
      clearInvalid()
    } else readSource(last.manifest)
    receipt.value = ''
  }
  const newSlug = () => slug.value || 'skill-' + crypto.randomUUID().slice(0, 8)
  const draftWhy = computed(() => {
    if (blocked.value) return blocked.value
    if (ui.pending) return '请等待当前操作完成'
    if (!name.value.trim()) return '请先填写技能名称'
    if (stale.value) return '原技能已有新版本，请先核对差异'
    if (!dirty.value) return '编辑文件后可保存个人草稿'
    if (slug.value && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug.value)) return '请填写有效的英文标识'
    return skillFilesIssue(files.value)
  })
  async function storeDraft() {
    if (!edit || draftWhy.value) return false
    const current = session.begin()
    if (!slug.value) slug.value = newSlug()
    const data = snapshot()
    const result = await attempt(() =>
      draftRequest({
        op: 'save',
        id: draft.value?.id,
        at: draft.value?.at,
        source: skill?.id,
        base: selected.value?.v,
        ...data,
      }),
    )
    if (!current() || !result?.summary) return false
    draft.value = result.summary
    saved.value = data
    toast('已保存个人草稿，Agent 暂不可用')
    return true
  }
  function baseOnCurrent() {
    if (!stale.value || !selected.value || !skill) return
    // Fork instead of mutating the other version's working copy.
    draft.value = undefined
    saved.value = {
      name: skill.name,
      slug: skill.slug,
      manifest: exportSkill(skill, selected.value),
      files: publishedFiles.value,
    }
  }
  onScopeDispose(() => session.cancel())
  return {
    name,
    slug,
    description,
    content,
    raw,
    rawIssue,
    source,
    draft,
    receipt,
    revision,
    dirty,
    changes,
    missing,
    stale,
    clearInvalid,
    readSource,
    undo,
    newSlug,
    draftWhy,
    storeDraft,
    baseOnCurrent,
  }
}
