<script setup lang="ts">
import { ref, computed } from 'vue'
import { Download, Upload, FolderOpen, Cloud, FileText, X } from '@lucide/vue'
import { last, type Skill } from '../../shared/types'
import { importSkill, exportSkill } from '../../shared/skill'
import sampleSkill from '../../examples/shift-audit/SKILL.md?raw'
import sampleReference from '../../examples/shift-audit/references/交接示例.md?raw'
import { ui, team, state, close, act, toast, admin, api, attempt } from '../studio'
import { download as saveFile } from '../web'
import type { ResourceFile } from '../../shared/web'
import Modal from './Modal.vue'
const props = ui.payload || {}
const skill: Skill | undefined = team.value.skills.find((s) => s.id === props.id)
const edit =
  (!skill || skill.owner === state.value.me.id || (admin.value && skill.scope === 'team')) && !props.read
const version = ref(skill ? last(skill.versions).v : 0),
  selected = computed(() => skill?.versions.find((x) => x.v === version.value))
const original = skill ? last(skill.versions) : null
const name = ref(skill?.name || ''),
  slug = ref(skill?.slug || ''),
  scope = ref(skill?.scope || 'team')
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
const why = computed(() =>
  ui.pending
    ? '正在处理，请稍候'
    : !name.value.trim()
      ? '请填写技能名称'
      : slug.value && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug.value)
        ? '请使用小写英文、数字、单连字符填写标识'
        : !description.value.trim()
          ? '请说明这个技能的适用场景'
          : !content.value.trim()
            ? '填写工作步骤或示例后即可保存'
            : original &&
                original.description === description.value &&
                original.content === content.value &&
                JSON.stringify(original.files || []) === JSON.stringify(files.value) &&
                skill?.scope === scope.value
              ? '修改说明、内容或共享范围后即可保存新版本'
              : '',
)
async function save() {
  if (why.value) return
  const id = await act(
    {
      op: 'skill.save',
      id: skill?.id,
      v: original?.v,
      name: name.value,
      slug: slug.value || 'skill-' + crypto.randomUUID().slice(0, 8),
      description: description.value,
      content: content.value,
      scope: scope.value,
      files: files.value,
      receipt: receipt.value,
    },
    skill ? '已保存新版本，现有 Agent 不受影响' : 'Skill 已创建',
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
  if (selected.value?.files?.length) {
    const { packageSkill } = await import('../skillPackage')
    saveFile(
      skill!.slug + '-v' + selected.value.v + '.zip',
      new Blob([packageSkill(skill!, selected.value)], { type: 'application/zip' }),
    )
    return
  }
  const url = URL.createObjectURL(new Blob([exportSkill(skill!, selected.value!)], { type: 'text/markdown' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'SKILL.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
</script>
<template>
  <Modal :title="skill ? (edit ? '更新 Skill' : '技能详情') : '创建 Skill'" :width="580">
    <div class="stack">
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
      <div class="row wrap" v-if="skill">
        <div class="grow">
          <h3>{{ skill.name }}</h3>
          <code class="muted">{{ skill.slug }}</code>
        </div>
        <select aria-label="Skill 版本" v-if="!edit" style="width: auto" v-model.number="version">
          <option v-for="v in [...skill.versions].reverse()" :value="v.v">v{{ v.v }}</option>
        </select>
        <button class="secondary sm" @click="download"><Download />导出 v{{ version }}</button>
      </div>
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
        <label v-if="!skill || skill.scope === 'personal'" class="field"
          ><span>共享范围</span
          ><select v-model="scope">
            <option value="team">团队共享 · 可用于发布</option>
            <option value="personal">仅自己 · 仅用于试跑</option>
          </select></label
        >
        <p v-if="skill?.scope === 'personal' && scope === 'team'" class="info warn">
          共享后，团队编辑者可以查看这个 Skill 的所有历史版本，且无法转回个人。若要保留旧版隐私，请另建团队
          Skill。
        </p>
        <p class="hint" v-if="skill">
          保存为 v{{ skill.versions.length + 1 }}。已绑定此技能的 Agent 仍将使用之前选定的版本。
        </p>
      </template>
      <template v-else
        ><p>{{ selected?.description }}</p>
        <div class="info" style="white-space: pre-wrap">{{ selected?.content }}</div></template
      >
      <div v-for="(f, i) of attachments" class="row">
        <FileText :size="16" /><button
          class="text-btn ellipsis grow"
          @click="saveFile(f.name.split('/').at(-1)!, f.text)"
        >
          {{ f.name }}
        </button>
        <small>{{ f.text.length }} 字</small
        ><Btn v-if="edit" class="ico" tip="移除附录" @click="files.splice(i, 1)"><X /></Btn>
      </div>
      <div v-if="!edit && selected?.origin" class="role-note" style="overflow-wrap: anywhere">
        {{ selected.origin }}
        <div v-if="selected.checksum">SHA-256 · {{ selected.checksum }}</div>
      </div>
    </div>
    <template #footer>
      <button class="secondary" @click="close">{{ edit ? '取消' : '关闭' }}</button>
      <Btn v-if="edit" class="primary" :why="why" @click="save">{{
        skill ? '保存为新版本' : props.after ? '创建并添加' : '创建 Skill'
      }}</Btn>
    </template>
  </Modal>
</template>
