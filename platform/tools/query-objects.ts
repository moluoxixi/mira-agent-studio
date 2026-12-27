// Build-time only. No query AST, identifier or predicate is accepted over the wire.
type ObjectSpec = Record<string, unknown>
const binary = new Set(['=', '<>', '<', '>', '<=', '>=', 'is', 'is not', '+', '-', '||','like','glob','match'])
const functions = new Set(['min', 'max', 'sum', 'count', 'coalesce', 'nullif', 'length', 'typeof', 'zeroblob', 'json_group_array','json_extract','json_array_length', 'json','json_type','json_valid','json_remove','json_object','json_set','bm25','substr','instr','lower'])
const types = /^(int|text|blob)\??$/

function requireShape(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid repository definition')
}
function object(value: unknown, allowed?: string): ObjectSpec {
  requireShape(value && typeof value === 'object' && !Array.isArray(value))
  if (allowed) requireShape(Object.keys(value).every(k => allowed.split(' ').includes(k)))
  return value as ObjectSpec
}
function list(value: unknown): unknown[] {
  requireShape(Array.isArray(value) && value.length)
  return value
}
function id(value: unknown): string {
  requireShape(typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_]*$/.test(value))
  return value
}
function qualified(value: string) {
  const parts = value.split('.')
  requireShape(parts.length <= 2)
  return parts.map(id).join('.')
}
function scoped(predicate: unknown): boolean {
  if (!Array.isArray(predicate)) return false
  const [op, field, param] = predicate
  if (op === 'and') return predicate.slice(1).some(scoped)
  if (op === 'or') return predicate.slice(1).every(scoped)
  if (op === 'in' && Array.isArray(field) && field[0] === 'tuple' && field[1] === 'tenant_id'
      && Array.isArray(param) && param[0] === 'query' && param[1]?.select?.[0] === 'tenant_id')
    return scoped(param[1].where)
  return op === '=' && typeof field === 'string' && /(^|\.)tenant_id$/.test(field) && param === ':tenantId'
}

// Lookups that establish identity, the unique installation row and its recovery ledger
// have no caller-selected tenant. They may only run under these exact operation names.
const installation = new Map(Object.entries({
  installation: 'm_installation', 'core.install': 'm_installation', 'core.installHono': 'm_installation',
  'core.reopen': 'm_installation', 'access.checkpoint': 'm_installation',
  'access.cut': 'm_recovery_action', 'access.unpublished': 'm_recovery_action',
  'access.append': 'm_recovery_action', 'access.journal': 'm_recovery_action',
  'access.journalRead': 'm_recovery_action', 'delivery.consume': 'm_platform_audit', 'kb.package': 'm_kb_package',
  'identity.attempt': 'm_signin_attempt', 'identity.session': 'm_login_session',
  'access.session': 'm_login_session', 'runtime.findReceipt': 'm_provider_resource',
}))

export function compile(source: unknown, name = '') {
  return build(source, name)
}

export function compileService(source: unknown, owner: string, tables: ReadonlySet<string>) {
  requireShape(['gateway','identity','portal','shared','api'].includes(owner) && tables.size)
  return build(source, owner, tables)
}

