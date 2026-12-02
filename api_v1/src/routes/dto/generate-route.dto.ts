import { Type } from 'class-transformer';
import {
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class RouteStartDto {
  @IsLatitude()
  latitude!: number;

  @IsLongitude()
  longitude!: number;
}

export class GenerateRouteDto {
  @IsNumber()
  @Min(1)
  @Max(12)
  distance_km!: number;

  @IsIn(['easy', 'moderate', 'hard'])
  difficulty!: 'easy' | 'moderate' | 'hard';

  // Omit to start from the default point inside EPFL.
  @IsOptional()
  @ValidateNested()
  @Type(() => RouteStartDto)
  start?: RouteStartDto;
}
