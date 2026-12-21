import type { ApiField, ToolSpec } from '@mira/contracts/authoring'
import { parseDocument } from 'yaml'

export const fieldTypes = ['string', 'integer', 'number', 'boolean'] as const
export const blankSpec = (): ToolSpec => ({
  name: '',
  description: '',
  method: 'GET',
  path: '',
  inputs: [],
  outputs: [],
  errors: '',
  evidence: '',
  questions: [],
})
export const newField = (): ApiField => ({
  name: '',
  field: '',
  type: 'string',
  required: true,
  description: '',
})
function allowed(name: string) {
  return /^[A-Za-z_][\w-]{0,63}$/.test(name) && !['__proto__', 'constructor', 'prototype'].includes(name)
}
export function toolIssue(spec: ToolSpec) {
  if (!allowed(spec.name)) return '工具标识请用英文字母或下划线开头，只使用英文、数字、短横线和下划线'
  if (!spec.description.trim()) return '请说明工具的用途和调用条件'
  if (
    !['GET', 'POST'].includes(spec.method) ||
    !/^\/[A-Za-z0-9_./-]*$/.test(spec.path) ||
    /\/\/|\/\.\.?(?:\/|$)/.test(spec.path)
  )
    return '请使用明确的接口路径，例如 /inventory/lookup，暂不支持动态路径或查询串'
  if (spec.questions.length) return '请先补齐待确认信息，逐项核对并移除疑问'
  if (!spec.evidence.trim()) return '请记录接口依据或文档出处'
  if (!spec.outputs.length || !spec.outputs.some((f) => f.required))
    return '至少选择一个必需的返回字段以核对响应'
  if (!spec.errors.trim()) return '请说明接口异常及处理方式'
  for (const group of [spec.inputs, spec.outputs]) {
    if (group.length > 24) return '每组最多支持 24 个字段'
    if (
      new Set(group.map((f) => f.name)).size !== group.length ||
      new Set(group.map((f) => f.field)).size !== group.length
    )
      return '字段标识和映射在同一组内不能重复'
    for (const f of group) {
      if (!allowed(f.name) || !fieldTypes.includes(f.type)) return '请填写有效的字段标识和类型'
      if (!f.field.split('.').every(allowed) || (group === spec.inputs && f.field.includes('.')))
        return '请输入单层参数名，返回字段可以使用英文点号分隔的对象路径'
      if (
        /^(?:password|token|access_token|cookie|authorization|secret|api_?key|bearer)$/i.test(f.name) ||
        f.field
          .split('.')
          .some((k) => /^(password|token|access_token|cookie|authorization|secret|api_?key|bearer)$/i.test(k))
      )
        return '身份凭据由连接管理，不得作为工具参数或返回字段'
    }
  }
  return ''
}

export function toolSchema(spec: ToolSpec) {
  return {
    type: 'object' as const,
    properties: Object.fromEntries(
      spec.inputs.map((f) => [
        f.name,
        { type: f.type, description: f.description, ...(f.type === 'string' ? { maxLength: 2000 } : {}) },
      ]),
    ),
    required: spec.inputs.filter((f) => f.required).map((f) => f.name),
    additionalProperties: false,
  }
}

const hint = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
// Read the documented shape only. Do not dereference remote schemas, servers,
// examples or callbacks. Unsupported shapes are surfaced before activation.
export function openApiTools(input: string): ToolSpec[] {
  if (input.length > 300000) throw Error('接口说明过长，请选择要接入的部分')
  let data
  try {
    const doc = parseDocument(input, { schema: 'core', strict: true, uniqueKeys: true })
    if (doc.errors.length || doc.warnings.length) return []
    data = doc.toJS({ maxAliasCount: 0 })
  } catch {
    return []
  }
  if (!data?.paths || typeof data.paths !== 'object' || !String(data.openapi || '').startsWith('3.'))
    return []
  const tools: ToolSpec[] = []
  for (const [path, entry] of Object.entries<any>(data.paths)) {
    for (const method of ['GET', 'POST'] as const) {
      const op = entry?.[method.toLowerCase()]
      if (!op || typeof op !== 'object') continue
      if (tools.length >= 64) throw Error('最多选择 64 项接口，请先拆分说明')
      const spec = blankSpec()
      spec.name = hint(op.operationId, 64)
      spec.description = hint(op.summary || op.description)
      spec.method = method
      spec.path = path
      spec.evidence = [
        hint(data.info?.title),
        hint(data.info?.version),
        method + ' ' + path,
        spec.description,
      ]
        .filter(Boolean)
        .join(' · ')
        .slice(0, 600)
      const ask = (reason: string) => {
        if (!spec.questions.includes(reason)) spec.questions.push(reason)
      }
      const field = (
        list: ApiField[],
        key: string,
        schema: any,
        required: boolean,
        description?: string,
        parent = '',
      ) => {
        if (!fieldTypes.includes(schema?.type) || schema?.enum || schema?.format || schema?.nullable)
          ask('核对 ' + key + ' 的类型或额外约束')
        list.push({
          name: key,
          field: parent + key,
          type: fieldTypes.includes(schema?.type) ? schema.type : 'string',
          required,
          description: hint(description || schema?.description, 150),
        })
      }
      const params = [
        ...(Array.isArray(entry.parameters) ? entry.parameters : []),
        ...(Array.isArray(op.parameters) ? op.parameters : []),
      ]
      for (const p of params) {
        if (method !== 'GET' || p?.in !== 'query' || !p.name) {
          ask('有不支持的位置参数、头部或引用，需调整接口')
          continue
        }
        field(spec.inputs, hint(p.name, 64), p.schema, !!p.required, p.description)
      }
      if (op.requestBody) {
        const schema = op.requestBody.content?.['application/json']?.schema
        if (method !== 'POST' || !schema?.properties) ask('请核对 JSON 请求体或引用类型')
        else
          for (const [name, p] of Object.entries(schema.properties))
            field(spec.inputs, name, p, Array.isArray(schema.required) && schema.required.includes(name))
      }
      const responses = Object.entries<any>(op.responses || {})
      const success = responses.filter(([code]) => /^2\d\d$/.test(code))
      const result = success[0]?.[1]?.content?.['application/json']?.schema
      if (success.length !== 1 || !result?.properties) ask('请明确唯一成功响应的 JSON 对象及字段')
      if (result?.properties)
        for (const [key, p] of Object.entries(result.properties))
          field(spec.outputs, key, p, Array.isArray(result.required) && result.required.includes(key))
      spec.errors = responses
        .filter(([code]) => !/^2\d\d$/.test(code))
        .map(([code, box]) => [code, hint(box?.description)].join(' '))
        .join(' / ')
        .slice(0, 400)
      if (spec.inputs.length > 24 || spec.outputs.length > 24)
        throw Error('单个接口超过 24 个参数或返回字段，请拆分')
      tools.push(spec)
    }
  }
  return tools
}
