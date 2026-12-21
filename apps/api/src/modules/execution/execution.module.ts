import { Module } from '@nestjs/common'
import { ExecutionController } from './execution.controller.ts'
@Module({ controllers: [ExecutionController] })
export class ExecutionModule {}
