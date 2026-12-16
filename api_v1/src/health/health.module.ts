import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import { HealthRetentionService } from './health-retention.service';

@Module({
  controllers: [HealthController],
  providers: [HealthService, HealthRetentionService],
  exports: [HealthService],
})
export class HealthModule {}
