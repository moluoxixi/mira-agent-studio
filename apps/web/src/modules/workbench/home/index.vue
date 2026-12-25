<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowRight, ChevronRight, ContactRound, FileSpreadsheet, Plus, RefreshCw, X } from '@lucide/vue'
import type { InboxBoard, InboxCount, InboxDestination, InboxItem } from '@mira/domain/inbox'
import { requestInbox } from './api'
import { current, go } from '../../../router/navigation'
import { data, state, team } from '../../../composables/useSession'
import { now } from '../../../utils/time'
import { show, toast } from '../../../composables/useUi'
import Avatar from '../../../components/Avatar/index.vue'
import { InboxList, InboxHandover } from '../inbox/ui'
import { setInboxBadge } from '../inbox/public'

const board = shallowRef<InboxBoard>(),
  error = ref(''),
  loading = ref(false),
  saving = ref(false)
const paths = current.value.split('/')
const sheet = ref(paths[1] === 'handover' ? paths[2] || 'new' : '')
let requested = paths[1] === 'item' ? paths[2] : ''
const guide = ref(false),
  expanded = ref(false),
  finished = ref(0)
const busy = computed(() => (saving.value ? '正在处理，请等待完成后再试' : ''))
const viewer = computed(
  () =>
    data.value && [data.value.team.id, data.value.me.id, data.value.role, data.value.me.operator].join('/'),
)
let seq = 0,
  disposed = false
