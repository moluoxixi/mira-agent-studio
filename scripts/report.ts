import { acceptanceSuites, discover } from './test-suites.ts'
const purchaseChecks = {
  'purchase-dsh-2': { engine: 'dsh', provider: 'opensandbox', label: 'DSH' },
  'purchase-codex-3': { engine: 'codex', provider: 'opensandbox', label: 'Codex' },
  'purchase-dsh-4': { engine: 'dsh', provider: 'opensandbox', label: '切回 DSH' },
  'purchase-dsh-5': { engine: 'dsh', provider: 'docker', label: 'DSH' },
  'purchase-codex-6': { engine: 'codex', provider: 'docker', label: 'Codex' },
} as const
type Workspace = { workspace: string; release: string; tokens: number }
type WorkerLimit = {
  user: string
  network: string
  readOnly: boolean
  processes: number
  bytes: number
  cpus: number
}
export type Evidence =
  | {
      test: keyof typeof purchaseChecks
      engine: 'codex' | 'dsh'
      model: string
      turns: number
      receipts: number
      workers: (Workspace & { provider: string; engine: string; rounds: number })[]
      active: number
      answer: string
    }
  | {
      test: 'employee'
      matched: string
      closed: boolean
      workers: (Workspace & { dsh: boolean; policy: boolean })[]
    }
  | { test: 'remote-takeover'; nodes: number; modelCalls: number; ack: number[]; recovered: boolean }
  | {
      test: 'prewarm-docker' | 'prewarm-opensandbox'
      engine: string
      distinct: number
      active: number
      idle: number
      cleanup: number
    }
  | { test: 'two-teams'; matchedReferences: string[]; workers: Workspace[] }
  | {
      test: 'concurrent-opensandbox' | 'concurrent-docker'
      containers: number
      distinctPids: number
      distinctNetworkNamespaces: number
      limits: WorkerLimit[]
    }
  | { test: 'langfuse'; childSpans: number; observations: number; usage: number; direct: string }
  | {
      test: 'combined'
      services: { application: number; knowledge: number; observability: number }
      submitterVerified: boolean
      enterpriseUsers: number
      verifiedValues: string[]
      records: (Workspace & { dsh: boolean; policy: boolean })[]
      queueDeliveries: number
      observations: number
      tracesSent: number
      tracesDropped: number
      workersStillActive: number
      pendingCleanup: number
      stockCallsAfterRestart: number
      restoredAttachments: number
    }
export type Stage = {
  suite: string
  files: string[]
  name: string
  tests: number
  pass: number
  fail: number
  skipped: number
  cancelled: number
  todo: number
  ms: number
  cases: string[]
  evidence: Evidence[]
}
export type Report = {
  scope: string
  started: string
  finished: string
  platform: string
  node: string
  version: string
  lockSha256: string
  uiSha256?: string
  uiFiles?: Record<string, string>
  serverFiles?: Record<string, string>
  imagesSha256: string
  sourceSha256: string
  isolation: { image: string; revision: string }
  stages: Stage[]
  total: number
  passed: number
}

const esc = (s: string | number) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const duration = (ms: number) => {
  const seconds = Math.round(ms / 1000)
  return (seconds >= 60 ? Math.floor(seconds / 60) + ' 分 ' : '') + (seconds % 60) + ' 秒'
}
const stamp = (s: string) =>
  new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'Asia/Shanghai',
    hour12: false,
  }).format(new Date(s))

