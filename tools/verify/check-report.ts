import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { renderReport, type Report } from './report.ts'
import {
  buildManifest,
  hash,
  matchesBuild,
  sourceDigest,
  webOutput,
  serverManifest,
} from '../build/fingerprint.ts'
import { check, AppError } from '@mira/server/guards'

try {
  // Reports are generated locally on demand and never bundled with the design.
  const file =
    process.argv[2] ||
    (existsSync('reports')
      ? readdirSync('reports')
          .filter((name) => /^验收-.*\.json$/i.test(name))
          .map((name) => 'reports/' + name)
          .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
      : undefined)
  check(file, '请指定一个已有的本机验收文件，例如 npm run report:check -- reports/文件名.json')
  check(/\.json$/i.test(file) && existsSync(file), '请指定验收报告的 JSON 文件')
  const report: Report = JSON.parse(readFileSync(file, 'utf8'))
  const page = file.replace(/\.json$/i, '.html')
  check(
    existsSync(page) && readFileSync(page, 'utf8') === renderReport(report),
    'HTML 文件与原始报告不一致或证据不完整',
  )
  check(
    report.sourceSha256 === sourceDigest() &&
      report.lockSha256 === hash('package-lock.json') &&
      report.imagesSha256 === hash('tools/deploy/stack/images.json'),
    '源码、测试、依赖或镜像清单有变化，请重新验收。',
  )
  console.log('报告、源码、测试、依赖锁和服务镜像清单一致。通过 ' + report.passed + ' 项。')
  if (report.uiFiles) {
    const dir = webOutput()
    if (!existsSync(dir)) console.log('未找到页面构建产物，未比对。')
    else {
      check(
        matchesBuild(report.uiFiles, buildManifest(dir)),
        '当前页面文件与验收结果不一致，请核对构建版本。',
      )
      console.log(
        '已核对页面产物，验收构建中的 ' +
          Object.keys(report.uiFiles).length +
          ' 份页面文件与当前安装逐一匹配。',
      )
    }
  }
  if (report.serverFiles) {
    const installed = serverManifest()
    if (!Object.keys(installed).length) console.log('未找到服务和共享包构建产物，未比对。')
    else {
      check(
        Object.entries(report.serverFiles).every(([k, v]) => installed[k] === v) &&
          Object.keys(installed).length === Object.keys(report.serverFiles).length,
        '本机服务或共享包构建与验收不一致。',
      )
      console.log('已核对服务和共享包构建 ' + Object.keys(installed).length + ' 份文件。')
    }
  }
  if (existsSync('.runtime/worker.json')) {
    const worker = JSON.parse(readFileSync('.runtime/worker.json', 'utf8'))
    check(
      worker.image === report.isolation.image && worker.revision === report.isolation.revision,
      '本机执行镜像或版本与报告不一致。',
    )
    console.log('本机执行镜像回执一致。')
  } else console.log('未找到执行镜像回执，未比对。')
} catch (e) {
  console.error(e instanceof AppError ? e.message : '无法核实报告，请检查文件格式和版本。')
  process.exitCode = 1
}
