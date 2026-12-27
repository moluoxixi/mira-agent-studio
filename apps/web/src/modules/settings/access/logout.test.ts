import assert from 'node:assert/strict'
import test from 'node:test'
import { exitReceipt, loginNotice } from './logout.ts'

test('应用设备退出只确认本设备，不宣称浏览器或其他设备已退出', () => {
  assert.match(exitReceipt({ local: true, enterprise: false }, false).message, /单点登录可能仍有效/)
  const receipt = {
    local: true,
    enterprise: true,
    scope: 'application_device',
    endSessionUrl: 'http://127.0.0.1:9853/session/end',
  }
  const info = exitReceipt(receipt, true)
  assert.equal(info.href, receipt.endSessionUrl)
  assert.match(info.message, /本设备/)
  assert.equal(exitReceipt({ ...receipt, scope: 'other' }, true).href, undefined)
  assert.equal(exitReceipt({ ...receipt, endSessionUrl: 'http://invalid.test/logout' }, true).href, undefined)
  assert.equal(
    exitReceipt({ ...receipt, endSessionUrl: 'https://invalid.test/?returnTo=x' }, true).href,
    undefined,
  )
  assert.throws(() => exitReceipt({ local: false }, true))
})
test('登录提示仅接受约定状态，不回显地址携带的内容', () => {
  assert.match(loginNotice('login-denied'), /未同意/)
  assert.match(loginNotice('login-failed'), /重新登录/)
  assert.equal(loginNotice('login-denied/unknown'), '')
})
