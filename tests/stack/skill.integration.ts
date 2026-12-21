import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { ListResourcesRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { Lab, listen, close, secret } from './engine.ts'
import { launch } from './web.ts'
import { digest } from '../../apps/api/src/domain/core.ts'
import { emptyConfig } from '@mira/domain/types'

test(
  '从临时本机 Git 对象与真实 MCP Skills 服务导入静态技能，验证中文附录、来源、摘要和授权后发布试用',
  { timeout: 160000 },
  async (t) => {
    const lab = new Lab(t)
    const key = secret()
    const markdown = readFileSync('examples/shift-audit/SKILL.md', 'utf8')
    const example = readFileSync('examples/shift-audit/references/交接示例.md', 'utf8')
    // Only a bare, temporary object store. No user repository, commit, remote or push.
    const repo = join(lab.root, 'sample.git')
    const env = { PATH: process.env.PATH, HOME: lab.root, GIT_CONFIG_NOSYSTEM: '1' }
    execFileSync('git', ['init', '--quiet', '--bare', repo], { env })
    const object = execFileSync('git', ['--git-dir', repo, 'hash-object', '-w', '--stdin'], {
      env,
      input: markdown,
      encoding: 'utf8',
    }).trim()
    assert.match(object, /^[0-9a-f]{40,64}$/)
    const raw = '/raw/' + object + '/SKILL.md'
    const uri = 'skill://inventory/shift-audit/SKILL.md'
    const ref = uri.replace('SKILL.md', 'references/' + encodeURIComponent('交接示例.md'))
    const texts = new Map([
      [uri, markdown],
      [ref, example],
      [uri.replace('SKILL.md', 'scripts/unused.txt'), '不应读取'],
    ])
    const reads: string[] = []
    let mismatch = false,
      negotiated = false
    const host = createServer(async (req, res) => {
      if (req.headers.authorization !== 'Bearer ' + key) {
        res.writeHead(401).end()
        return
      }
      if (req.url === raw && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/markdown' })
        res.end(execFileSync('git', ['--git-dir', repo, 'cat-file', 'blob', object], { env }))
        return
      }
      if (req.url !== '/mcp' || req.method !== 'POST') {
        res.writeHead(405).end()
        return
      }
      const mcp = new Server(
        { name: 'qa-skills', version: '1.0.0' },
        { capabilities: { resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } } },
      )
      mcp.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: [] }))
      mcp.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
        reads.push(params.uri)
        return { contents: [{ uri: params.uri, text: mismatch ? '变更后的正文' : texts.get(params.uri)! }] }
      })
      mcp.fallbackRequestHandler = async ({ method }) => {
        if (method !== 'skills/list') throw Error('不支持')
        return {
          resultType: 'complete',
          cacheScope: 'private',
          ttlMs: 0,
          skills: [
            {
              uri,
              frontmatter: { name: 'shift-audit', description: '交接复核' },
              resources: Array.from(texts, ([uri, value]) => ({
                uri,
                size: Buffer.byteLength(value),
                digest: 'sha256:' + digest(value),
              })),
            },
          ],
        }
      }
      try {
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        })
        res.on('close', () => {
          void mcp.close()
        })
        await mcp.connect(transport)
        await transport.handleRequest(req, res)
        if (mcp.getClientCapabilities()?.extensions?.['io.modelcontextprotocol/skills']) negotiated = true
      } catch {
        if (!res.headersSent) res.writeHead(503)
        res.end()
      }
    })
    const base = await listen(host)
    lab.after(() => close(host))
    const web = await launch(lab)
    const { call, act, state, job } = web.api(web.team)
    const git = await act({ op: 'connector.save', kind: 'skill', name: '核对技能', url: base + raw, key })
    const fromGit = await call('import', { op: 'get', source: git })
    assert.equal(fromGit.skill.slug, 'shift-audit')
    const service = await act({ op: 'connector.save', kind: 'mcp', name: '技能库', url: base + '/mcp', key })
    const id = await act({ op: 'service.add', source: service })
    const found = (await state()).team.services.find((s) => s.id === id)!
    assert.ok(found.offersSkills && negotiated)
    const input = { op: 'get', source: service }
    await call('import', input, 404)
    await act({ op: 'service.update', id, at: found.at, enabled: true, allowed: [], allowSkills: true })
    assert.equal((await call('import', input)).list[0].uri, uri)
    const pack = await call('import', { ...input, uri })
    assert.deepEqual(pack.skill, fromGit.skill)
    assert.deepEqual(pack.files, [{ name: 'references/交接示例.md', text: example.trim() }])
    assert.deepEqual(reads, [uri, ref])
    mismatch = true
    const failed = await call('import', { ...input, uri }, 400)
    assert.match(failed.message, /摘要/)
    const draft = { op: 'skill.save', ...pack.skill, scope: 'team', receipt: pack.receipt, files: pack.files }
    const skill = await act(draft)
    await call('action', draft, 404)
    await act({ ...draft, id: skill, v: 1, receipt: fromGit.receipt, files: fromGit.files })
    const versions = (await state()).team.skills.find((s) => s.id === skill)!.versions
    assert.ok(versions[0].origin?.includes('MCP') && versions[1].origin?.includes('Git'))
    assert.ok(versions.every((v) => v.origin?.includes(digest(markdown))))
    const agent = await act({
      op: 'agent.save',
      config: {
        ...emptyConfig('local'),
        name: '核对本次交接',
        prompt: '请按技能格式整理这次交接。',
        skills: [{ id: skill, v: 1 }],
      },
    })
    await act({ op: 'agent.publish', id: agent, rev: 1, note: '按 v1 复核', audience: 'team' })
    const answer = await job(
      await call('jobs', { op: 'send', agent, v: 1, text: '周一小陈整理衣架，林姐复核。' }),
    )
    assert.equal(answer.status, 'done', answer.error)
    assert.ok(answer.skills[0].endsWith('v1') && answer.answer.includes('小陈'))
    assert.ok(!JSON.stringify(answer).includes(key))
    assert.ok(web.db.runs(web.team)[0].isolation?.harnessCompleted)
  },
)
