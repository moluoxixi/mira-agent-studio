<script setup lang="ts">
import { ref, computed, watch, onScopeDispose } from 'vue'
import { Download, ArrowLeft, History, Upload, Sparkles, Undo2, CloudCheck, ShieldCheck } from '@lucide/vue'
import { last } from '@mira/domain/types'
import type { Skill } from '@mira/contracts/skills'
import { exportSkill } from '@mira/domain/skill'
import { ui, close, toast } from '../../../../../composables/useUi'
import { team } from '../../../../../composables/useSession'
import { act } from '../../../../../composables/useWorkspace'
import { dateTime } from '../../../../../utils/time'
import { useSkillAuthor } from '../../composables/useSkillAuthor'
import { useSkillAudience } from '../../composables/useSkillAudience'
import { useSkillDocuments } from '../../composables/useSkillDocuments'
import type { SkillDocument } from '@mira/contracts/skills'
import { splitSkillFiles } from '@mira/domain/skill-files'
import { canSkill, scopeLabel, skillTargets } from '../../skillAccess'
import { fileIssue, type SkillImport } from '../../skillDocuments'
import SkillAudience from '../SkillAudience/index.vue'
import SkillVersions from '../SkillVersions/index.vue'
import SkillFiles from '../SkillFiles/index.vue'
import SkillComposer from '../SkillComposer/index.vue'
import type { SkillProposal } from '@mira/contracts/authoring'
import SkillImports from '../SkillImports/index.vue'
import Modal from '../../../../../components/Modal/index.vue'
const props = ui.payload || {}
const skill: Skill | undefined = team.value.skills.find((s) => s.id === props.id)
const edit = !props.read && (!skill || canSkill(skill, 'edit'))
const grant = !props.read && (!skill || canSkill(skill, 'grant'))
const readable = !skill || canSkill(skill, 'read')
const downloadable = !!skill && canSkill(skill, 'export')
const managing = edit || grant
const version = ref(skill ? last(skill.versions).v : 0),
  requested = computed(() => (readable ? skill?.versions.find((x) => x.v === version.value) : undefined))
