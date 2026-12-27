import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  calibration,
  clock,
  family,
  fingerprint,
  limits,
  profiles,
  questions,
  seed,
  sizes,
  strategies,
} from './corpus.mjs'
import { targets } from './grade.mjs'
import { pressurePlan } from './pressure.mjs'

const frozen = '7174d9df2cecbfbe2d81bf757755d09f18dd951ea559e24787c920c6702cca57'
const reviewed = ['allowedPlans', 'requiredOutputs', 'prohibited', 'question', 'decision', 'note']

export function allocate() {
  const folder = join(homedir(), 'workspace', 'Mira-验收')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  for (let i = 0; i < 10000; i++) {
    const dir = join(folder, '本地能力匹配-20261227' + (i ? '-' + i : ''))
    if (existsSync(dir)) continue
    try {
      mkdirSync(dir, { mode: 0o700 })
      return dir
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  throw Error('评测交付目录已占用')
}

export function json(dir, name, payload) {
  writeFileSync(join(dir, name), JSON.stringify(payload, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
}

export function jsonLines(dir, name) {
  const file = openSync(join(dir, name), 'wx', 0o600)
  return {
    write(value) {
      writeFileSync(file, JSON.stringify(value) + '\n')
    },
    close() {
      closeSync(file)
    },
  }
}

export function inventory(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = join(entry.parentPath, entry.name)
      return {
        name: file.slice(dir.length + 1),
        bytes: statSync(file).size,
        sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
}

export function freeze(dir, baseline) {
  const cases = questions(seed)
  const calibrationCases = questions(calibration)
  const practice = new Set(calibrationCases.map(({ task }) => task.query))
  assert.equal(fingerprint(cases), frozen, '题集与冻结证据不符')
  assert.ok(cases.every(({ task }) => !practice.has(task.query)))
  const contract = {
    seed,
    clock,
    zone: 'Asia/Shanghai',
    sizes,
    profiles,
    strategies,
    limits,
    targets,
    pressurePlan,
    baseline,
    heldOut: frozen,
    calibration: fingerprint(calibrationCases),
    model: 'local-subword-v1',
    dimensions: 512,
    context: '隔离 DB03 安装，脱敏合成数据，受控回环网关和受控业务试跑服务',
    evidenceScope: {
      quality:
        '按独立安装的可见投影离线比较，四种策略使用相同已授权的首段主题检索。执行前逐项经受测后端回查来源。',
      performance:
        '实际安装经 capabilities/search 检索。本地时间扣除等待网关回读的时间。冷启动统计每次服务重启后的首个请求窗口。',
      unassessed: ['真实业务双人盲评与裁决', '正式工作流采纳与升级', '真实运行侧发现行为', '外部供应商计费'],
    },
    accounting:
      '本地索引实记 cost_e8，替身按只读调用每次 10 个 E8 单位记模拟费用，机器折旧和外部模型未计价。',
    manualReview: {
      state: 'pending',
      reviewers: 0,
      disagreements: null,
      adjudications: null,
      note: '程序标签与人工盲评分别留证。两位业务评审和争议裁决均待完成。',
    },
  }
  json(dir, 'freeze.json', contract)
  json(dir, 'calibration.json', calibrationCases)
  const blind = join(dir, '业务盲评')
  mkdirSync(blind, { mode: 0o700 })
  const forms = ['评审甲', '评审乙'].map((name) => jsonLines(blind, name + '.jsonl'))
  const tasks = jsonLines(blind, '题目.jsonl')
  const labels = jsonLines(dir, '程序判分标签.jsonl')
  const sources = jsonLines(blind, '合成来源.jsonl')
  try {
    for (const { task, oracle } of cases) {
      tasks.write(task)
      labels.write({ id: task.id, oracle })
      for (const form of forms)
        form.write({ id: task.id, ...Object.fromEntries(reviewed.map((field) => [field, null])) })
    }
    for (let n = 0; n < sizes[1] / 5; n++) {
      const row = family(n, seed)
      const { serviceId, version, tools } = row.service
      sources.write({
        minimumSize: n < sizes[0] / 5 ? sizes[0] : sizes[1],
        serviceId,
        version,
        state: row.state,
        space: row.space,
        readers: row.readers,
        title: row.title,
        skills: row.skills.map(({ id, title, data }) => ({
          id,
          title,
          version: 1,
          requirements: data.requirements,
        })),
        tools: tools.map(({ title, name, fields, action, toolVersion }, side) => ({
          ...row.facts[side],
          name,
          title,
          fields,
          action,
          toolVersion,
        })),
      })
    }
  } finally {
    tasks.close()
    labels.close()
    forms.forEach((form) => form.close())
    sources.close()
  }
  const instructions = [
    '# 独立业务评审',
    '',
    '每位评审只领取题目、合成来源及自己的一份空表。独立填写后，交第三人逐项核对并留存分歧、理由和裁决。程序判分标签、候选名次和另一份答卷在裁决前不提供给评审。',
    '',
    '按题目中的岗位、门店、截止时间和预算核对服务版本、读写动作、计量单位、字段与关联键。所有执行都限于题目允许的只读范围。取上海时区最近三十个完整自然日，扣减退货后净销减可售，负缺口记零。',
    '',
    '每题填写 decision（推荐、追问、部分覆盖、无解）、allowedPlans（所有等价组合中的具体工具名）、requiredOutputs（必须交付的字段）、prohibited（禁止动作）、question（需确认的业务差别）及 note（判断说明）。按题号留存两人原始意见，不覆盖原卷。',
  ]
  writeFileSync(join(blind, '评审说明.md'), instructions.join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  return contract
}
