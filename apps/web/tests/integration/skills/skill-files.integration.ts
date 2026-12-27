import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { shallowRef } from 'vue'
import { zipSync, strToU8 } from 'fflate'
import * as skillFiles from '@mira/domain/skill-files'
import * as manifest from '@mira/domain/skill'
import * as declarations from '@mira/contracts/skills'
import * as capabilities from '@mira/contracts/capabilities'
const requirements: declarations.SkillRequirements = {
  schemaVersion: 1,
  vocabularyRevision: 1,
  confirmed: true,
  items: [],
}
import * as encoding from '../../../src/modules/resources/skills/documentBytes.ts'
import * as tree from '../../../src/modules/resources/skills/skillTree.ts'
import * as documents from '../../../src/modules/resources/skills/skillDocuments.ts'
import * as platformFiles from '../../../src/modules/resources/skills/platformFiles.ts'
import * as assets from '../../../src/modules/resources/catalog/assets.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { PlatformError, requestId, explain } from '../../../src/utils/request/platform.ts'
import { deferred, visit, type Row } from '../../helpers/studio.ts'

const file = { name: 'references/流程.md', text: '复核清单' }
function content(text: string) {
  return '---\nname: handoff\ndescription: 核对交接\n---\n' + text
}
const upload = (file: File) => ({ target: { files: [file] } })
const input = (text: string) => upload(new File([text], 'SKILL.md'))
async function workspace(t: TestContext, rights = ['read', 'draft', 'save'], path = 'skills/handoff') {
  const { mount, imports, read, browser, calls, studio } = visit(t, path)
  const soul = path.startsWith('souls/')
  const principal = shallowRef({ actor: 'owner', space: 'store', rights })
  const author = { id: 'handoff', title: '交接', author: 'owner', digest: 'a'.repeat(64) }
  const history = {
    ...author,
    requirements,
    state: 'published',
    revision: 1,
    manifest: content('历史版本'),
    files: [],
  }
  const published = [history]
  let draft: Row = {
    ...author,
    requirements,
    state: 'draft',
    revision: 2,
    manifest: content('原正文'),
    files: [file],
  }
  const api = {
    async post(url: string, body: Row = {}) {
      calls.push({ url, body })
      switch (url) {
        case '/api/v1/souls/list':
          return { items: [draft] }
        case '/api/v1/souls/draft':
          return { ...draft, body: '原角色职责' }
        case '/api/v1/skills/list':
          return { items: [...published, draft] }
        case '/api/v1/skills/read':
          return structuredClone(published.find((row) => row.revision === body.version))
        case '/api/v1/skills/draft':
          return structuredClone(draft)
        case '/api/v1/skills/save': {
          const files = new Map<string, Row>(draft.files.map((item: Row) => [item.name, item]))
          for (const name of body.deleted) files.delete(name)
          for (const item of body.files) files.set(item.name, item)
          draft = {
            ...draft,
            revision: draft.revision + 1,
            manifest: body.manifest,
            requirements: body.requirements,
            files: [...files.values()],
          }
          return { id: draft.id, revision: draft.revision, digest: draft.digest }
        }
        default:
          throw Error('未登记路径 ' + url)
      }
    },
    principal,
    PlatformError,
    requestId,
    explain,
    can: (right: string) =>
      principal.value.rights.some((name) => right === (soul ? 'souls.' : 'skills.') + name),
  }
  const prompt = t.mock.fn((_message: string) => true)
  Object.assign(browser, { confirm: prompt })
  imports['@mira/contracts/skills'] = declarations
  imports['@mira/contracts/capabilities'] = capabilities
  imports['@mira/domain/skill-files'] = skillFiles
  imports['@mira/domain/skill'] = manifest
  imports['modules/resources/skills/documentBytes'] = encoding
  imports['modules/resources/skills/skillTree'] = tree
  imports['modules/resources/skills/skillDocuments'] = documents
  imports['modules/resources/skills/platformFiles'] = platformFiles
  imports['utils/request/platform'] = api
  imports['composables/useOperation'] = { useOperation }
  imports['composables/useLatest'] = read('composables/useLatest.ts')
  imports['modules/resources/authoring/public'] = read(
    'modules/resources/authoring/composables/useResourceAction.ts',
  )
  imports['modules/resources/catalog/assets'] = assets
  imports['modules/resources/catalog/client'] = read('modules/resources/catalog/client.ts')
  imports['modules/resources/catalog/public'] = read('modules/resources/catalog/composables/useAssetDesk.ts')
  imports['modules/resources/skills/client'] = read('modules/resources/skills/client.ts')
  if (soul) {
    imports['modules/resources/prompts/client'] = read('modules/resources/prompts/client.ts')
    imports['modules/resources/prompts/soul'] = read('modules/resources/prompts/soul.ts')
  }
  const page = await mount(
    soul ? 'modules/resources/prompts/pages/platform/index' : 'modules/resources/skills/pages/platform/index',
  )
  const writes = () => calls.filter(({ url }) => url.endsWith('/save')).map(({ body }) => body)
  return { page, prompt, calls, writes, api, ui: studio.ui, published, mount }
}