const audience = useSkillAudience(skill, props)
const {
  ownerName,
  agentIds,
  employeeIds,
  mode,
  byAgent,
  byEmployee,
  access,
  scopeChanged,
  grantChanges,
  accessChanged,
  bindings,
} = audience
const confirming = ref(false)
const {
  accessNote,
  writeIssue,
  allowExport,
  checkAccess,
  resolved: selected,
  files,
  changed,
  load,
  loading,
  problem,
  why: fileProblem,
  download,
} = useSkillDocuments(skill, requested, { downloadable, edit, grant })
const {
  name,
  slug,
  description,
  content,
  raw,
  rawIssue,
  source: manifest,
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
} = useSkillAuthor({
  skill,
  selected,
  files,
  edit,
  blocked: computed(() => writeIssue.value || fileProblem.value),
  resume: props.draft,
})
const attachments = computed(() => (readable ? files.value : []))
const tool = ref<'ai' | 'import' | 'publish' | 'versions' | 'quit' | 'undo' | 'compare' | ''>(
  props.ai ? 'ai' : props.import ? 'import' : '',
)
const note = ref('')
const history = computed(() => !!skill && version.value !== last(skill.versions).v)
const editable = computed(() => edit && !history.value && !stale.value && !writeIssue.value)
const unsaved = computed(() => dirty.value || accessChanged.value)
watch(unsaved, (v) => (ui.skillDirty = v), { flush: 'sync' })
onScopeDispose(() => (ui.skillDirty = false))
function exit() {
  if (ui.pending) return
  if (unsaved.value) tool.value = 'quit'
  else close()
}
const switchIssue = computed(() =>
  unsaved.value ? '先发布或撤销修改，再切换版本' : draft.value ? '请从已发布的技能卡片打开历史版本' : '',
)
const disabled = computed(() => fileProblem.value || writeIssue.value || (ui.pending ? '请等待操作完成' : ''))
const workspaceKey = ref(0)
function closePanel() {
  tool.value = ''
}
function backToSaved() {
  undo()
  workspaceKey.value++
  closePanel()
}
function continueDraft() {
  baseOnCurrent()
  closePanel()
}
function jump(v: number) {
  if (switchIssue.value) return
  version.value = v
  closePanel()
}
function imported() {
  tool.value = ''
  workspaceKey.value++
}
function adopt(p: SkillProposal, linked: SkillDocument[], main: boolean, reviewed: string) {
  if (main) {
    if (!skill && !name.value.trim()) name.value = p.name
    readSource(reviewed)
  }
  receipt.value = ''
  files.value = linked
  imported()
  toast('已采纳到当前草稿，请检查后保存')
}
function populate(incoming: SkillImport, linked: SkillDocument[]) {
  clearInvalid()
  raw.value = incoming.manifest
  const data = incoming.skill
  if (!skill) {
    name.value = data.name
    slug.value = data.slug
  }
  description.value = data.description
  content.value = data.content
  receipt.value = incoming.receipt || ''
  files.value = linked
  imported()
  const note = incoming.ignored ? '，跳过 ' + incoming.ignored + ' 份不支持的文件' : ''
  const kept = !incoming.files && linked.length ? '，保留 ' + linked.length + ' 份配套文件' : ''
  toast('已导入 SKILL.md' + kept + note + '，请检查后保存')
}
const why = computed(() => {
  if (writeIssue.value) return writeIssue.value
  if (stale.value || history.value) return '请基于当前最新版本编辑'
  if (rawIssue.value) return rawIssue.value
  if (missing.value.length && changes.value.length)
    return '请补齐 SKILL.md 引用的文件或修改链接。缺少 ' + missing.value.join('、')
  if (fileProblem.value) return fileProblem.value
  if (ui.pending) return '正在处理，请等待操作完成'
  if (!name.value.trim()) return '请填写技能名称'
  if (slug.value && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug.value))
    return '请使用小写英文、数字、单连字符填写标识'
  if (!description.value.trim()) return '请说明这个技能的适用场景'
  if (!content.value.trim()) return '填写工作步骤或示例后即可保存'
  const issue = fileIssue(files.value)
  if (edit && issue) return issue
  if (byAgent.value && props.after && !props.agentId) return '新 Agent 尚未保存，请先保存草稿再指定 Agent'
  if (byAgent.value && !agentIds.value.length) return '请至少选择一个 Agent，或切换使用范围'
  if (byAgent.value && props.after && !agentIds.value.includes(props.agentId))
    return '请勾选当前 Agent 后再添加'
  if (byEmployee.value && !employeeIds.value.length) return '请至少选择一个工号，或切换使用范围'
  const original = selected.value
  if (
    original &&
    !accessChanged.value &&
    original.description === description.value &&
    original.content === content.value &&
    original.manifest === raw.value &&
    !changed.value
  )
    return edit ? '修改技能内容或授权设置后即可保存' : '修改使用范围或成员权限后即可保存'
  return ''
})
async function save() {
  if (why.value || !managing) return
  if (accessChanged.value && !confirming.value) {
    confirming.value = true
    return
  }
  const nextSlug = newSlug()
  const snapshot = raw.value
    ? exportSkill(
        { slug: nextSlug },
        { content: content.value, description: description.value, manifest: raw.value },
      )
    : undefined
  const id = await act(
    {
      op: 'skill.save',
      id: skill?.id,
      v: selected.value?.v,
      name: name.value,
      slug: nextSlug,
      description: description.value,
      content: content.value,
      ...access.value,
      confirmAccess: accessChanged.value || undefined,
      ...splitSkillFiles(files.value),
      manifest: snapshot,
      receipt: receipt.value,
      draftId: draft.value?.id,
      draftAt: draft.value?.at,
      note: note.value.trim() || undefined,
    },
    accessChanged.value
      ? '授权已更新，所有版本立即生效'
      : skill
        ? '已保存新版本，已有绑定版本不变'
        : 'Skill 已创建',
  )
  if (id) {
    props.published?.(id)
    props.after?.(id)
    close()
  }
}
</script>
<template>
  <Modal workspace :title="name || '创建 Skill'" :exit="exit">
    <template #header>
      <header class="workspace-head row wrap">
        <Btn class="text-btn back" :why="ui.pending ? '等待操作完成后返回' : ''" @click="exit"
          ><ArrowLeft />Skills</Btn
        >
        <div class="identity grow">
          <div class="row wrap">
            <h2>{{ name || '新建 Skill' }}</h2>
            <span class="chip" :class="{ 'danger-text': stale || (skill && !skill.enabled) }">{{
              dirty
                ? '未保存'
                : draft
                  ? '个人草稿'
                  : skill
                    ? 'v' + version + ' · ' + (!skill.enabled ? '已停用' : history ? '历史版本' : '已发布')
                    : '未发布'
            }}</span>
          </div>
          <small v-if="skill"
            >{{ slug }} · {{ scopeLabel(skill) }} · {{ bindings.length }} 个 Agent 引用</small
          >
        </div>
        <div class="row wrap commands">
          <Btn v-if="skill" class="secondary sm" @click="tool = 'versions'"><History />版本与引用</Btn>
          <Btn
            v-if="allowExport"
            class="secondary sm"
            :why="disabled"
            :aria-label="'导出 v' + version"
            :tip="'下载已发布的 v' + version + ' 完整 ZIP，不包含草稿修改'"
            @click="download"
            ><Download />导出 v{{ version }}</Btn
          >
          <template v-if="editable">
            <Btn v-if="dirty" class="text-btn" :why="disabled" @click="tool = 'undo'"><Undo2 />撤销修改</Btn>
            <Btn v-if="dirty || draft || !skill" class="secondary sm" :why="draftWhy" @click="storeDraft"
              ><CloudCheck />保存草稿</Btn
            >
          </template>
          <Btn v-if="history" class="primary sm" :why="switchIssue" @click="jump(last(skill!.versions).v)"
            >回到最新版</Btn
          >
          <Btn v-else-if="managing && !stale" class="primary sm" :why="disabled" @click="tool = 'publish'">
            <ShieldCheck v-if="skill && !dirty && !draft && grant" />{{
              skill && !dirty && !draft && grant ? '管理授权' : props.after ? '发布并添加' : '发布版本'
            }}
          </Btn>
        </div>
      </header>
    </template>
    <p v-if="accessNote" class="info" role="status">{{ accessNote }}</p>
    <p v-if="!readable" class="info">仅可查看版本信息。阅读技能文件需负责人授予阅读权。</p>
    <p v-else-if="loading" class="hint" role="status">正在读取 v{{ version }} 的文件…</p>
    <div v-else-if="problem" class="stack small" role="alert">
      <p>{{ problem }}</p>
      <button class="secondary" @click="load">重新读取文件</button>
    </div>
    <template v-else>
      <div v-if="stale" class="row wrap info warn">
        <span class="grow">这份草稿基于 v{{ draft?.base }}。当前已发布 v{{ version }}，请先核对差异。</span
        ><button class="secondary sm" @click="tool = 'compare'">核对变更</button>
      </div>
      <div v-if="editable" class="row wrap mini-tools">
        <div v-if="!skill" class="row wrap grow">
          <label class="row"
            ><strong>名称</strong><input maxlength="40" v-model="name" placeholder="例如，交接复核"
          /></label>
          <label class="row"
            ><strong>英文标识</strong><input v-model.trim="slug" maxlength="64" placeholder="留空自动生成"
          /></label>
        </div>
        <small class="grow" v-else
          >{{
            draft
              ? '草稿保存于 ' + dateTime(draft.at)
              : dirty
                ? '正在编辑 v' + version
                : '负责人 · ' + ownerName
          }}
          · {{ changes.length ? changes.length + ' 个文件变更' : '已绑定版本不会自动升级' }}</small
        >
        <Btn class="text-btn" :why="disabled" @click="tool = 'import'"><Upload />导入</Btn>
        <Btn class="text-btn" :why="disabled" @click="tool = 'ai'"
          ><Sparkles />{{ skill ? 'AI 辅助改写' : 'AI 创建' }}</Btn
        >
      </div>
      <p class="info warn" v-if="missing.length && edit" role="status">
        请补齐 SKILL.md 引用的文件或修改链接。缺少 {{ missing.join('、') }}
      </p>
      <SkillFiles
        :key="version + '-' + workspaceKey"
        :slug="slug"
        :manifest="manifest"
        :files="attachments"
        :edit="editable"
        :writing="!skill && !content && !props.draft"
        :raw-issue="rawIssue"
        :download-allowed="allowExport || !skill"
        :check-download="checkAccess"
        @change="files = $event"
        @source="readSource"
      >
        <label class="field"
          ><span>何时使用<i class="req">*</i></span
          ><textarea
            maxlength="1024"
            rows="2"
            v-model="description"
            placeholder="写清楚触发条件，例如收到两份交接单，需要核对遗漏时。"
          />
        </label>
        <label class="field main-body"
          ><span
            >操作说明<i class="req">*</i><b>{{ content.length }} / 8000</b></span
          >
          <textarea
            rows="10"
            maxlength="8000"
            v-model="content"
            placeholder="写下步骤、规则或示例。使用 [核对清单](references/checklist.md) 引用文件。"
          />
        </label>
        <p class="hint">主说明和标记为模型参考资料的文件会提供给模型。请勿写入凭据。</p>
      </SkillFiles>
    </template>
  </Modal>
  <Modal
    v-if="editable && (tool === 'ai' || tool === 'import')"
    :title="tool === 'ai' ? (skill ? 'AI 辅助改写' : 'AI 创建 Skill') : '导入技能文件'"
    :width="tool === 'ai' ? 870 : 620"
    :exit="closePanel"
  >
    <SkillComposer
      v-if="tool === 'ai'"
      :start="true"
      :existing="!!skill"
      :slug="skill?.slug"
      :manifest="manifest"
      :files="files"
      :has-content="!!(name || description || content || slug)"
      :revision="revision"
      @apply="adopt"
    />
    <SkillImports
      v-else
      :example="!skill && !name && !slug && !description && !content && !files.length"
      :locked-slug="skill?.slug"
      :slug="slug"
      :files="files"
      :revision="revision"
      @imported="populate"
    />
  </Modal>
  <SkillVersions
    v-if="tool === 'versions' && skill"
    :skill="skill"
    :current="version"
    :issue="switchIssue"
    :bindings="bindings"
    :readable="readable"
    @close="closePanel"
    @select="jump"
  />
  <Modal
    v-if="tool === 'publish'"
    :title="changes.length ? '发布 v' + (version + 1) : '管理授权'"
    :width="740"
    :exit="closePanel"
  >
    <div class="stack">
      <div class="stack small">
        <h3>{{ name || '未命名技能' }} · {{ attachments.length + 1 }} 个文件</h3>
        <p class="hint">
          {{
            skill ? bindings.length + ' 个 Agent 仍使用各自绑定的原版本。' : ''
          }}脚本只保存在包内，不参与执行。
        </p>
        <details v-if="changes.length" :open="changes.length <= 5">
          <summary>本次变更 · {{ changes.length }} 个文件</summary>
          <p v-for="c in changes" :key="c" class="hint path">{{ c }}</p>
        </details>
        <label v-if="edit && changes.length" class="field"
          ><span>版本说明</span
          ><input v-model="note" maxlength="160" placeholder="说明修改了什么，便于其他人决定是否升级"
        /></label>
      </div>
      <SkillAudience
        v-if="grant"
        :acl="audience"
        :skill="skill"
        :agent-id="props.agentId"
        :adding="!!props.after"
      />
      <p class="hint" v-else-if="skill">使用范围 · {{ skillTargets(skill) }}</p>
      <p v-if="why" class="info warn" role="status">{{ why }}</p>
    </div>
    <template #footer
      ><button class="secondary" @click="closePanel">返回编辑</button
      ><Btn class="primary" :why="why" @click="save">{{
        accessChanged ? '核对授权变更' : props.after ? '发布并添加' : '确认发布 v' + (version + 1)
      }}</Btn></template
    >
  </Modal>
  <Modal
    v-if="tool === 'quit' || tool === 'undo'"
    :title="tool === 'quit' ? '放弃未保存的修改？' : '撤销本次文件修改？'"
    :exit="closePanel"
  >
    <p>
      {{ draft ? '已保存的个人草稿仍会保留。' : '不会影响任何已发布版本。'
      }}{{ accessChanged ? '授权变更仅在发布后生效。' : '' }}
    </p>
    <template #footer>
      <button class="secondary" @click="closePanel">继续编辑</button>
      <button class="primary" v-if="tool === 'undo'" @click="backToSaved">撤销修改</button>
      <template v-else
        ><button class="secondary danger-text" @click="close">放弃并返回</button
        ><Btn
          v-if="dirty"
          class="primary"
          :why="draftWhy"
          @click="
            async () => {
              if (await storeDraft()) close()
            }
          "
          >保存草稿并返回</Btn
        ></template
      >
    </template>
  </Modal>
  <Modal v-if="tool === 'compare'" title="核对与最新版的差异" :exit="closePanel" :width="670">
    <div class="stack">
      <p>以下内容相对于 v{{ version }} 有变化。继续后会以这份草稿的全部文件为准，请核对其他人新增的内容。</p>
      <p class="path hint" v-for="c of changes" :key="c">{{ c }}</p>
      <details>
        <summary>查看 v{{ version }} 主说明</summary>
        <pre>{{ selected?.content }}</pre>
      </details>
      <p class="info">原个人草稿保留。此操作只创建编辑副本，发布前可继续调整。</p>
    </div>
    <template #footer
      ><button class="secondary" @click="closePanel">取消</button
      ><button class="primary" @click="continueDraft">基于 v{{ version }} 继续编辑</button></template
    >
  </Modal>
  <Modal v-if="confirming && skill" title="确认授权变更" :exit="() => (confirming = false)">
    <div class="stack">
      <div class="summary-table">
        <div v-if="scopeChanged"><span>原使用范围</span>{{ skillTargets(skill) }}</div>
        <div v-if="scopeChanged"><span>新使用范围</span>{{ skillTargets(access) }}</div>
        <p v-if="skill.scope === 'team' && access.scope === 'restricted'" class="hint">
          资源广场中的共享申请和安装链接将失效。其他团队已经保存的独立副本无法自动收回。
        </p>
        <div v-for="item of grantChanges" :key="item.label">
          <span>{{ item.label }}</span>{{ item.before }} → {{ item.after }}
        </div>
        <div v-if="bindings.length"><span>已有绑定</span>{{ bindings.join('、') }}</div>
      </div>
      <p class="info warn">
        「{{ skill.name }}」所有版本立即按新授权执行。{{
          mode === 'team'
            ? '团队编辑者及以上成员可查看和导出全部历史版本。'
            : '撤权会影响已发布的 Agent，新增阅读权可查看历史版本和附件。'
        }}
      </p>
    </div>
    <template #footer>
      <button class="secondary" @click="confirming = false">返回修改</button>
      <Btn class="primary" :why="why" @click="save">确认保存</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.workspace-head {
  padding: 17px clamp(16px, 2vw, 28px);
  background: white;
  border-bottom: 1px solid var(--line);
  gap: 18px;
  flex: none;
}
.workspace-head h2 {
  max-width: min(50vw, 540px);
  line-height: 1.4;
  font-size: 19px;
  overflow-wrap: anywhere;
}
.identity {
  min-width: 144px;
}
.identity small {
  display: block;
  margin-top: 3px;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.back {
  border-right: 1px solid var(--line);
  border-radius: 0;
  padding: 6px 18px 6px 0;
  color: var(--sub);
}
.commands {
  gap: 9px;
}
.mini-tools .row {
  gap: 10px;
}
.mini-tools label {
  font-size: 13px;
  flex: 1;
  max-width: 400px;
  white-space: nowrap;
}
.mini-tools input {
  min-width: 132px;
  width: 100%;
  background: white;
}
.main-body {
  flex: auto;
  display: flex;
  flex-direction: column;
}
.main-body textarea {
  flex: 1;
  line-height: 1.8;
}
.path,
pre {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
@media (max-width: 900px) {
  .workspace-head {
    gap: 12px;
  }
  .commands {
    gap: 6px;
  }
  .back {
    padding-right: 10px;
  }
  .workspace-head h2 {
    font-size: 17px;
  }
}
@media (max-height: 610px) {
  .workspace-head {
    padding-block: 9px;
  }
}
</style>
