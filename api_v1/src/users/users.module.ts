import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { AccountPurgeService } from './account-purge.service';

@Module({
  controllers: [UsersController],
  providers: [UsersService, AccountPurgeService],
  exports: [UsersService],
})
export class UsersModule {}
