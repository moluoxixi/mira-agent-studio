import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest } from '../../apps/api/src/domain/core.ts'
import { publishWorker, retainWorker, workerTag } from '../../scripts/worker-pins.ts'

function machine(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-install-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const receipt = join(dir, 'worker.json')
  const before = { image: 'sha256:' + digest('original'), revision: digest('old') }
  const after = { image: 'sha256:' + digest('checked'), revision: digest('new') }
  const tags = new Map([
    [workerTag, before.image],
    ['candidate', after.image],
  ])
  writeFileSync(receipt, JSON.stringify(before))
  function docker([cmd, op, src, dest, ...args]: string[]) {
    assert.equal(cmd, 'image')
    if (op === 'inspect') return tags.get(src) || ([...tags.values()].includes(src) ? src : '')
    if (op === 'ls') {
      const filter = args.find((k) => k.startsWith('reference='))
      return filter ? tags.get(filter.slice(10)) || '' : [...tags.values()].join('\n')
    }
    assert.equal(op, 'tag')
    assert.ok([...tags.values()].includes(src))
    tags.set(dest, src)
    return ''
  }
  const active = () => JSON.parse(readFileSync(receipt, 'utf8'))
  return { dir, receipt, before, after, tags, docker, active }
}
test('ARCH-04 · 更换工作镜像前保留原编号和构建记录，重复切换不覆盖旧记录', (t) => {
  const { dir, receipt, before, after, tags, docker, active } = machine(t)
  publishWorker(receipt, after, docker)
  const label = retainWorker(dir, before, docker)
  assert.equal(tags.get(label), before.image)
  assert.equal(tags.get(workerTag), after.image)
  assert.deepEqual(active(), after)
  const folder = join(dir, 'rollback')
  assert.equal(readdirSync(folder).length, 1)
  assert.deepEqual(JSON.parse(readFileSync(join(folder, readdirSync(folder)[0]), 'utf8')), before)
  publishWorker(receipt, before, docker)
  assert.equal(tags.get(workerTag), before.image)
  assert.deepEqual(active(), before)
  assert.equal(readdirSync(folder).length, 2)
})
test('ARCH-04 · 镜像缺失、回退标签冲突或发布失败均不改写原安装记录', (t) => {
  const { dir, receipt, before, after, tags, docker, active } = machine(t)
  assert.throws(() => publishWorker(receipt, { ...after, image: 'sha256:' + digest('missing') }, docker))
  const label = retainWorker(dir, before, docker)
  tags.set(label, after.image)
  assert.throws(() => publishWorker(receipt, after, docker), /回退标签/)
  assert.equal(tags.get(label), after.image)
  assert.equal(tags.get(workerTag), before.image)
  tags.set(label, before.image)
  assert.throws(
    () =>
      publishWorker(receipt, after, (args) => {
        if (args[1] === 'tag' && args[3] === workerTag) throw Error('未能切换')
        return docker(args)
      }),
    /未能切换/,
  )
  assert.deepEqual(active(), before)
  assert.deepEqual(readdirSync(dir).sort(), ['rollback', 'worker.json'])
})