// Only the fixed acceptance fixtures produce these records. Neither account data nor prompts are used.
export function validateReport(report: Report) {
  const { stages, scope, total, passed } = report
  if (
    !['all', 'full', 'stack', 'isolated'].includes(scope) ||
    stages.length !== (scope === 'all' ? 4 : 1) ||
    total !== passed ||
    total !== stages.reduce((n, s) => n + s.tests, 0) ||
    stages.some(
      (s) =>
        !Number.isInteger(s.tests) ||
        s.tests < 1 ||
        s.tests !== s.pass ||
        s.cases.length !== s.pass ||
        [s.fail, s.skipped, s.cancelled, s.todo].some((n) => n !== 0),
    )
  )
    throw Error('检查结果不完整，无法生成通过报告')
  const select = discover()
  for (const [i, stage] of stages.entries()) {
    if (
      stage.suite !== acceptanceSuites[scope][i] ||
      JSON.stringify(stage.files) !== JSON.stringify(select(stage.suite)) ||
      stage.cases.some((title) => typeof title !== 'string' || !title.trim() || stage.files.includes(title))
    ) {
      throw Error('验收阶段、发现文件或用例名称不完整')
    }
  }
  const files = report.uiFiles
  if (report.uiSha256 || files || scope === 'all') {
    if (
      !files ||
      !files['index.html'] ||
      files['index.html'] !== report.uiSha256 ||
      !Object.keys(files).some((k) => k.startsWith('assets/') && k.endsWith('.js')) ||
      !Object.values(files).every((h) => /^[a-f0-9]{64}$/.test(h))
    )
      throw Error('页面构建文件清单不完整')
  }
  const built = report.serverFiles
  if (built || scope === 'all') {
    if (
      !built ||
      !built['apps/api/dist/bootstrap/main.js'] ||
      !built['apps/executor/dist/main.js'] ||
      !['contracts', 'domain', 'runner'].every((pkg) =>
        Object.keys(built).some((f) => f.startsWith('packages/' + pkg + '/dist/')),
      ) ||
      !Object.entries(built).every(
        ([file, hash]) =>
          /^(?:apps\/(?:api|executor)|packages\/(?:contracts|runner|domain))\/dist\/(?:[\w-]+\/)*(?![\w.-]*\.(?:test|integration|e2e)\.js$)[\w-]+(?:\.[\w-]+)*\.js$/.test(
            file,
          ) && /^[a-f0-9]{64}$/.test(hash),
      )
    )
      throw Error('服务和共享包构建清单不完整')
  }
  const required = [
    ...(scope === 'all' || scope === 'isolated'
      ? ['concurrent-opensandbox', 'concurrent-docker', 'two-teams']
      : []),
    ...(scope === 'all' || scope === 'stack' ? ['langfuse'] : []),
    ...(scope === 'isolated' ? [] : ['combined']),
  ]
  if (
    (scope === 'isolated' || scope === 'all') &&
    stages.some((s) => s.cases.some((c) => c.includes('数字员工在独立工作区')))
  )
    required.push('employee')
  if (
    (scope === 'all' || scope === 'isolated') &&
    stages.some((s) => s.cases.some((c) => c.includes('采购核对使用真实本机模型')))
  )
    required.push(...Object.keys(purchaseChecks))
  if (stages.some((s) => s.cases.some((c) => c.includes('ARCH-05 至 09'))))
    required.push('remote-takeover', 'prewarm-docker', 'prewarm-opensandbox')
  const records = stages.flatMap((s) => s.evidence)
  const workspaces = (rows: Workspace[], count: number) =>
    rows.length === count &&
    new Set(rows.map((r) => r.workspace)).size === count &&
    rows.every((r) => r.workspace && r.release === 'released' && r.tokens > 0)
  const purchaseWorkspaces = new Set<string>()
  for (const row of records) {
    let ok = false
    switch (row.test) {
      case 'remote-takeover':
        ok =
          row.nodes === 2 &&
          row.modelCalls === 1 &&
          row.recovered === true &&
          Array.isArray(row.ack) &&
          row.ack.join(',') === '1,2'
        break
      case 'prewarm-docker':
      case 'prewarm-opensandbox':
        ok =
          row.engine === 'example' &&
          row.distinct === 2 &&
          row.active === 0 &&
          row.idle === 0 &&
          row.cleanup === 0
        break
      case 'purchase-dsh-2':
      case 'purchase-codex-3':
      case 'purchase-dsh-4':
      case 'purchase-dsh-5':
      case 'purchase-codex-6': {
        const expected = purchaseChecks[row.test]
        ok =
          row.engine === expected.engine &&
          row.turns === 3 &&
          row.model === 'local' &&
          row.receipts === 1 &&
          Array.isArray(row.workers) &&
          workspaces(row.workers, 2) &&
          row.workers.every(
            (w, i) =>
              w.provider === expected.provider &&
              w.engine === row.engine &&
              w.rounds === 2 - i &&
              !purchaseWorkspaces.has(w.workspace),
          ) &&
          row.active === 0 &&
          ['3194', '牛奶', '乳品'].every((value) => row.answer.includes(value))
        if (ok) for (const w of row.workers) purchaseWorkspaces.add(w.workspace)
        break
      }
      case 'combined':
        ok =
          row.submitterVerified === true &&
          row.enterpriseUsers === 3 &&
          row.services.application === 8 &&
          row.services.knowledge === 6 &&
          row.services.observability === 7 &&
          workspaces(row.records, 4) &&
          row.records.every((r) => r.dsh === true && r.policy === true) &&
          row.verifiedValues.join(',') === '47,61' &&
          row.queueDeliveries === 1 &&
          row.observations === 2 &&
          row.tracesSent === 4 &&
          row.tracesDropped === 0 &&
          row.pendingCleanup === 0 &&
          row.workersStillActive === 0 &&
          row.stockCallsAfterRestart === 1 &&
          row.restoredAttachments === 1
        break
      case 'employee':
        ok =
          workspaces(row.workers, 2) &&
          row.workers.every((w) => w.dsh === true && w.policy === true) &&
          row.closed === true &&
          row.matched === '4628'
        break
      case 'two-teams':
        ok = workspaces(row.workers, 2) && row.matchedReferences.join(',') === '3194,8752'
        break
      case 'concurrent-docker':
      case 'concurrent-opensandbox':
        ok =
          row.containers === 2 &&
          row.distinctPids === 2 &&
          row.distinctNetworkNamespaces === 2 &&
          row.limits.length === 2 &&
          row.limits.every(
            (l) =>
              l.network === 'none' &&
              l.readOnly === true &&
              l.cpus === 1 &&
              l.user === '65532:65532' &&
              l.processes === 64 &&
              l.bytes === 512 * 1024 ** 2,
          )
        break
      case 'langfuse':
        ok = row.direct === 'ERROR' && row.childSpans === 1 && row.usage > 0 && row.observations === 2
    }
    if (!ok) throw Error('验收证据不完整或与检查目标不符 ' + row.test)
  }
  for (const test of required) {
    if (records.filter((r) => r.test === test).length !== 1) throw Error('缺少或重复验收证据 ' + test)
  }
}