function build(source: unknown, name: string, tables?: ReadonlySet<string>) {
  const local = new Set<string>()
  function relation(value: unknown) {
    const key = id(value)
    requireShape(!tables || tables.has(key) || local.has(key))
    return key
  }
  const { params, mode, types: overrides, ...root } = object(source)
  const input = object(params)
  for (const [key, type] of Object.entries(input)) {
    id(key)
    requireShape(typeof type === 'string' && (types.test(type) || (tables && /^real\??$/.test(type))))
  }
  if (overrides) for (const [key, type] of Object.entries(object(overrides))) {
    id(key)
    requireShape(typeof type === 'string' && (types.test(type) || (tables && /^real\??$/.test(type))))
  }
  const bindings: string[] = []
  function expr(value: unknown): string {
    if (value === null) return 'NULL'
    if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
    if (typeof value === 'string') {
      if (!value.startsWith(':')) return qualified(value)
      const field = id(value.slice(1))
      requireShape(Object.hasOwn(input, field))
      bindings.push(field)
      return '?'
    }
    if (!Array.isArray(value)) {
      const literal = object(value, 'value').value
      requireShape(typeof literal === 'string' && !/[\0\r\n?]/.test(literal))
      return "'" + literal.replaceAll("'", "''") + "'"
    }
    const [op, ...args] = value
    requireShape(typeof op === 'string')
    const [first, second, third] = args
    const group = (sep: string) => '(' + args.map(expr).join(sep) + ')'
    if (op === 'cast' && args.length === 2) {
      requireShape(second === 'int' || second === 'text')
      return 'CAST(' + expr(first) + (second === 'int' ? ' AS INTEGER)' : ' AS TEXT)')
    }
    if (binary.has(op) && args.length === 2) return group(' ' + op.toUpperCase() + ' ')
    if (op === 'and' || op === 'or') {
      requireShape(args.length >= 2)
      return group(' ' + op.toUpperCase() + ' ')
    }
    if (op === 'tuple' && args.length >= 2) return group(', ')
    if (op === 'between' && args.length === 3)
      return '(' + expr(first) + ' BETWEEN ' + expr(second) + ' AND ' + expr(third) + ')'
    if (op === 'in' && args.length >= 2) {
      const item = expr(first)
      const set = Array.isArray(second) && second[0] === 'query' && args.length === 2
        ? statement(second[1]) : args.slice(1).map(expr).join(', ')
      return '(' + item + ' IN (' + set + '))'
    }
    if ((op === 'query' || op === 'exists') && args.length === 1)
      return (op === 'exists' ? 'EXISTS ' : '') + '(' + statement(first) + ')'
    if (op === 'not' && args.length === 1) return '(NOT ' + expr(first) + ')'
    if (op === 'distinct' && args.length === 1) return 'DISTINCT ' + expr(first)
    if (op === 'filter' && args.length === 2) return expr(first) + ' FILTER (WHERE ' + expr(second) + ')'
    if (op === 'case' && args.length === 3) {
      const base = first === null ? '' : ' ' + expr(first)
      const branches = list(second).map(branch => {
        const pair = list(branch)
        requireShape(pair.length === 2)
        return ' WHEN ' + expr(pair[0]) + ' THEN ' + expr(pair[1])
      })
      return 'CASE' + base + branches.join('') + ' ELSE ' + expr(third) + ' END'
    }
    if (op === 'count' && !args.length) return 'COUNT(*)'
    if (op === 'mira_audit_view' && tables && name === 'api' && args.length === 2) return op + group(', ')
    requireShape(functions.has(op) && args.length)
    return op.toUpperCase() + group(', ')
  }
  function table(raw: unknown) {
    if (typeof raw === 'string') return relation(raw)
    const alias = object(raw, 'table as each path query')
    if (alias.query) {
      requireShape(tables && !alias.table && !alias.each)
      return '(' + statement(alias.query) + ') AS ' + id(alias.as)
    }
    if ('each' in alias) {
      requireShape(!alias.table && (!alias.path || tables))
      const args = [expr(alias.each)]
      if (alias.path) args.push(expr(alias.path))
      return 'json_each(' + args.join(', ') + ')' + (alias.as ? ' AS ' + id(alias.as) : '')
    }
    return relation(alias.table) + ' AS ' + id(alias.as)
  }
  function assign(values: unknown) {
    const entries = Object.entries(object(values))
    requireShape(entries.length)
    return entries.map(([key, value]) => id(key) + ' = ' + expr(value)).join(', ')
  }
  function statement(raw: unknown): string {
    const q = object(raw)
    const words = []
    if (q.recursive) requireShape(tables && q.recursive === true && q.with)
    if (q.with) {
      const tables = list(q.with).map(item => {
        const cte = object(item, 'name fields values query')
        local.add(id(cte.name))
        if (cte.values) {
          requireShape(!cte.query && list(cte.fields).length === list(cte.values).length)
          return id(cte.name) + '(' + list(cte.fields).map(id).join(', ') + ') AS (VALUES (' +
            list(cte.values).map(expr).join(', ') + '))'
        }
        const fields = cte.fields ? '(' + list(cte.fields).map(id).join(', ') + ')' : ''
        return id(cte.name) + fields + ' AS (' + statement(cte.query) + ')'
      })
      words.push((q.recursive ? 'WITH RECURSIVE ' : 'WITH ') + tables.join(', '))
    }
    if (q.union) {
      object(q, 'with recursive union all order limit offset')
      requireShape(typeof q.all === 'boolean' && list(q.union).length >= 2)
      words.push(list(q.union).map(statement).join(q.all ? ' UNION ALL ' : ' UNION '))
    } else if (q.insert) {
      object(q, 'with recursive insert ignore replace values fields query conflict returning')
      const fields = q.values ? Object.keys(object(q.values)) : list(q.fields)
      requireShape(fields.length && (q.ignore === undefined || q.ignore === true))
      requireShape(q.replace === undefined || (tables && q.replace === true && !q.ignore && !q.conflict))
      words.push(q.ignore ? 'INSERT OR IGNORE INTO' : q.replace ? 'INSERT OR REPLACE INTO' : 'INSERT INTO', relation(q.insert) + '(' + fields.map(id).join(', ') + ')')
      if (q.values) {
        requireShape(!q.query && !q.fields)
        words.push('VALUES (' + Object.values(object(q.values)).map(expr).join(', ') + ')')
      } else words.push(statement(q.query))
      if (q.conflict) {
        const action = object(q.conflict, 'keys set where indexWhere')
        words.push('ON CONFLICT' + (action.keys ? '(' + list(action.keys).map(id).join(', ') + ')' : ''))
        if (action.indexWhere) {
          requireShape(tables && action.keys && Array.isArray(action.indexWhere))
          words.push('WHERE', expr(action.indexWhere))
        }
        if (action.set) {
          words.push('DO UPDATE SET', assign(action.set))
          if (action.where) words.push('WHERE', expr(action.where))
        } else {
          requireShape(!action.where)
          words.push('DO NOTHING')
        }
      }
    } else if (q.update || q.delete) {
      object(q, q.update ? 'with recursive update set where returning' : 'with recursive delete where returning')
      if (q.update) words.push('UPDATE', table(q.update), 'SET', assign(q.set))
      else words.push('DELETE FROM', relation(q.delete))
      requireShape(Array.isArray(q.where))
      words.push('WHERE', expr(q.where))
    } else {
      object(q, 'with recursive select distinct from joins where group having order limit offset')
      requireShape(q.distinct === undefined || q.distinct === true)
      words.push(q.distinct ? 'SELECT DISTINCT' : 'SELECT', list(q.select).map(field => {
        if (field && typeof field === 'object' && !Array.isArray(field) && 'as' in field) {
          const column = object(field, 'as expr')
          return expr(column.expr) + ' AS ' + id(column.as)
        }
        return expr(field)
      }).join(', '))
      if (q.from) words.push('FROM', table(q.from))
      if (q.joins) for (const raw of list(q.joins)) {
        const join = object(raw, 'left cross from using on')
        requireShape([join.cross, join.using, join.on].filter(Boolean).length === 1)
        requireShape((!join.left || join.left === true) && (!join.cross || join.cross === true))
        words.push(join.left ? 'LEFT JOIN' : join.cross ? 'CROSS JOIN' : 'JOIN', table(join.from))
        if (join.using) words.push('USING (' + list(join.using).map(id).join(', ') + ')')
        if (join.on) words.push('ON', expr(join.on))
      }
      if (q.where) words.push('WHERE', expr(q.where))
      if (q.group) words.push('GROUP BY', list(q.group).map(expr).join(', '))
      if (q.having) words.push('HAVING', expr(q.having))
    }
    if (q.union || q.select) {
      if (q.order) words.push('ORDER BY', list(q.order).map(field => {
        if (typeof field !== 'string') {
          const item = object(field, 'expr desc')
          requireShape(Array.isArray(item.expr) && typeof item.desc === 'boolean')
          return expr(item.expr) + (item.desc ? ' DESC' : '')
        }
        return field.startsWith('-') ? qualified(field.slice(1)) + ' DESC' : qualified(field)
      }).join(', '))
      if ('limit' in q) {
        requireShape((tables && q.limit === -1 && 'offset' in q) || (typeof q.limit === 'number' && q.limit > 0) ||
          (typeof q.limit === 'string' && q.limit.startsWith(':') && input[q.limit.slice(1)] === 'int'))
        words.push('LIMIT', expr(q.limit))
      }
      if ('offset' in q) {
        requireShape(tables && q.limit && ((typeof q.offset === 'number' && q.offset >= 0) ||
          (typeof q.offset === 'string' && q.offset.startsWith(':') && input[q.offset.slice(1)] === 'int')))
        words.push('OFFSET', expr(q.offset))
      }
    }
    if (q.returning) {
      requireShape(tables && (q.update || q.insert || q.delete))
      words.push('RETURNING', list(q.returning).map(id).join(', '))
    }
    return words.join(' ')
  }
  const sql = statement(root) + ';'
  requireShape(new Set(bindings).size === Object.keys(input).length)
  const tableName = root.from || root.update || root.insert || root.delete
  const scope = installation.get(name)
  if (tables) return { sql, bindings, mode }
  if (scope) {
    requireShape(scope === (typeof tableName === 'string' ? tableName : object(tableName).table))
  } else {
    const tenantCte = Array.isArray(root.with) && root.with.some(cte =>
      scoped(cte.query?.where) || cte.fields?.some((field: string, i: number) =>
        ['tenant', 'tenant_id'].includes(field) && cte.values[i] === ':tenantId'))
    requireShape(input.tenantId === 'text' && (scoped(root.where) || tenantCte ||
      (root.values && object(root.values).tenant_id === ':tenantId') ||
      (root.query && scoped(object(root.query).where))))
  }
  return { sql, bindings, mode }
}
