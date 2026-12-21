import { Module } from '@nestjs/common'
import { ActionsController } from './actions.controller.ts'
import { McpModule } from '../mcp/mcp.module.ts'

@Module({ imports: [McpModule], controllers: [ActionsController] })
export class ActionsModule {}
