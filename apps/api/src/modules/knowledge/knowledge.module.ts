import { Module } from '@nestjs/common'
import { KnowledgeController } from './knowledge.controller.ts'
@Module({ controllers: [KnowledgeController] })
export class KnowledgeModule {}
