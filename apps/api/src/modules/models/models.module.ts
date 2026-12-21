import { Module } from '@nestjs/common'
import { probeModel } from './probe.ts'
export const MODEL_PROBE = Symbol('model-probe')

@Module({
  providers: [{ provide: MODEL_PROBE, useValue: probeModel }],
  exports: [MODEL_PROBE],
})
export class ModelsModule {}
