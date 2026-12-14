<script setup lang="ts">
import { ref, computed } from 'vue'
import { Download, Upload, FolderOpen, Cloud, FileText, X } from '@lucide/vue'
import { isEditor, last, roles, type Skill, type SkillRight } from '../../shared/types'
import { importSkill, exportSkill } from '../../shared/skill'
import sampleSkill from '../../examples/shift-audit/SKILL.md?raw'
import sampleReference from '../../examples/shift-audit/references/交接示例.md?raw'
import { ui, team, state, close, act, toast, clone, member, api, attempt } from '../studio'
import { download as saveFile } from '../web'
import type { ResourceFile } from '../../shared/web'
import {
  canSkill,
  employeeLabel,
  postOnly,
  skillBindings,
  skillTargets,
  type SkillAccess,
} from '../skillAccess'
import Modal from './Modal.vue'
const props = ui.payload || {}
const skill: Skill | undefined = team.value.skills.find((s) => s.id === props.id)
const edit = !props.read && (!skill || canSkill(skill, 'edit'))
const grant = !props.read && (!skill || canSkill(skill, 'grant'))
const readable = !skill || canSkill(skill, 'read')
const downloadable = !!skill && canSkill(skill, 'export')
const managing = edit || grant
const version = ref(skill ? last(skill.versions).v : 0),
  selected = computed(() => (readable ? skill?.versions.find((x) => x.v === version.value) : undefined))
const original = skill && readable ? last(skill.versions) : undefined
const name = ref(skill?.name || ''),
  slug = ref(skill?.slug || '')
const owner = skill?.owner ?? state.value.me.id
const ownerName = owner ? member(owner) : '已离开团队'
const agentIds = ref([...(skill?.agentIds || (props.agentId ? [String(props.agentId)] : []))])
const employeeIds = ref([...(skill?.employeeIds || [])])
const mode = ref(
  skill?.scope === 'restricted'
    ? agentIds.value.length
      ? employeeIds.value.length
        ? 'both'
        : 'agent'
      : 'employee'
    : skill?.scope || 'personal',
)
const byAgent = computed(() => mode.value === 'agent' || mode.value === 'both')
const byEmployee = computed(() => mode.value === 'employee' || mode.value === 'both')
const employees = computed(() => team.value.members.filter((m) => m.digital))
const editors = computed(() =>
  team.value.members.filter((m) => !m.digital && isEditor(m.role) && m.id !== owner),
)
const rights: Record<SkillRight, string> = {
  read: '阅读',
  edit: '编辑',
  bind: '绑定',
  publish: '发布',
  export: '复制导出',
  grant: '转授权',
}
const needsRead: SkillRight[] = ['edit', 'export', 'grant']
const grants = ref<NonNullable<Skill['grants']>>(clone(skill?.grants || {}))
function toggleRight(id: string, right: SkillRight) {
  const current = grants.value
  const remove = (key: SkillRight) => {
    const ids = current[key]?.filter((v) => v !== id)
    if (ids?.length) current[key] = ids
    else delete current[key]
  }
  const add = (key: SkillRight) => {
    if (!current[key]?.includes(id)) current[key] = [...(current[key] || []), id]
  }
  if (current[right]?.includes(id)) {
    remove(right)
    if (right === 'read') needsRead.forEach(remove)
  } else {
    add(right)
    if (needsRead.includes(right)) add('read')
  }
}
const access = computed<SkillAccess>(() => {
  if (mode.value === 'team' || mode.value === 'personal') return { scope: mode.value }
  return {
    scope: 'restricted',
    agentIds: byAgent.value ? agentIds.value : undefined,
    employeeIds: byEmployee.value ? employeeIds.value : undefined,
    grants: grants.value,
  }
})
const different = (a: string[] = [], b: string[] = []) =>
  a.length !== b.length || a.some((id) => !b.includes(id))
