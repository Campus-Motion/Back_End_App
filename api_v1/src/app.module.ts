import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './auth/auth.module';
import { ActivitiesModule } from './activities/activities.module'; // ← correct path
import { ConfigModule } from '@nestjs/config';
import { EventsModule } from './events/events.module';
import { NewsModule } from './news/news.module';
import { UsersModule } from './users/users.module';
import { AdminModule } from './admin/admin.module';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { throttlerOptions } from './common/throttler.config';
import { ForbiddenExceptionFilter } from './common/filters/forbidden_exception.filter';
import { AuditRetentionService } from './common/audit-retention.service';
import { LocationModule } from './location/location.module';
import { CommentsModule } from './comments/comments.module';
import { LikesModule } from './likes/likes.module';
import { HealthModule } from './health/health.module';
import { NotificationsModule } from './notifications/notifications.module';
import { RoutesModule } from './routes/routes.module';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    UsersModule,
    EventsModule,
    NewsModule,
    LocationModule,
    LikesModule,
    ActivitiesModule,
    HealthModule,
    CommentsModule,
    NotificationsModule,
    RoutesModule,
    AdminModule,
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot(throttlerOptions),
  ],
  providers: [
    // Applies the default limit everywhere and every @Throttle override.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    {
      provide: APP_FILTER,
      useClass: ForbiddenExceptionFilter,
    },
    AuditRetentionService,
  ],
})
export class AppModule {}
