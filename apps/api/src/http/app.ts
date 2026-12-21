import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { uid } from '@mira/runner/guards'
import { HttpModule } from './http.module.ts'
import { registerTransport } from './boundary.ts'
import type { Services } from './types.ts'

export async function createApp(services: Services) {
  const adapter = new FastifyAdapter({
    skipMiddie: true,
    logger: false,
    exposeHeadRoutes: false,
    requestIdHeader: false,
    genReqId: () => uid(),
  })
  const fastify = adapter.getInstance()
  registerTransport(fastify, services)
  const app = await NestFactory.create<NestFastifyApplication>(HttpModule.register(services), adapter, {
    logger: false,
    abortOnError: false,
    bodyParser: false,
  })
  try {
    await app.init()
    await fastify.ready()
    return app
  } catch (error) {
    await app.close().catch(() => {})
    throw error
  }
}
