import type { Action } from '@mira/domain/types'
import {
  handoverGaps,
  handoverSample,
  missingCell,
  type Handover,
  type HandoverField,
  type HandoverCells,
  type HandoverRow,
} from '@mira/domain/inbox'
import { allow, check, credential, fingerprint, number, text, uid } from '../../domain/core.ts'
import { day, forgetHandover, markSeen, type Feed, type InboxContext } from './inbox-data.ts'
import { emitEvent } from '../logs/public.ts'

const headers: [HandoverField, RegExp][] = [
  ['task', /^(?:交接|待办|工作)?(?:事项|内容|任务|任务内容|事项描述|工作内容)$/],
  ['owner', /^(?:经办人|负责人|责任人|执行人|办理人|接班人|责任人员)$/],
  ['time', /^(?:交接|截止|完成|计划|计划完成|预计完成|要求完成|办理)?(?:日期|时间|期限)$/],
  ['reviewer', /^(?:复核人|确认人|验收人|复查人)$/],
]
const limit = 1000
const invalid = '表格格式有误，请核对引号、换行与分隔符，或下载示例表重新填写'
type Line = { line: number; cells: string[] }

// CSV records can contain line breaks and doubled quotes. Never use the
// preceding row as a fallback for an empty or shorter record.
function csvLines(data: string, separator: string): Line[] {
  const rows: Line[] = []
  let line = 1,
    start = 1,
    cells: string[] = [],
    value = '',
    quoted = false,
    ended = false
  for (let i = 0; i <= data.length; ++i) {
    const c = data[i] ?? '\n'
    if (quoted) {
      if (c === '"') {
        if (data[i + 1] === '"') {
          value += '"'
          i++
        } else {
          quoted = false
          ended = true
        }
      } else {
        if (c === '\n') ++line
        value += c
      }
    } else if (c === separator || c === '\n') {
      cells.push(value.trim())
      value = ''
      ended = false
      if (c === '\n') {
        if (cells.some(Boolean)) rows.push({ line: start, cells })
        start = ++line
        cells = []
      }
    } else if (c === '"' && !value.trim() && !ended) {
      value = ''
      quoted = true
    } else {
      check(c !== '"' && (!ended || !c.trim()), invalid)
      value += c
    }
  }
  check(!quoted, invalid)
  return rows
}
function sheets(name: string, data: string) {
  if (!/\.xlsx$/i.test(name)) {
    const header = data.split('\n', 1)[0]
    const sep =
      /\.tsv$/i.test(name) || header.includes('\t')
        ? '\t'
        : header.includes(';') && !header.includes(',')
          ? ';'
          : ','
    return [csvLines(data, sep)]
  }
  // apps/web/src/shared/files/sheet.ts already extracts visible cells and neutralizes formulas.
  const result: Line[][] = []
  let line = 0
  for (const row of data.split('\n')) {
    if (/^【工作表 · [^\t]*】$/.test(row)) {
      result.push([])
      line = 0
      continue
    }
    line++
    if (!row.trim()) continue
    const current = result.at(-1)
    check(current, invalid)
    check(
      row !== '【缺少公式计算结果】',
      '第 ' + result.length + ' 张表第 ' + line + ' 行缺少公式计算结果，请在 Excel 重新计算后保存',
    )
    current.push({ line, cells: row.split('\t').map((c) => c.trim()) })
  }
  return result
}
function noCredentials(value: string) {
  const content = value.normalize('NFKC')
  check(
    !credential.test(content) &&
      !/(?:密码|密钥|令牌|凭据|password|authorization|access[_-]?token|api[_-]?key|client[_-]?secret|cookie)\s*[:=]\s*\S+/iu.test(
        content,
      ),
    '交接表不能包含密钥或访问凭据，请移除后重试',
  )
}
function clean(value: string) {
  check(
    value.length <= 500 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value),
    '每格限 500 字，请移除异常字符后重试',
  )
  noCredentials(value)
  return value
}
function parseFile(x: Action) {
  const sample = x.sample === true
  check(sample ? !x.file : x.file && !x.file.origin && !x.file.origins, '只支持新上传的交接表或本站示例')
  const name = sample ? '交接表示例.csv' : clean(text(x.file?.name, 120))
  check(!/[\\/]/.test(name) && /\.(csv|tsv|xlsx)$/i.test(name), '请上传 CSV、TSV 或 Excel 工作簿（.xlsx）')
  const data = sample ? handoverSample.map((r) => r.join(',')).join('\n') : x.file?.text
  check(
    typeof data === 'string' && data.length > 0 && data.length <= 100000 && !data.includes('\0'),
    '请上传有内容且不超过 10 万字的交接表',
  )
  noCredentials(data)
  const rows: HandoverRow[] = []
  let reviewer = false
  for (const [index, sheet] of sheets(name, data.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')).entries()) {
    const [first, ...records] = sheet
    const columns = new Map<HandoverField, number>()
    first?.cells.forEach((v, i) => {
      const f = headers.find(([, re]) => re.test(v.replace(/\s/g, '')))?.[0]
      if (!f) return
      check(!columns.has(f), '发现同类表头重复，请每类只保留一列')
      columns.set(f, i)
    })
    check(columns.has('task'), '第 ' + (index + 1) + ' 张表缺少「事项」或「任务」表头，请对照示例表修改')
    if (index) check(reviewer === columns.has('reviewer'), '多个工作表请统一是否包含「复核人」列')
    reviewer = columns.has('reviewer')
    for (const { line, cells } of records) {
      check(
        cells.length <= first.cells.length || cells.slice(first.cells.length).every((c) => !c),
        '第 ' + (index + 1) + ' 张表第 ' + line + ' 行超出表头范围，请检查分隔符',
      )
      const original: HandoverCells = {}
      for (const [key, col] of columns) original[key] = clean(cells[col] || '')
      check(Object.values(original).some(Boolean), '有数据行无法识别交接字段，请对照示例表检查各列')
      check(rows.length < limit, '一次最多整理 ' + limit + ' 条事项，请拆分后上传')
      rows.push({ sheet: index + 1, line, original, added: {} })
    }
  }
  check(rows.length, '未找到交接事项，请在表头下填写数据')
  const fields: HandoverField[] = ['task', 'owner', 'time']
  if (reviewer) fields.push('reviewer')
  return { sample, name, fields, rows }
}

function originalStamp(h: Pick<Handover, 'sample' | 'name' | 'fields' | 'rows'>) {
  return fingerprint([h.sample, h.name, h.fields, h.rows.map((r) => [r.sheet, r.line, r.original])])
}

export function handoverTodos(feed: Feed) {
  const { store, team, me, scope, now, add, countOnly } = feed
  for (const r of store.db
    .prepare(
      `SELECT id,updated,expires,json_extract(body,'$.completed') AS completed,
      json_extract(body,'$.sample') AS sample FROM inboxHandovers
      WHERE team=? AND user=? AND scope=? AND expires>? AND (?=0 OR json_extract(body,'$.completed') IS NULL)
      ORDER BY updated DESC`,
    )
    .all(team.id, me.id, scope, now, Number(countOnly))) {
    add({
      key: 'handover/' + r.id,
      path: 'home/handover/' + r.id,
      category: r.completed ? 'handover' : 'input',
      status: r.completed ? 'done' : undefined,
      title: (r.sample ? '示例 · ' : '') + '交接表 · ' + String(r.id).slice(-5),
      action: r.completed ? '查看与导出' : '补充并核对',
      at: Number(r.updated),
      due: r.completed ? undefined : Number(r.expires),
    })
  }
}
function load(ctx: InboxContext, x: Action) {
  const { store, team, me, scope, now } = ctx
  const row = store.db
    .prepare('SELECT body FROM inboxHandovers WHERE id=? AND team=? AND user=? AND scope=? AND expires>?')
    .get(text(x.id), team.id, me.id, scope, now)
  allow(row, '交接表已失效或当前无权查看，请重新上传')
  return JSON.parse(String(row.body)) as Handover
}
export function handoverAction(ctx: InboxContext, x: Action) {
  const { store, team, me, scope, now } = ctx
  return store.atomic(() => {
    if (x.op === 'handover.create') {
      const nonce = text(x.nonce, 80, 8)
      check(/^[\w-]+$/.test(nonce), '请重新选择文件')
      const parsed = parseFile(x)
      const existing = store.db
        .prepare('SELECT id FROM inboxHandovers WHERE team=? AND user=? AND scope=? AND nonce=?')
        .get(team.id, me.id, scope, nonce)
      if (existing) {
        const item = load(ctx, { op: 'handover.get', id: existing.id })
        check(originalStamp(item) === originalStamp(parsed), '这次上传的内容已变化，请重新选择文件', 409)
        return item
      }
      const item: Handover = { id: uid(), rev: 1, at: now, expires: now + 30 * day, ...parsed }
      store.db
        .prepare('INSERT INTO inboxHandovers VALUES(?,?,?,?,?,?,?,?)')
        .run(item.id, team.id, me.id, scope, nonce, now, item.expires, JSON.stringify(item))
      return item
    }
    const item = load(ctx, x)
    if (x.op === 'handover.verify') return { rev: item.rev }
    if (x.op === 'handover.get') return item
    check(item.rev === x.rev, '交接表已更新，请重新打开再操作', 409)
    if (x.op === 'handover.delete') {
      forgetHandover(store, team.id, me.id, scope, item.id)
      store.db
        .prepare('DELETE FROM inboxHandovers WHERE team=? AND user=? AND scope=? AND id=?')
        .run(team.id, me.id, scope, item.id)
      return { ok: true }
    }
    if (x.op === 'handover.export') {
      check(item.completed, '请先补齐缺项并确认结果')
      // The server can verify release to the member, not completion of a
      // browser download. No file name, content or direct document id in logs.
      emitEvent(store, team.id, {
        id: uid(),
        kind: 'audit',
        source: 'inbox',
        status: 'allowed',
        code: 'EXPORT',
        actor: me.id,
        owner: me.id,
        at: now,
        count: item.rows.length,
        fields: ['attachment'],
        delivery: 'unknown',
      })
      return item
    }
    check(x.op === 'handover.save' || x.op === 'handover.complete', '不支持的交接表操作')
    check(!item.completed, '已确认的交接表不能改写，请重新上传')
    const edits = x.edits ?? []
    check(Array.isArray(edits) && edits.length <= item.rows.length * item.fields.length, '请检查补充内容')
    for (const change of edits) {
      const row = item.rows[number(change?.index, item.rows.length - 1, 0)]
      const field: HandoverField = change.field
      check(
        item.fields.includes(field) && missingCell(row.original[field]),
        '仅可补充空缺字段，原表内容不能覆盖',
      )
      row.added[field] = clean(text(change.value, 500, 0))
    }
    if (x.op === 'handover.complete') {
      check(
        handoverGaps(item).every((g) => !missingCell(item.rows[g.index].added[g.field])),
        '还有缺项，请先补齐再确认',
      )
      item.completed = now
      markSeen(ctx, 'guide', 'hidden')
    }
    item.rev++
    check(JSON.stringify(item.rows).length <= 300000, '补充内容过长，请精简后再保存')
    store.db
      .prepare('UPDATE inboxHandovers SET updated=?,body=? WHERE team=? AND user=? AND scope=? AND id=?')
      .run(now, JSON.stringify(item), team.id, me.id, scope, item.id)
    return item
  })
}