function proof(row: Evidence) {
  switch (row.test) {
    case 'remote-takeover':
      return '<article><h3>独立节点故障接管</h3><p>两个节点进程并行，强制停止原节点后在另一节点完成，模拟模型只调用一次。原节点重启后已核对旧容器回收。</p></article>'
    case 'prewarm-docker':
    case 'prewarm-opensandbox':
      return (
        '<article><h3>一次性预热 · ' +
        (row.test === 'prewarm-docker' ? 'Docker' : 'OpenSandbox') +
        '</h3><p>示例引擎在两个不同容器里分别执行两轮，均收到授权反馈。排空后无活跃、空闲或待回收工作区。</p></article>'
      )
    case 'purchase-dsh-2':
    case 'purchase-codex-3':
    case 'purchase-dsh-4':
    case 'purchase-dsh-5':
    case 'purchase-codex-6':
      return (
        '<article><h3>采购核对 · ' +
        purchaseChecks[row.test].label +
        ' · ' +
        (purchaseChecks[row.test].provider === 'docker' ? 'Docker 直连' : 'OpenSandbox') +
        '</h3><p>用 Qwen3.5-2B 实际推理三轮。检索、提交操作审批、重建任务处理器和续办均通过。审批前后的两个工作区都已回收，收到一份 MCP 回执。</p><p>' +
        esc(row.answer) +
        '</p><p class="codes">' +
        row.workers
          .map((w) => '<code>' + esc(w.workspace) + '</code> ' + esc(w.rounds) + ' 轮 · 已回收')
          .join('　') +
        '</p></article>'
      )
    case 'employee':
      return `<article><h3>数字员工与协作 Agent</h3><p>主 Agent 从岗位记忆中核对出测试批次 <b>${esc(row.matched)}</b>。主 Agent 和协作 Agent 使用独立工作区，均通过策略检查、完成 DSH 并已回收。事项通过人工核验流程结案。</p><p class="codes">${row.workers.map((w) => `<code>${esc(w.workspace)}</code> 已回收`).join('　')}</p></article>`
    case 'two-teams':
      return `<article><h3>两个团队同时提问</h3><p>同一知识库按团队授权到不同文档，回答分别命中自己的编号 <b>${row.matchedReferences.map(esc).join('、')}</b>。跨团队访问和读取他人会话均被拦截。</p><p class="codes">${row.workers.map((w) => `<code>${esc(w.workspace)}</code> ${w.release === 'released' ? '已回收' : '待核对'}`).join('　')}</p></article>`
    case 'combined': {
      const { services: s, records } = row
      const count = s.application + s.knowledge + s.observability
      return `<article class="wide"><h3>从员工登录到服务重启</h3>
      <p>同时运行 <b>${esc(count)} 个服务容器</b>，应用与网关 ${esc(s.application)} 个、知识检索 ${esc(s.knowledge)} 个、追踪分析 ${esc(s.observability)} 个。共 ${esc(row.enterpriseUsers)} 个企业测试账号，分别负责编写、审核和使用。</p>
      <p>库存系统已校验本次操作使用提交人的短期凭据。回答同时包含制度中的补货线 <b>${esc(row.verifiedValues[0])} 瓶</b>和样例库存 <b>${esc(row.verifiedValues[1])} 瓶</b>。重启后读回 ${esc(row.restoredAttachments)} 份附件，库存查询累计 ${esc(row.stockCallsAfterRestart)} 次。下架后再次调用被拦截。</p>
      <p>共 ${esc(records.length)} 个工作区，${records.filter((w) => w.release === 'released' && w.dsh && w.policy).length} 个通过策略与 DSH 校验并回收。剩余活动工作区 ${esc(row.workersStillActive)} 个，待清理 ${esc(row.pendingCleanup)} 个。追踪发出 ${esc(row.tracesSent)} 条，丢失 ${esc(row.tracesDropped)} 条。</p>
      <p class="codes">${records.map((w) => `<code>${esc(w.workspace)}</code>`).join(' ')}</p></article>`
    }
    case 'langfuse':
      return `<article><h3>从追踪系统读回记录</h3><p>Langfuse 返回 ${esc(row.observations)} 条观测记录，其中有 ${esc(row.childSpans)} 条子调用，合计 ${esc(row.usage)} Token。另行模拟上游报错，实际读到 <b>${esc(row.direct)}</b>，原始报错内容未出现在追踪中。</p></article>`
    default: {
      const limit = row.limits[0]
      return `<article><h3>${row.test === 'concurrent-opensandbox' ? 'OpenSandbox 默认模式' : 'Docker 直接模式'}</h3><p>${esc(row.containers)} 个并发容器，${esc(row.distinctPids)} 个独立进程，${esc(row.distinctNetworkNamespaces)} 个独立网络空间。分别写入同名临时文件并核对了内容。</p><p>${limit.network === 'none' ? '无外部网络' : '网络待核对'} · ${limit.readOnly ? '根目录只读' : '权限待核对'} · 用户 ${esc(limit.user)}<br>${esc(limit.cpus)} 核 · ${esc(limit.bytes / 1048576)} MiB · 最多 ${esc(limit.processes)} 个进程</p></article>`
    }
  }
}

