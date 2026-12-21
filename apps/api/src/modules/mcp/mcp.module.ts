import { Module } from '@nestjs/common'
import { discover } from './mcp.ts'

export const DISCOVER_SERVICE = Symbol('discover-service')

@Module({
  providers: [{ provide: DISCOVER_SERVICE, useValue: discover }],
  exports: [DISCOVER_SERVICE],
})
export class McpModule {}
