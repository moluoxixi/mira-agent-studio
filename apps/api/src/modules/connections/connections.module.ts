import { Module } from '@nestjs/common'
import { ConnectionsController } from './connections.controller.ts'
import { McpModule } from '../mcp/mcp.module.ts'
import { ModelsModule } from '../models/models.module.ts'

@Module({ imports: [McpModule, ModelsModule], controllers: [ConnectionsController] })
export class ConnectionsModule {}
