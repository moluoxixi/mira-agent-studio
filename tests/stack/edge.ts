import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { type Lab, listen, close, live } from './engine.ts'
export async function reserve(lab: Lab) {
  const reservation = createServer()
  const port = Number(new URL(await listen(reservation)).port)
  const release = () => close(reservation)
  lab.after(release)
  return { port, release }
}
export async function edge(lab: Lab, tls: { key: string; crt: string }) {
  const { key, crt } = tls
  const { port, release } = await reserve(lab)
  const origin = 'https://localhost:' + port
  async function start(local: string) {
    const cfg = (f: string) => readFileSync(new URL('../../deploy/stack/' + f, import.meta.url), 'utf8')
    const lines = (path: string) =>
      readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((v) => '      ' + v)
        .join('\n')
    const rules = cfg('apisix-routes.yaml.template')
      .replaceAll('__HOST__', 'localhost')
      .replaceAll('__AUTHORITY__', 'localhost:' + port)
      .replace('__UPSTREAM__', 'host.docker.internal:' + new URL(local).port)
      .replace('__CERT__', lines(crt))
      .replace('__KEY__', lines(key))
    const config = lab.file('config.yaml', cfg('apisix-config.yaml'), true)
    const route = lab.file('apisix.yaml', rules, true)
    await release()
    await lab.service('apisix', {
      ports: [9443],
      publish: { 9443: port },
      mem: 384,
      mounts: [
        [config, '/usr/local/apisix/conf/config.yaml'],
        [route, '/usr/local/apisix/conf/apisix.yaml'],
      ],
    })
    await live(origin, 55000)
  }
  return { origin, start }
}
