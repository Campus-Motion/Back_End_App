import { Module } from '@nestjs/common';
import { ActivitiesModule } from '../activities/activities.module';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { AccountPurgeService } from './account-purge.service';

@Module({
  imports: [ActivitiesModule],
  controllers: [UsersController],
  providers: [UsersService, AccountPurgeService],
  exports: [UsersService],
})
export class UsersModule {}