async function load() {
  if (disposed || saving.value || !data.value) return
  const request = ++seq,
    user = state.value.me.id,
    id = team.value.id,
    key = viewer.value
  loading.value = true
  try {
    const next = await requestInbox<InboxBoard>({ op: 'list', team: id }, user)
    if (disposed || request !== seq || viewer.value !== key) return
    board.value = next
    setInboxBadge(user, id, next.unread)
    error.value = ''
    if (requested) {
      const link = next.items.find((i) => i.id === requested)
      requested = ''
      if (link) void act('open', [link])
      else toast('此提醒已失效或不属于当前团队，请核对登录账号和团队。', true)
    }
  } catch {
    if (disposed || request !== seq || viewer.value !== key) return
    board.value = undefined
    sheet.value = ''
    setInboxBadge(user, id)
    error.value = '无法核对当前权限，已收起首页内容。请检查登录状态或重新加载。'
  } finally {
    if (request === seq) loading.value = false
  }
}
function update() {
  if (!document.hidden && !loading.value) void load()
}
onMounted(() => {
  void load()
  document.addEventListener('visibilitychange', update)
})
onBeforeUnmount(() => {
  disposed = true
  document.removeEventListener('visibilitychange', update)
})
watch(viewer, () => {
  seq++
  loading.value = saving.value = false
  sheet.value = ''
  requested = ''
  board.value = undefined
  void load()
})
watch([now, () => data.value?.stamp], update)
async function act(op: 'readAll' | 'read' | 'open' | 'guide.hide', items: InboxItem[] = []) {
  if (saving.value || disposed) return
  const user = state.value.me.id,
    id = team.value.id,
    key = viewer.value
  saving.value = true
  seq++
  loading.value = false
  const valid = () => !disposed && viewer.value === key
  try {
    const out = await requestInbox<InboxDestination | InboxCount>(
      { team: id, op, ...(op === 'readAll' ? { ids: items.map((i) => i.id) } : { id: items[0]?.id }) },
      user,
    )
    if (!valid()) return
    if (op !== 'guide.hide') setInboxBadge(user, id, out.unread)
    if (op === 'open' && 'path' in out) {
      if (out.path.startsWith('home/handover/')) sheet.value = out.path.split('/')[2]
      else return go(out.path)
    }
    if (op === 'guide.hide') guide.value = false
  } catch {
    if (!valid()) return
    toast('事项或权限已变化，请在刷新后的列表中重新打开。', true)
    board.value = undefined
    setInboxBadge(user, id)
  } finally {
    if (valid()) {
      saving.value = false
      if (current.value.split('/')[0] === 'home') void load()
    }
  }
}
function closeSheet() {
  sheet.value = ''
  if (paths[1]) go('home', true)
  else void load()
}
function saved(completed = false) {
  if (completed) finished.value++
  void load()
}
function read(items: InboxItem[]) {
  void act(items.length === 1 ? 'read' : 'readAll', items)
}
</script>
<template>
  <header class="page-head web-header home-head">
    <div>
      <h1>我的首页</h1>
      <p>
        {{ team.name }}<span v-if="board"> · {{ board.roles.join(' / ') }}</span>
      </p>
    </div>
    <div class="row wrap">
      <Btn class="ico" tip="刷新首页" :why="busy || (loading ? '正在刷新，请等待加载完成' : '')" @click="load"
        ><RefreshCw :class="{ spin: loading }"
      /></Btn>
      <Btn class="secondary" :why="board ? '' : '请等首页载入，若加载失败请刷新'" @click="sheet = 'new'"
        ><FileSpreadsheet :size="17" />整理交接表</Btn
      >
      <Btn
        class="primary"
        :why="
          !board
            ? '请等待首页载入后再办事'
            : !board.assistants.length
              ? '暂无可用助手，请联系负责人发布并授权，或先整理交接表'
              : ''
        "
        @click="go('chat')"
        ><Plus :size="17" />新办任务</Btn
      >
    </div>
  </header>
  <div v-if="error" class="info warn row wrap" role="alert">
    <span class="grow">{{ error }}</span><button class="text-btn" @click="load">重试</button>
  </div>
  <p v-else-if="!board" class="hint" role="status">正在读取你的待办与工作入口…</p>
  <div v-else class="home stack">
    <div class="info warn row wrap account" v-if="board.unbound">
      <span class="grow">尚未绑定本地账号。清除浏览器数据后可能无法找回记录，请先绑定登录方式。</span>
      <button class="text-btn" @click="show('profile')">绑定账号<ChevronRight :size="14" /></button>
    </div>
    <section v-if="board.guide || guide" class="starter" aria-label="首次使用引导">
      <div class="stack small">
        <h2>第一次办事，从一张交接表开始</h2>
        <p>上传表格，补齐负责人和时间。核对每一行的依据后导出，结果可在「已办结」找回。</p>
        <div class="row wrap">
          <button class="primary" @click="sheet = 'new'">上传交接表<ArrowRight :size="16" /></button>
          <button class="text-btn" @click="sheet = 'sample'">用示例练习</button>
        </div>
      </div>
      <div class="example" aria-hidden="true">
        <div>示例表</div>
        <div>负责人</div>
        <div>时间</div>
        <span>补牛奶</span><span>小林</span><span>周二</span> <span>盘点纸巾</span><b>待补充</b><b>待补充</b>
      </div>
      <div class="dismiss">
        <Btn class="ico" tip="收起引导，可从办事说明重新打开" :why="busy" @click="act('guide.hide')"
          ><X
        /></Btn>
      </div>
    </section>
    <div class="home-layout">
      <div class="stack">
        <InboxList
          :board="board"
          :busy="busy"
          :finished="finished"
          @open="act('open', [$event])"
          @read="read"
        />
        <section class="web-card stack small">
          <div class="row wrap">
            <h3 class="grow">办事说明</h3>
            <button v-if="!board.guide && !guide" class="text-btn" @click="guide = true">重新打开引导</button>
          </div>
          <p><strong>示例数据</strong>　仅用于练习。交接表只在本站整理，无需配置模型或工具。</p>
          <p><strong>临时试用</strong>　用于体验助手，不进入任务中心。模型可能产生用量，请勿提交敏感信息。</p>
          <p>
            <strong>正式任务</strong>　从「新办任务」进入对话工作台，提交后可在任务中心跟进审批、进度和结果。
          </p>
        </section>
      </div>
      <div class="stack tools">
        <section class="web-card shortcuts">
          <div class="row wrap">
            <h3 class="grow">工作入口</h3>
            <button v-if="board.links.length > 4" class="text-btn" @click="expanded = !expanded">
              {{ expanded ? '收起' : '全部入口' }}
            </button>
          </div>
          <button
            v-for="link in board.links.slice(0, expanded ? undefined : 4)"
            :key="link.path"
            class="jump"
            @click="go(link.path)"
          >
            <span class="grow"
              ><strong>{{ link.label }}</strong
              ><small>{{ link.detail }}</small></span
            ><ChevronRight :size="16" />
          </button>
        </section>
        <section class="web-card shortcuts">
          <div class="row wrap">
            <h3 class="grow">常用助手</h3>
            <button class="text-btn" @click="go('agents')">Agent 中心</button>
          </div>
          <div class="row line-item" v-for="a of board.assistants" :key="a.id">
            <button class="grow pick" @click="go('chat/' + a.id + '/' + team.id)">
              <Avatar :icon="a.icon" :size="34" /><span
                >{{ a.name }}<small>{{ a.sample ? '示例助手 · 办任务' : '办任务' }}</small></span
              >
            </button>
            <Btn
              class="text-btn"
              :why="a.approval ? '此助手需要审批，请点击助手名提交正式任务。解除审批要求后可试用。' : ''"
              @click="show('trial', { id: a.id, mode: 'live' })"
              >临时试用</Btn
            >
          </div>
          <p v-if="!board.assistants.length" class="hint">团队发布并授权后，常用助手会显示在这里。</p>
        </section>
        <section class="web-card shortcuts">
          <div class="row wrap">
            <h3 class="grow">数字员工</h3>
            <button class="text-btn" @click="go('staff')">查看全部</button>
          </div>
          <button
            v-for="e in board.staff.slice(0, 4)"
            :key="e.id"
            class="jump"
            @click="go('staff/' + e.id + '/' + team.id)"
          >
            <ContactRound :size="19" /><span class="grow"
              >{{ e.name }}<small>{{ e.code }} · {{ e.manager ? '我主管的岗位' : '查看事项' }}</small></span
            ><ChevronRight :size="16" />
          </button>
          <p v-if="!board.staff.length" class="hint">获准的岗位会显示在这里。个人委托只对委托人开放。</p>
        </section>
      </div>
    </div>
    <InboxHandover v-if="sheet" :key="sheet" :target="sheet" @close="closeSheet" @changed="saved" />
  </div>
