<script setup lang="ts">
import Modal from '../../../../../components/Modal/index.vue'
import { Download } from '@lucide/vue'
import { emptyConfig, isEditor } from '@mira/domain/types'
import { state, team } from '../../../../../composables/useSession'
import { go, leave } from '../../../../../router/navigation'
import { ui, close } from '../../../../../composables/useUi'
import { download } from '../../../../../utils/files/download'
import practiceTable from '../../../../../../../../examples/交接练习.csv?raw'
import practicePolicy from '../../../../../../../../examples/门店交接细则.md?raw'
import { starters } from '../../../agent/public'
function downloadPractice(kind: 'csv' | 'md') {
  if (kind === 'csv') download('交接练习.csv', '\uFEFF' + practiceTable, 'text/csv;charset=utf-8')
  else download('门店交接细则.md', practicePolicy, 'text/markdown;charset=utf-8')
}
function createExample() {
  if (!leave()) return
  ui.copy = { ...emptyConfig(team.value.defaultModel), ...starters[0] }
  go('edit/new', true)
}
</script>
<template>
  <Modal title="使用指南" :width="575">
    <div class="stack">
      <div class="info" v-if="!state.inviteOnly">
        <strong>Mira Studio · 本机工作空间</strong
        >初始团队包含示例助手和模拟业务资料。对话由实际模型生成，数据保存在当前部署中。切换到区域督导团队即可从空白开始。
      </div>
      <div class="info" v-else>
        <strong>Mira Studio · 团队工作空间</strong
        >每个团队独立管理助手和授权。请通过左上角切换团队，或使用邀请码加入其他团队。
      </div>
      <div class="prose">
        <strong>怎样创建第一个 Agent？</strong>
        <p>
          在「Agent 中心」点「创建 Agent」，填写名称和
          Soul（角色提示词），也可以在「从模板选择」中使用示例。选择运行环境和回复方式。流式会尽早显示可公开的回答，整段会在完成后显示全文。点示例问题并发送，平台先保存草稿。
        </p>
        <button v-if="isEditor(state.role)" class="text-btn" @click="createExample">
          用「交接核对助手」创建草稿
        </button>
      </div>
      <div class="prose">
        <strong>怎么安排数字员工跟进工作？</strong>
        <p>
          管理员在「数字员工」建档，选一位真人主管和已发布的
          Agent。试岗时可以添加岗位记忆、交办任务、核对结果。确认上岗后，再启用周期计划或授权成员提交个人委托。
        </p>
        <button class="text-btn" @click="go('staff')">打开数字员工</button>
      </div>
      <div class="prose">
        <strong>怎样给 Agent 添加能力？</strong>
        <p>
          在「Skills 中心」手动编写或用 AI
          起草步骤。点「查看文件」可切换版本，从左侧文件树选择正文、脚本、模板和附件。脚本只作为文件保存。
        </p>
        <p>
          在「MCP 服务」接入已有服务，或从业务接口文档生成新工具。管理员核对工具并授权。在 Agent
          编辑页选择具体工具、技能版本和协作 Agent。
        </p>
        <p>
          默认由使用者选择本轮工具。需要 Agent
          自己分步办理时，在「调用与复核规则」中开启按任务选择能力，按需设置协作顺序。外部工具仍需另一人审批。
        </p>
      </div>
      <div class="prose">
        <strong>为什么有的同事能查到更多资料？</strong>
        <p>
          整套 Mira
          共用一个知识库。每次检索按调用人的团队、岗位和文档授权执行，勾选知识库不会获得额外权限。外部来源只支持整库检索时，管理员必须先核对资料范围和获准名单。不同人员只能看部分文件时，请使用支持文档隔离的来源。
        </p>
      </div>
      <div class="prose">
        <strong>没有自己的资料，怎样练习？</strong>
        <p>
          在「Skills 中心」创建 Skill
          时点「填入交接示例」。请管理员把下方的虚构制度导入练习企业已接入的知识库，确认参与者有权读取，核准检索问题的外发范围。编辑助手时绑定技能和知识库。
        </p>
        <p v-if="state.providers.some((p) => p.id === 'local-4b' && p.ready)">
          这份表格用 Qwen3.5-4B 验证过。<span v-if="!team.models.includes('local-4b')"
            >请管理员先在「模型与连接」中勾选该模型的「团队启用」并保存。</span
          >在编辑页选用该模型，试跑后发布。
        </p>
        <p>
          发布后在「对话工作台」上传练习表，问「逐行检查交接信息，列出需要补充的字段」。核对第一行复核人是小张，第二行只缺复核人，第三行只有盘点任务。
        </p>
        <div class="row wrap">
          <button class="secondary sm" @click="downloadPractice('md')"><Download />交接制度 · MD</button>
          <button class="secondary sm" @click="downloadPractice('csv')"><Download />练习表 · CSV</button>
        </div>
      </div>
      <div class="prose">
        <strong>如何与团队协作？</strong>
        <p>
          管理员在「团队与权限」生成一次性邀请码。{{
            state.inviteOnly
              ? '新成员在登录页凭码注册，已有账号可直接加入。'
              : '在同一台电脑的其他浏览器配置中加入。'
          }}编辑者可提交审核，发布人选择使用范围并发布。快速试跑的对话只保留在当前窗口。工作台里的正式对话、提取的文件文字与回答会保存在你的账号下。
        </p>
      </div>
      <div class="prose">
        <strong>怎样安排定时任务和复用资源？</strong>
        <p>
          打开「对话工作台」，选择已发布的
          Agent。输入框下方可添加文件、设置执行时间或申请审批。「任务中心」可停止、查看或重试。通过「资源广场」贡献审核后的资源副本。
        </p>
      </div>
      <div class="prose">
        <strong>怎样确认运行有隔离？</strong>
        <p>
          管理员可在「运行环境」点「本机联验」检查沙箱、Harness
          和模型。打开「运行记录」并展开一条记录，查看独立工作区编号、策略检查和回收状态。工作区回收后，你的正式对话仍会保留。
        </p>
        <button v-if="state.me.operator" class="text-btn" @click="go('platform')">
          进入平台管理，运行隔离自检
        </button>
      </div>
      <div class="prose" v-if="!state.inviteOnly">
        <strong>如何保留工作空间？</strong>
        <p>
          初次访问自动创建本地账号。请在个人资料中绑定登录名和密码。清除浏览器数据或更换浏览器后，可以登录原账号找回团队。
        </p>
      </div>
    </div>
    <template #footer
      ><Btn class="primary" :why="!!ui.pending && '正在处理，请等待当前操作完成'" @click="close"
        >知道了</Btn
      ></template
    >
  </Modal>
</template>
<style scoped>
.prose p {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.75;
}
</style>
