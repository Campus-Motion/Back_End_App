import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateBy,
} from 'class-validator';
import { ACTIVITY_TYPES } from '../../common/activity-types';
import type { ActivityType } from '../../common/activity-types';
import { tryDecodeActivityCursor } from '../activity-cursor';

export class QueryActivitiesDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @IsOptional()
  @IsString()
  @ValidateBy({
    name: 'isActivityCursor',
    validator: {
      validate: (value: unknown) => tryDecodeActivityCursor(value) !== null,
      defaultMessage: () => 'cursor must be a valid pagination cursor',
    },
  })
  cursor?: string;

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
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  })
  @IsBoolean()
  public?: boolean;
}
