import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { nextTick, ref } from 'vue'
import * as contract from '@mira/contracts/platform'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { requestId } from '../../../src/utils/request/platform.ts'
import * as sharing from '../../../src/modules/workbench/agent/sharing.ts'
import { visit, type Row } from '../../helpers/studio.ts'

const offer: contract.AgentGrant = {
  agentId: 'audit',
  basisId: 'one',
  version: 3,
  revision: 2,
  author: 'supplier',
  title: '核对员',
  digest: 'd'.repeat(64),
  targetKind: 'space',
  target: 'store',
  purpose: 'chat',
  fields: ['text', 'deliver'],
  payer: 'sponsor',
  sponsorSpace: 'accounts',
  sponsorship: 'pending',
  state: 'approved',
  expiresMs: Date.now() + 86400000,
}

function host(t: TestContext, space: string, post: (path: string, input: Row) => object) {
  const ui = visit(t, 'agents/sponsors', {})
  const principal = ref({ actor: 'approver', space })
  const { imports, read } = ui
  imports['@mira/contracts/platform'] = contract
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, principal, requestId, post }
  imports['modules/workbench/agent/sharing'] = sharing
  imports['modules/workbench/agent/client'] = read('modules/workbench/agent/client.ts')
  return { ...ui, principal }
}

test('X03 授予页排除提供和使用空间，切到个人直授撤掉指定收件，切回使用方不带代付字段', async (t) => {
  const calls: Row[] = []
  const { mount } = host(t, 'source', (path, body) => {
    assert.equal(path, '/api/v1/grants/issue')
    calls.push(body)
    const result: Row = { ...offer, ...body, state: 'pending', revision: 1 }
    if (body.payer !== 'sponsor') {
      delete result.sponsorship
      delete result.sponsorSpace
    }
    return result
  })
  const page = await mount('modules/workbench/agent/components/GrantRequest/index', {
    versions: [{ agentId: offer.agentId, version: offer.version, reviewId: 'candidate' }],
  })
  page.review.value = 'candidate'
  page.target.value = 'store'
  page.fields.value = ['text', 'deliver']
  page.payer.value = 'sponsor'
  page.expires.value = new Date(offer.expiresMs).toISOString()
  for (const space of ['source', 'store']) {
    page.sponsorSpace.value = space
    assert.match(page.reason.value, /代付/)
    await page.submit()
  }
  assert.equal(calls.length, 0)
  page.sponsorSpace.value = 'accounts'
  await nextTick()
  await page.submit()
  assert.equal(page.error.value, '')
  assert.equal(calls[0].sponsorSpace, 'accounts')
  assert.deepEqual(calls[0].fields, ['text', 'deliver'])
  page.kind.value = 'member'
  page.target.value = 'worker'
  page.payer.value = 'consumer'
  await nextTick()
  await page.submit()
  assert.equal(page.error.value, '')
  assert.deepEqual(calls[1].fields, ['text'])
  assert.ok(!('sponsorSpace' in calls[1]))
  assert.notEqual(calls[0].requestId, calls[1].requestId)
})

test('X03 代付负责人依原摘要和版本同意或终止，接收方不显示继续代付入口', async (t) => {
  let row = offer
  const requests: string[] = []
  const { mount, principal } = host(t, 'accounts', (path, body) => {
    if (path === '/api/v1/grants/sponsors') return { items: [row] }
    const action = path.split('/').at(-1)!
    requests.push(action)
    assert.deepEqual(body, {
      basisId: 'one',
      digest: offer.digest,
      expectedRevision: row.revision,
      requestId: body.requestId,
    })
    assert.ok(body.requestId)
    row = { ...row, sponsorship: action === 'sponsor' ? 'approved' : 'revoked', revision: row.revision + 1 }
    return row
  })
  const page = await mount('modules/workbench/agent/components/SharingBoard/index', { tab: 'sponsors' })
  assert.equal(page.error.value, '')
  assert.equal(page.rows.value.length, 1)
  for (const action of ['sponsor', 'unsponsor']) {
    assert.deepEqual(page.choices(row), [action])
    await page.prepare(row, action)
    await page.apply()
    assert.equal(page.error.value, '')
  }
  assert.deepEqual(requests, ['sponsor', 'unsponsor'])
  assert.deepEqual(page.choices(row), [])
  principal.value.space = 'store'
  assert.deepEqual(page.choices(offer), [])
  assert.match(page.unavailable(row, 'accept'), /代付已终止/)
  assert.match(page.unavailable(offer, 'accept'), /等待代付/)
})