const scopeChanged = computed(
  () =>
    !!skill &&
    (skill.scope !== access.value.scope ||
      different(skill.agentIds, access.value.agentIds) ||
      different(skill.employeeIds, access.value.employeeIds)),
)
const grantChanges = computed(() =>
  (Object.keys(rights) as SkillRight[]).flatMap((right) => {
    const before = skill?.grants?.[right] || []
    const after = access.value.grants?.[right] || []
    return different(before, after)
      ? [
          {
            label: rights[right],
            before: before.map(member).join('、') || '无',
            after: after.map(member).join('、') || '无',
          },
        ]
      : []
  }),
)
const accessChanged = computed(() => !!skill && (scopeChanged.value || grantChanges.value.length > 0))
const bindings = computed(() => (skill ? skillBindings(skill.id) : []))
const confirming = ref(false)
const description = ref(original?.description || ''),
  content = ref(original?.content || '')
const upload = ref<HTMLInputElement>(),
  folder = ref<HTMLInputElement>()
const files = ref<ResourceFile[]>([...(original?.files || [])])
const sources = ref<{ id: string; kind: string; name: string }[]>(),
  source = ref(''),
  remote = ref<{ uri: string; slug: string; description: string }[]>([]),
  receipt = ref('')
const attachments = computed(() => (edit ? files.value : selected.value?.files || []))
function populate(data: ReturnType<typeof importSkill>, linked: ResourceFile[], proof = '') {
  if (skill && skill.slug !== data.slug) throw Error('更新已有技能时，请导入标识为 ' + skill.slug + ' 的文件')
  if (!skill) {
    name.value = data.name
    slug.value = data.slug
  }
  description.value = data.description
  content.value = data.content
  receipt.value = proof
  files.value = linked
  toast('已导入文字内容，请检查后保存')
}
function useExample() {
  populate(importSkill(sampleSkill), [{ name: 'references/交接示例.md', text: sampleReference.trim() }])
  sources.value = undefined
}
async function importSource() {
  await attempt(async () => {
    if (sources.value) {
      sources.value = undefined
      return
    }
    sources.value = (await api('import', { team: team.value.id, op: 'list' })).sources
    source.value = sources.value?.[0]?.id || ''
    remote.value = []
  })
}
async function readSource(uri?: string) {
  await attempt(async () => {
    const result = await api('import', { op: 'get', team: team.value.id, source: source.value, uri })
    if (result.list) {
      remote.value = result.list
      if (!result.list.length) toast('未发现可导入的 Skill')
      return
    }
    populate(result.skill, result.files, result.receipt)
    sources.value = undefined
  })
}
async function readFolder() {
  const items = Array.from(folder.value?.files || [])
  folder.value!.value = ''
  if (!items.length) return
  await attempt(async () => {
    const manifest = items.find((f) => /^[^/]+\/SKILL\.md$/i.test(f.webkitRelativePath))
    if (!manifest || manifest.size > 65536) throw Error('请选择根目录包含 SKILL.md 的技能文件夹')
    const linked: ResourceFile[] = []
    for (const f of items) {
      const path = f.webkitRelativePath.split('/').slice(1).join('/')
      if (!/^(references|assets)\/[^/]+\.(txt|md|csv)$/i.test(path)) continue
      if (f.size > 48000 || linked.length >= 12) throw Error('最多读取 12 份支持文件，每份不超过 12000 字')
      linked.push({ name: path, text: await f.text() })
    }
    populate(importSkill(await manifest.text()), linked)
  })
}
const why = computed(() => {
  if (ui.pending) return '正在处理，请等待操作完成'
  if (!name.value.trim()) return '请填写技能名称'
  if (slug.value && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug.value))
    return '请使用小写英文、数字、单连字符填写标识'
  if (!description.value.trim()) return '请说明这个技能的适用场景'
  if (!content.value.trim()) return '填写工作步骤或示例后即可保存'
  if (byAgent.value && props.after && !props.agentId) return '新 Agent 尚未保存，请先保存草稿再指定 Agent'
  if (byAgent.value && !agentIds.value.length) return '请至少选择一个 Agent，或切换使用范围'
  if (byAgent.value && props.after && !agentIds.value.includes(props.agentId))
    return '请勾选当前 Agent 后再添加'
  if (byEmployee.value && !employeeIds.value.length) return '请至少选择一个工号，或切换使用范围'
  if (
    original &&
    !accessChanged.value &&
    original.description === description.value &&
    original.content === content.value &&
    JSON.stringify(original.files || []) === JSON.stringify(files.value)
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
  const id = await act(
    {
      op: 'skill.save',
      id: skill?.id,
      v: original?.v,
      name: name.value,
      slug: slug.value || 'skill-' + crypto.randomUUID().slice(0, 8),
      description: description.value,
      content: content.value,
      ...access.value,
      confirmAccess: accessChanged.value || undefined,
      files: files.value,
      receipt: receipt.value,
    },
    accessChanged.value
      ? '授权已更新，所有版本立即生效'
      : skill
        ? '已保存新版本，已有绑定版本不变'
        : 'Skill 已创建',
  )
  if (id) {
    props.after?.(id)
    close()
  }
}
async function read() {
  const input = upload.value!,
    file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    if (/\.zip$/i.test(file.name)) {
      if (file.size > 512 * 1024) throw Error('技能压缩包最多 512 KB')
      const { openSkillPackage } = await import('../skillPackage')
      const result = openSkillPackage(new Uint8Array(await file.arrayBuffer()))
      populate(result.skill, result.files)
      return
    }
    if (file.size > 65536) throw Error('请选择小于 64 KB 的文字版 SKILL.md')
    populate(importSkill(await file.text()), [])
  } catch (e) {
    toast((e as Error).message, true)
  }
}
async function download() {
  if (!downloadable || !selected.value || !skill) return
  if (selected.value?.files?.length) {
    const { packageSkill } = await import('../skillPackage')
    saveFile(
      skill.slug + '-v' + selected.value.v + '.zip',
      new Blob([packageSkill(skill, selected.value)], { type: 'application/zip' }),
    )
    return
  }
  const url = URL.createObjectURL(new Blob([exportSkill(skill, selected.value)], { type: 'text/markdown' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'SKILL.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
</script>
<template>
  <Modal :title="skill ? (edit ? '更新 Skill' : grant ? '管理授权' : '技能详情') : '创建 Skill'" :width="580">
    <div class="stack skill-form">
      <template v-if="edit">
        <div class="row wrap">
          <input hidden type="file" accept=".md,.zip" ref="upload" @change="read" />
          <input hidden type="file" webkitdirectory multiple ref="folder" @change="readFolder" />
          <button class="secondary sm" @click="upload?.click()"><Upload />SKILL.md / ZIP</button>
          <button class="secondary sm" @click="folder?.click()"><FolderOpen />文件夹</button>
          <button class="secondary sm" @click="importSource"><Cloud />Git / MCP</button>
          <Btn
            v-if="!skill && !name && !slug && !description && !content && !files.length"
            class="text-btn"
            :why="ui.pending ? '正在读取，请等待导入完成' : ''"
            @click="useExample"
            >填入交接示例</Btn
          >
        </div>
        <p class="hint">
          只加载文字说明，以及 references 和 assets 中的 TXT、CSV、Markdown 资料。脚本和程序会被忽略。
        </p>
        <div class="stack small" v-if="sources">
          <div class="row" v-if="sources.length">
            <select aria-label="远程来源" v-model="source" @change="remote = []">
              <option v-for="s of sources" :value="s.id">
                {{ s.kind === 'git' ? 'Git' : 'MCP' }} · {{ s.name }}
              </option>
            </select>
            <Btn class="secondary" :why="ui.pending ? '读取中，请稍候' : ''" @click="readSource()"
              >读取来源</Btn
            >
          </div>
          <p class="info" v-else>
            请先由部署管理员登记 Git 原始文件地址，或接入支持 Skills 扩展的 MCP 服务。
          </p>
          <div class="pick-item" v-for="r in remote">
            <div class="grow">
              <strong>{{ r.slug }}</strong>
              <p class="hint">{{ r.description }}</p>
            </div>
            <Btn class="text-btn" :why="ui.pending ? '请等待加载完成' : ''" @click="readSource(r.uri)"
              >导入</Btn
            >
          </div>
        </div>
      </template>
      <template v-if="skill">
        <div class="row wrap">
          <div class="grow identity">
            <h3>{{ skill.name }}</h3>
            <code class="muted">{{ skill.slug }}</code>
          </div>
          <select aria-label="Skill 版本" v-if="!managing" style="width: auto" v-model.number="version">
            <option v-for="v in [...skill.versions].reverse()" :value="v.v">v{{ v.v }}</option>
          </select>
          <small v-else>v{{ version }}</small>
          <button v-if="downloadable" class="secondary sm" @click="download">
            <Download />导出 v{{ version }}
          </button>
        </div>
        <div class="stack small">
          <p class="hint">负责人 · {{ ownerName }}{{ skill.enabled ? '' : ' · 已停用' }}</p>
          <p v-if="!grant" class="hint">使用范围 · {{ skillTargets(skill) }}</p>
          <details v-if="bindings.length" class="hint">
            <summary>{{ bindings.length }} 个 Agent 已绑定，停用后所有版本均不可用</summary>
            <div v-for="item in bindings">{{ item }}</div>
          </details>
        </div>
      </template>
      <div v-if="!skill" class="form-cols">
        <label class="field"
          ><span>技能名称<i class="req">*</i></span
          ><input placeholder="例如，交接记录整理" maxlength="40" v-model="name"
        /></label>
        <label class="field"
          ><span>英文标识</span><input v-model.trim="slug" maxlength="64" placeholder="可自动生成"
        /></label>
      </div>
      <template v-if="edit">
        <label class="field"
          ><span>使用说明<i class="req">*</i></span
          ><input maxlength="1024" v-model="description" placeholder="什么情况下使用这个技能？"
        /></label>
        <label class="field"
          ><span
            >技能内容<i class="req">*</i><b>{{ content.length }} / 8000</b></span
          >
          <textarea
            rows="8"
            maxlength="8000"
            v-model="content"
            placeholder="写下可复用的步骤、规则或范例，支持 Markdown 文本。"
          />
        </label>
        <p class="hint">工作步骤和附件会提供给模型，勿填写密钥或机密规则。</p>
      </template>
      <template v-else-if="!managing && selected">
        <p>{{ selected.description }}</p>
        <div class="info source">{{ selected.content }}</div>
      </template>
      <p v-else-if="!readable" class="info">仅可查看版本信息。查看说明、正文和附件需负责人授予阅读权。</p>
      <template v-if="edit || !managing">
        <div v-for="(f, i) of attachments" :key="f.name" class="row">
          <FileText :size="16" />
          <button
            v-if="downloadable || !skill"
            class="text-btn ellipsis grow"
            @click="saveFile(f.name.split('/').at(-1)!, f.text)"
          >
            {{ f.name }}
          </button>
          <details v-else class="grow">
            <summary>{{ f.name }}</summary>
            <p class="info source">{{ f.text }}</p>
          </details>
          <small>{{ f.text.length }} 字</small>
          <Btn v-if="edit" class="ico" tip="移除附录" @click="files.splice(i, 1)"><X /></Btn>
        </div>
        <div v-if="!edit && selected?.origin" class="role-note">
          {{ selected.origin }}
          <div v-if="selected.checksum">SHA-256 · {{ selected.checksum }}</div>
        </div>
      </template>
      <template v-if="grant">
        <label class="field">
          <span>使用范围</span>
          <select v-model="mode">
            <option v-if="!skill || skill.scope === 'personal'" value="personal">个人 · 仅自己试跑</option>
            <option value="team">团队共享</option>
            <option value="agent">指定 Agent</option>
            <option value="employee">指定工号</option>
            <option value="both">同时指定 Agent 和工号</option>
          </select>
        </label>
        <p v-if="mode === 'team'" class="hint">团队编辑者及以上成员可以查看和导出所有版本。</p>
        <template v-if="access.scope === 'restricted'">
          <div v-if="byAgent" class="stack small" role="group" aria-label="指定 Agent">
            <div class="field-name">
              指定 Agent<b>已选 {{ agentIds.length }}</b>
            </div>
            <div class="targets" v-if="team.agents.length">
              <label v-for="a in team.agents" :key="a.id" class="web-check">
                <input type="checkbox" v-model="agentIds" :value="a.id" />
                {{ a.draft.name }}{{ a.id === props.agentId ? '（当前）' : '' }}
              </label>
            </div>
            <p class="hint" v-if="!team.agents.length || (props.after && !props.agentId)">
              请先保存 Agent 草稿，再指定使用范围。
            </p>
          </div>
          <div v-if="byEmployee" class="stack small" role="group" aria-label="指定工号">
            <div class="field-name">
              指定工号<b>已选 {{ employeeIds.length }}</b>
            </div>
            <div class="targets" v-if="employees.length">
              <label v-for="m in employees" :key="m.id" class="web-check">
                <input type="checkbox" v-model="employeeIds" :value="m.id" />
                {{ employeeLabel(m) }}
              </label>
            </div>
            <p class="hint" v-else>请先在「人员与岗位」创建数字员工。</p>
            <p class="info">{{ byAgent ? 'Agent 和工号必须同时匹配。' : '' }}{{ postOnly }}</p>
          </div>
          <div class="stack small">
            <div class="field-name">
              成员权限<b>负责人 · {{ ownerName }}</b>
            </div>
            <p class="hint">
              负责人默认拥有全部权限。编辑、复制导出和转授权会同时开通阅读，取消阅读也会收回这三项。转授权可管理范围和启停。发布另需团队发布人或管理员角色。
            </p>
            <div v-if="editors.length" class="grants">
              <div v-for="m in editors" :key="m.id" class="stack small" role="group" :aria-label="m.name">
                <div class="row wrap">
                  <strong>{{ m.name }}</strong><small>{{ roles[m.role] }} · {{ m.id.slice(-5) }}</small>
                </div>
                <div class="rights">
                  <label v-for="(label, key) in rights" :key="key" class="web-check">
                    <input
                      type="checkbox"
                      :checked="grants[key]?.includes(m.id)"
                      :aria-label="m.name + ' · ' + label"
                      @change="toggleRight(m.id, key)"
                    />{{ label }}
                  </label>
                </div>
              </div>
            </div>
            <p v-else class="hint">暂无其他真人编辑者、发布人或管理员可授权。</p>
          </div>
        </template>
      </template>
      <p class="hint" v-if="skill && managing">
        已绑定的 Agent 仍使用原版本。使用范围和成员权限对所有版本生效。
      </p>
    </div>
    <template #footer>
      <button class="secondary" @click="close">{{ managing ? '取消' : '关闭' }}</button>
      <Btn v-if="managing" class="primary" :why="why" @click="save">{{
        skill ? (accessChanged ? '核对变更' : '保存为新版本') : props.after ? '创建并添加' : '创建 Skill'
      }}</Btn>
    </template>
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
.skill-form {
  overflow-wrap: anywhere;
}
.identity {
  flex-basis: 145px;
}
.source {
  white-space: pre-wrap;
}
.targets,
.grants {
  border: 1px solid var(--line);
  border-radius: 10px;
  max-height: 240px;
  overflow: auto;
}
.targets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr));
  padding: 6px;
}
.targets label {
  padding: 7px;
}
.grants > div {
  padding: 12px;
}
.grants > div + div {
  border-top: 1px solid var(--line);
}
.rights {
  display: grid;
  grid-template-columns: repeat(4, 1fr) 1.4fr 1.2fr;
  gap: 10px;
}
@media (max-width: 580px) {
  .rights {
    grid-template-columns: repeat(auto-fit, minmax(84px, 1fr));
  }
}
</style>