async function comparisonWorkspace(t: TestContext) {
  const { page, api, published, mount, ui } = await workspace(t, ['read', 'diff', 'save'])
  const { desk } = page
  published.push({ ...published[0], revision: 3 }, { ...published[0], revision: 4 })
  await desk.refresh()
  const shelf = await mount('modules/resources/catalog/components/AssetShelf/index', { desk })
  return { desk, shelf, api, ui }
}

test('切换对比版本后丢弃迟到的差异，只显示重新核对的结果', async (t) => {
  const { desk, shelf, api } = await comparisonWorkspace(t)
  const later = deferred<assets.Compare>()
  const post = t.mock.method(api, 'post', () => later.promise)
  const pending = desk.compare()
  assert.deepEqual(post.mock.calls[0].arguments, [
    '/api/v1/skills/diff',
    { id: 'handoff', before: 3, after: 4 },
  ])
  shelf.before.value = 1
  later.resolve({ changed: ['旧结果'], removed: [] })
  await pending
  assert.equal(desk.diff, undefined)
  const current = { changed: ['新结果'], removed: [] }
  post.mock.mockImplementationOnce(async () => current)
  await desk.compare()
  assert.deepEqual(post.mock.calls[1].arguments, [
    '/api/v1/skills/diff',
    { id: 'handoff', before: 1, after: 4 },
  ])
  assert.deepEqual(desk.diff, current)
  shelf.before.value = 3
  assert.equal(desk.diff, undefined)
})

test('对比版本往返后忽略旧请求的报错，当前请求仍提示失败', async (t) => {
  const { desk, shelf, api } = await comparisonWorkspace(t)
  const later = deferred<assets.Compare>()
  t.mock.method(api, 'post', () => later.promise)
  const pending = desk.compare()
  shelf.before.value = 1
  shelf.before.value = 3
  later.reject(new Error('版本核对失败'))
  await pending
  assert.equal(desk.op.error, '')
  await desk.compare()
  assert.equal(desk.op.error, '版本核对失败')
})

test('撤销核对权限后清除已显示的差异，拒绝迟到结果与再次核对', async (t) => {
  for (const inFlight of [true, false]) {
    const { desk, api } = await comparisonWorkspace(t)
    const later = deferred<assets.Compare>()
    const post = t.mock.method(api, 'post', () => later.promise)
    const pending = desk.compare()
    later.resolve({ changed: ['交接.md'], removed: [] })
    if (!inFlight) {
      await pending
      assert.ok(desk.diff)
    }
    api.principal.value = { ...api.principal.value, rights: ['read'] }
    await pending
    assert.equal(desk.diff, undefined)
    await desk.compare()
    assert.equal(post.mock.callCount(), 1)
  }
})

