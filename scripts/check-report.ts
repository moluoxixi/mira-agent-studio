import { readFileSync, existsSync } from 'node:fs'
import { renderReport, type Report } from './report.ts'
import { buildManifest, hash, matchesBuild, sourceDigest } from './fingerprint.ts'
import { check, AppError } from '../server/core.ts'

try {
  const file = process.argv[2] || 'docs/Mira功能验收.json'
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
      report.imagesSha256 === hash('deploy/stack/images.json'),
    '源码、测试、依赖或镜像清单有变化，请重新验收。',
  )
  console.log('报告、源码、测试、依赖锁和服务镜像清单一致。通过 ' + report.passed + ' 项。')
  if (report.uiFiles) {
    if (!existsSync('dist')) console.log('当前没有 dist 目录，未比对安装文件。')
    else {
      check(
        matchesBuild(report.uiFiles, buildManifest('dist')),
        'dist 页面文件与验收结果不一致，请核对构建版本。',
      )
      console.log('验收构建中的 ' + Object.keys(report.uiFiles).length + ' 份页面文件与当前安装逐一匹配。')
    }
  }
} catch (e) {
  console.error(e instanceof AppError ? e.message : '无法核实报告，请检查文件格式和版本。')
  process.exitCode = 1
}
