import { Module } from '@nestjs/common'
import { EnterpriseController } from './enterprise.controller.ts'
import { PlatformController } from './platform.controller.ts'
@Module({ controllers: [PlatformController, EnterpriseController] })
export class PlatformModule {}