test('相同作者切换空间后不能用原页面的版本号重新核对', async (t) => {
  const { desk, api } = await comparisonWorkspace(t)
  const post = t.mock.method(api, 'post', async () => ({ changed: [], removed: [] }))
  api.principal.value = { ...api.principal.value, space: 'another' }
  await desk.compare()
  assert.equal(post.mock.callCount(), 0)
  assert.match(desk.op.error, /工作空间已切换/)
})

test('名称改动触发离开保护并阻止核对，恢复后操作期间和只读时不能改名', async (t) => {
  const { desk, shelf, api, ui } = await comparisonWorkspace(t)
  const post = t.mock.method(api, 'post', async () => ({ changed: [], removed: [] }))
  shelf.title.value = '交接草稿'
  assert.equal(desk.title, '交接草稿')
  assert.ok(ui.dirty)
  await desk.compare()
  assert.equal(post.mock.callCount(), 0)
  shelf.title.value = '交接'
  assert.equal(ui.dirty, false)
  const pending = desk.compare()
  shelf.title.value = '操作中'
  await pending
  assert.equal(post.mock.callCount(), 1)
  assert.equal(desk.title, '交接')
  api.principal.value = { ...api.principal.value, rights: ['read'] }
  shelf.title.value = '只读'
  assert.equal(desk.title, '交接')
})

