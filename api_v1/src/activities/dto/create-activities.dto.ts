import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { ACTIVITY_TYPES } from '../../common/activity-types';
import type { ActivityType } from '../../common/activity-types';

export const MAX_ACTIVITY_DURATION_MINUTES = 525600;
export const MAX_ACTIVITY_DISTANCE_KM = 100000;

export class CreateActivityDto {
  @IsString()
  @IsNotEmpty()
  title!: string;

  @IsEnum(ACTIVITY_TYPES)
  type!: ActivityType;

  @IsOptional()
  @IsString()
  body?: string;

  @IsOptional()
  @IsBoolean()
  is_public?: boolean;

  @IsOptional()
  @IsNumber()
  event_id?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(MAX_ACTIVITY_DURATION_MINUTES)
  duration?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(MAX_ACTIVITY_DISTANCE_KM)
  distance_km?: number;
}