export function renderReport(report: Report) {
  validateReport(report)
  const { scope, started, finished, stages } = report
  const name = (
    { all: '完整方案', isolated: '运行隔离', full: '完整业务流程', stack: '外部组件' } as Record<
      string,
      string
    >
  )[scope]
  const hashes = [
    ['源码和练习材料', report.sourceSha256],
    ['依赖锁文件', report.lockSha256],
    ...Object.entries(report.uiFiles || {}).map(([name, h]) => ['页面 · ' + name, h]),
    ...Object.entries(report.serverFiles || {}).map(([name, h]) => ['服务 · ' + name, h]),
    ['服务镜像清单', report.imagesSha256],
    ['工作镜像', report.isolation.image],
    ['工作镜像构建配置', report.isolation.revision],
  ]
  const evidence = stages.flatMap((s) => s.evidence)
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${name}验收报告 · Mira Studio ${esc(report.version)}</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#26253b;background:#f6f6fa;font:15px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;overflow-wrap:anywhere}
main{max-width:992px;margin:auto;padding:42px 28px 60px}header{margin-bottom:26px}
small,.meta{color:#66657b;font-size:13px}.brand{color:#5847c6;font-weight:700;letter-spacing:.02em}.brand::before{display:inline-block;content:'';width:12px;height:12px;border-radius:4px;background:#6b59de;margin-right:9px;transform:rotate(12deg)}
h1,h2,h3,p{margin:0}h1{font-size:clamp(25px,4vw,34px);letter-spacing:-.04em;line-height:1.3;margin:12px 0 7px}h2{font-size:19px;margin:28px 0 12px}h3{font-size:16px}p{margin-top:8px}b{font-weight:650;color:#413197}
.summary,article,details{background:white;border:1px solid #e2e1ed;border-radius:14px;padding:20px}
.summary{border-top:4px solid #6b59de}.summary strong{color:#117552;font-size:26px;line-height:1.3;font-variant-numeric:tabular-nums}.row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 14px}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.wide{grid-column:1/-1}article p{font-size:14px;color:#46465c}code{font:12px/1.7 ui-monospace,monospace;color:#48416e}.codes code{background:#f2f0fb;display:inline-block;border-radius:5px;padding:2px 6px;margin:2px 0}
details{margin-top:10px;padding:0;overflow:hidden}summary{cursor:pointer;font-weight:600;padding:16px 20px;color:#373251}summary:hover{background:#f9f8ff}summary:focus-visible{outline:3px solid #6048d2;outline-offset:-4px}summary span{float:right;font-size:13px;color:#287458;font-weight:500}
ol,dl{margin:0;padding:0 20px 14px 48px}dl{padding-left:20px;overflow-wrap:anywhere}dd{margin:0 0 10px}li{font-size:14px;padding:6px;border-top:1px solid #eeeef5}li::marker{color:#76718e}
footer{margin-top:28px;color:#66657b;font-size:13px}
@media(max-width:650px){main{padding:24px 15px}.grid{grid-template-columns:1fr}.summary,article,summary{padding:16px}summary span{float:none;display:block;margin:3px 0 0 16px}ol{padding-left:38px}}
@media print{body{background:white;color:black;font-size:11pt}main{padding:0}article,.summary,li,summary{break-inside:avoid}h2,h3,summary{break-after:avoid}details{overflow:visible}details::details-content{display:block;content-visibility:visible}.grid{display:block}article{margin:0 0 10px}}
</style></head>
<body><main><header>
<div class="brand">Mira Studio　v${esc(report.version)}</div><h1>${name}验收报告</h1>
<div class="meta">${stamp(finished)} 完成 · 北京时间 · 本机临时测试环境</div>
</header>
<section class="summary"><div class="row"><strong>${esc(report.passed)} / ${esc(report.total)} 项通过</strong><span>用时 ${duration(Date.parse(finished) - Date.parse(started))}</span></div>
<p>失败 0 项　跳过 0 项　取消 0 项　待办 0 项</p>
<p class="meta">本次使用独立账号和样例数据，结果只代表本轮验收。${scope === 'all' ? '本机推理样例分别在直接调用和独立工作区内各执行一次。' : ''}当前服务状态请在「平台管理」查看。</p></section>
<h2>关键结果</h2><section class="grid">${evidence
    .filter((r) => r.test === 'combined')
    .map(proof)
    .join('')}${evidence
    .filter((r) => r.test !== 'combined')
    .map(proof)
    .join('')}</section>
<h2>逐项核对</h2>
<p class="meta">展开各项可查看检查内容。阶段耗时另加构建和环境准备时间，即为本次总用时。</p>
${stages.map((s) => `<details><summary>${esc(s.name)}<span>${esc(s.pass)} / ${esc(s.tests)} 通过 · ${duration(s.ms)}</span></summary><details><summary>执行文件 · ${esc(s.suite)} · ${s.files.length} 份</summary><ul>${s.files.map((f) => '<li>' + esc(f) + '</li>').join('')}</ul></details><ol>${s.cases.map((c) => `<li>${esc(c)}</li>`).join('')}</ol></details>`).join('')}
<details><summary>环境与文件校验值</summary><dl><dt>运行环境</dt><dd>${esc(report.platform)} · Node.js ${esc(report.node)}</dd><dt>开始时间</dt><dd>${stamp(started)}（北京时间）</dd>${hashes
    .filter(([, h]) => h)
    .map(([label, h]) => `<dt>${esc(label!)}</dt><dd><code>${esc(h!)}</code></dd>`)
    .join('')}</dl></details>
<footer>本报告由 Mira 验收程序从检查结果生成。企业真实数据、生产环境容量和多机容灾需另行验证。</footer>
</main></body></html>\n`
}
