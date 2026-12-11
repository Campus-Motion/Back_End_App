import { IsDateString, IsEnum, IsIn, IsOptional } from 'class-validator';
import { ACTIVITY_TYPES } from '../../common/activity-types';
import type { ActivityType } from '../../common/activity-types';

export const ACTIVITY_STATS_GROUP_BY = ['type'] as const;
export type ActivityStatsGroupBy = (typeof ACTIVITY_STATS_GROUP_BY)[number];

export class QueryActivityStatsDto {
  @IsOptional()
  @IsEnum(ACTIVITY_TYPES)
  type?: ActivityType;

  @IsOptional()
  @IsDateString({ strict: true })
  after?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  before?: string;

  @IsOptional()
  @IsIn(ACTIVITY_STATS_GROUP_BY)
  group_by?: ActivityStatsGroupBy;
}
