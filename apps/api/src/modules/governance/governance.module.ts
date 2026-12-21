import { Module } from '@nestjs/common'
import { GovernanceController } from './governance.controller.ts'
@Module({ controllers: [GovernanceController] })
export class GovernanceModule {}
