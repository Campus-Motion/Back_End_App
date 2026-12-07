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
import {
  MAX_ACTIVITY_DISTANCE_KM,
  MAX_ACTIVITY_DURATION_MINUTES,
} from './create-activities.dto';

export class UpdateActivityDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  title?: string;

  @IsOptional()
  @IsEnum(ACTIVITY_TYPES)
  type?: ActivityType;

  @IsOptional()
  @IsString()
  body?: string;

  @IsOptional()
  @IsBoolean()
  is_public?: boolean;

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