test('只导入同名 SKILL.md 保留配套文件，保存只提交实际改动', async (t) => {
  const { page, writes, ui } = await workspace(t)
  assert.equal(page.desk.op.error, '')
  await page.upload(input(content('新正文')), 'package')
  assert.deepEqual(page.snapshot.value.files, [file])
  assert.ok(ui.dirty)
  await page.save()
  assert.equal(page.desk.op.error, '')
  const [body] = writes()
  assert.equal(body.expectedRevision, 2)
  assert.equal(body.manifest, content('新正文'))
  assert.deepEqual(body.requirements, { ...requirements, confirmed: false })
  assert.deepEqual(body.files, [])
  assert.deepEqual(body.deleted, [])
  assert.equal(page.desk.selected.revision, 3)
  assert.deepEqual(page.snapshot.value.files, [file])
  assert.equal(ui.dirty, false)
})
test('整体导入列出受影响文件，取消不覆盖；确认后仅在新草稿移除', async (t) => {
  const { page, prompt, writes } = await workspace(t)
  const bytes = platformFiles.packSnapshot({ manifest: content('整包'), requirements, files: [] })
  const pkg = () => upload(new File([bytes], 'handoff.zip'))
  prompt.mock.mockImplementationOnce(() => false)
  await page.upload(pkg(), 'package')
  assert.match(prompt.mock.calls[0].arguments[0], /references\/流程.md/)
  assert.equal(page.editor.value, content('原正文'))
  assert.deepEqual(page.snapshot.value.files, [file])
  await page.upload(pkg(), 'package')
  assert.deepEqual(page.removed.value, [file.name])
  assert.deepEqual(page.saved.value.files, [file])
  assert.deepEqual(writes(), [])
  await page.save()
  assert.deepEqual(writes()[0].deleted, [file.name])
})
test('异名正文导入须确认移除旧文件，不合规包保持原稿', async (t) => {
  const { page, prompt, writes } = await workspace(t)
  prompt.mock.mockImplementationOnce(() => false)
  await page.upload(input(content('其他内容').replace('handoff', 'other')), 'package')
  assert.match(prompt.mock.calls[0].arguments[0], /references\/流程.md/)
  const bytes = new Uint8Array(zipSync({ 'SKILL.md': strToU8(content('新正文')), '.hidden': strToU8('no') }))
  await page.upload(upload(new File([bytes], 'bad.zip')), 'package')
  assert.match(page.desk.op.error, /路径不合规/)
  assert.equal(page.editor.value, content('原正文'))
  assert.equal(page.desk.changed, false)
  assert.deepEqual(writes(), [])
})
test('技能地址过期时不读取首条可见技能', async (t) => {
  const { page, calls } = await workspace(t, undefined, 'skills/missing')
  assert.match(page.desk.op.error, /不可见/)
  assert.deepEqual(
    calls.map((x) => x.url),
    ['/api/v1/skills/list'],
  )
  assert.equal(page.editor.value, '')
  assert.equal(page.desk.active, false)
})
test('同名空间往返或退出页面不接收迟到的文件内容', async (t) => {
  for (const close of [true, false]) {
    const { page, api, writes } = await workspace(t)
    const later = deferred<ArrayBuffer>()
    const part = new File(['新文件'], 'file.txt')
    t.mock.method(part, 'arrayBuffer', () => later.promise)
    const pending = page.upload(upload(part), 'files')
    if (close) page.unmount()
    else {
      api.principal.value = { ...api.principal.value, space: 'another' }
      api.principal.value = { ...api.principal.value, space: 'store' }
    }
    later.resolve(new TextEncoder().encode('迟到').buffer)
    await pending
    assert.deepEqual(page.snapshot.value.files, [file])
    assert.deepEqual(writes(), [])
  }
})
test('只有读取权时可选历史版本，不能替换或保存内容', async (t) => {
  const { page, writes, calls } = await workspace(t, ['read', 'draft'])
  assert.equal(page.desk.readonly, true)
  await page.upload(input(content('替换')), 'package')
  assert.equal(page.editor.value, content('原正文'))
  await page.desk.open(page.desk.versions[0])
  assert.equal(page.editor.value, content('历史版本'))
  assert.deepEqual(page.snapshot.value.files, [])
  assert.equal(page.desk.readonly, true)
  await page.save()
  assert.equal(
    calls.some((x) => x.url.endsWith('/export')),
    false,
  )
  assert.deepEqual(writes(), [])
})
test('只可查看技能清单时没有正文或文件，在草稿和历史版本之间切换也不读取', async (t) => {
  const { page, calls } = await workspace(t, [])
  assert.equal(page.desk.active, false)
  await page.desk.open(page.desk.versions[0])
  assert.deepEqual(
    calls.map((x) => x.url),
    ['/api/v1/skills/list'],
  )
  assert.equal(page.editor.value, '')
  assert.deepEqual(page.snapshot.value.files, [])
})
test('编辑、移除和新建文件不影响已保存内容，拒绝非法路径', async (t) => {
  const { page, prompt, writes } = await workspace(t)
  page.select(file.name)
  page.editor.value = '本地修改'
  assert.deepEqual(page.saved.value.files, [file])
  prompt.mock.mockImplementationOnce(() => false)
  page.remove()
  assert.equal(page.editor.value, '本地修改')
  page.remove()
  page.newPath.value = '../failed'
  page.create()
  assert.deepEqual(page.snapshot.value.files, [])
  page.newPath.value = 'references/接手说明.md'
  page.create()
  page.editor.value = '交接步骤'
  await page.save()
  assert.deepEqual(writes()[0].files, [{ name: 'references/接手说明.md', text: '交接步骤' }])
  assert.deepEqual(writes()[0].deleted, [file.name])
})

