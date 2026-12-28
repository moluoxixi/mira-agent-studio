export type ExitReceipt = { message: string; href?: string }
export function issuerAddress(value: unknown) {
  if (typeof value !== 'string' || !URL.canParse(value)) return
  const url = new URL(value)
  if (url.username || url.password || url.hash) return
  if (
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  )
    return url
  return undefined
}
export function exitReceipt(result: Record<string, unknown>, enterprise: boolean): ExitReceipt {
  if (result.local !== true) throw Error('未能确认工作台退出，请重新检查登录状态')
  if (!enterprise || result.enterprise !== true || result.scope !== 'application_device')
    return { message: '已退出本工作台。企业单点登录可能仍有效。' }
  const address = issuerAddress(result.endSessionUrl)
  const href = address && !address.search ? address.href : undefined
  return {
    message:
      '已撤销本设备的工作台会话。' +
      (href
        ? '如需切换账号，请继续前往企业页面确认退出单点登录。'
        : '企业单点登录可能仍有效，请通过企业门户退出。'),
    href,
  }
}
export function loginNotice(path: string) {
  if (path === 'login-denied') return '你未同意此次访问。需要使用工作台时，可重新登录并核对访问范围。'
  if (path === 'login-failed') return '未能确认企业身份，请重新登录。如仍失败，请联系管理员检查企业接入。'
  return ''
}