</template>
<style scoped>
.home-head {
  margin-bottom: 26px;
  overflow-wrap: anywhere;
}
.home-head > .row {
  max-width: 100%;
}
.home .account {
  margin: 0;
}
.home-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(280px, 29%, 360px);
  gap: 20px;
  align-items: start;
}
.starter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 22px;
  position: relative;
  border: 1px solid #ddd9fa;
  border-radius: 15px;
  background: #f6f5ff;
  padding: 24px 52px 24px 24px;
  overflow-wrap: anywhere;
}
.starter p {
  font-size: 13px;
  max-width: 35em;
}
.starter .row {
  margin-top: 7px;
  gap: 18px;
}
.starter .dismiss {
  position: absolute;
  top: 12px;
  right: 12px;
}
.example {
  display: grid;
  grid-template-columns: 1.2fr 1fr 1fr;
  border-radius: 10px;
  overflow: hidden;
  box-shadow: 0 3px 12px #30145b0a;
  border: 1px solid #dfdcf5;
  background: white;
  flex: none;
  font-size: 12px;
}
.example > * {
  padding: 6px 13px;
  border-bottom: 1px solid var(--line);
}
.example > div {
  background: var(--lav);
  color: var(--dark);
}
.example > b {
  color: #a35a19;
  background: #fff6e8;
}
.shortcuts {
  padding-block: 16px 8px;
}
.shortcuts > .row:first-child {
  margin-bottom: 8px;
}
.shortcuts p.hint {
  padding: 5px 0 10px;
}
.shortcuts .jump,
.pick {
  display: flex;
  width: 100%;
  text-align: left;
  white-space: normal;
  justify-content: flex-start;
  overflow-wrap: anywhere;
  gap: 10px;
}
.jump,
.line-item {
  padding: 12px 0;
}
.jump + .jump,
.line-item + .line-item {
  border-top: 1px solid var(--line);
}
.jump:hover,
.pick:hover {
  color: var(--dark);
}
.jump > svg {
  color: var(--soft);
}
.shortcuts small {
  display: block;
  margin-top: 4px;
  font-size: 12px;
}
@media (max-width: 1100px) {
  .example {
    display: none;
  }
  .home-layout {
    gap: 16px;
  }
}
@media (max-width: 965px) {
  .home-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .tools {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(265px, 100%), 1fr));
    align-items: start;
  }
}
@media (max-width: 680px) {
  .home-head {
    margin-bottom: 20px;
  }
  .starter {
    padding: 18px 20px 18px 16px;
  }
  .starter h2 {
    font-size: 16px;
    padding-right: 20px;
  }
  .starter .row {
    gap: 10px;
  }
  .starter .dismiss {
    right: 5px;
    top: 7px;
  }
  .home-head > .row {
    gap: 7px;
  }
  .account .grow {
    flex: 1 1 210px;
  }
}
</style>