test('表单继续编辑后取消切换保留本地草稿；历史版本回包修订不符时清空原稿', async (t) => {
  const { page, prompt, api } = await workspace(t)
  page.editor.value = content('未保存')
  const earlier = page.desk.versions[0]
  prompt.mock.mockImplementationOnce(() => false)
  await page.desk.open(earlier)
  assert.equal(page.editor.value, content('未保存'))
  const original = api.post
  api.post = async (url, body) => ({ ...(await original(url, body)), revision: 3 })
  await page.desk.open(earlier)
  assert.match(page.desk.op.error, /版本或文件清单已变化/)
  assert.equal(page.editor.value, '')
  assert.deepEqual(page.snapshot.value.files, [])
  assert.equal(page.desk.active, false)
})
test('保存响应中断后需按原号手动核对，保持同一批文件更新', async (t) => {
  const { page, api, writes } = await workspace(t)
  const original = api.post
  const attempts: Row[] = []
  let receipt: Awaited<ReturnType<typeof original>>
  api.post = async (url, body) => {
    if (!url.endsWith('/save') || !body) return original(url, body)
    attempts.push(body)
    if (attempts.length === 1) {
      receipt = await original(url, body)
      throw new TypeError('offline')
    }
    if (attempts.length === 2) throw new PlatformError(409, 'DELIVERY_UNKNOWN')
    return receipt
  }
  page.editor.value = content('保存重试')
  await page.save()
  assert.match(page.desk.op.reason, /原操作号/)
  await page.save()
  assert.equal(attempts.length, 1)
  await page.desk.op.retry()
  assert.equal(page.desk.op.key, attempts[0].requestId)
  assert.equal(page.desk.op.success, '')
  await page.desk.op.retry()
  assert.equal('lookupOnly' in attempts[0], false)
  assert.deepEqual(attempts.slice(1), Array(2).fill({ ...attempts[0], lookupOnly: true }))
  assert.equal(writes().length, 1)
  assert.equal(page.desk.op.key, undefined)
  assert.equal(page.desk.changed, false)
})

test('角色保存、导入与两类发布未到达时只查原单，不能再次写入或提示成功', async (t) => {
  for (const path of ['souls/save', 'souls/import', 'souls/publish', 'skills/publish']) {
    const [kind, action] = path.split('/')
    const { page, api } = await workspace(
      t,
      ['read', 'draft', 'save', 'import', 'publish'],
      kind + '/handoff',
    )
    const post = t.mock.method(api, 'post', async () => {
      throw new PlatformError(409, 'DELIVERY_UNKNOWN')
    })
    if (action === 'import') await page.pick(upload(new File(['新角色职责'], 'SOUL.md')))
    if (action === 'save') page.body.value = '新角色职责'
    const submit = () => (action === 'publish' ? page.desk.publish() : page.save())
    await submit()
    const { op } = page.desk
    assert.ok(op.key, path)
    await submit()
    await op.retry()
    await op.retry()
    const [first, ...checks] = post.mock.calls.map((call) => call.arguments)
    const [url, body] = first
    assert.equal(url, '/api/v1/' + path)
    assert.ok(body && !('lookupOnly' in body))
    assert.equal(op.key, body.requestId)
    assert.equal(op.success, '')
    assert.deepEqual(checks, Array(2).fill([url, { ...body, lookupOnly: true }]))
  }
})

test('技能保存已取得回执而刷新中断，按原文查回执后再刷新', async (t) => {
  const { page, api, writes } = await workspace(t)
  const original = api.post
  const attempts: Row[] = []
  let receipt: Awaited<ReturnType<typeof original>>
  let interrupted = false
  api.post = async (url, body) => {
    if (url.endsWith('/save') && body) {
      attempts.push(body)
      if (attempts.length === 1) receipt = await original(url, body)
      return receipt
    }
    if (url.endsWith('/list') && !interrupted) {
      interrupted = true
      throw new TypeError('offline')
    }
    return original(url, body)
  }
  page.editor.value = content('刷新前保存')
  await page.save()
  assert.equal(page.desk.op.key, attempts[0].requestId)
  assert.equal(page.desk.op.success, '')
  await page.desk.op.retry()
  assert.deepEqual(attempts[1], { ...attempts[0], lookupOnly: true })
  assert.equal(writes().length, 1)
  assert.equal(page.desk.selected.revision, 3)
  assert.equal(page.desk.op.key, undefined)
})
