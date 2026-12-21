import { Module } from '@nestjs/common'
import { AuthoringController } from './authoring.controller.ts'
@Module({ controllers: [AuthoringController] })
export class AuthoringModule {}
