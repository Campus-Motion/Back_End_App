import { Type } from 'class-transformer';
import {
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsObject,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class RouteStartDto {
  @IsNumber()
  @IsLatitude()
  latitude!: number;

  @IsNumber()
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
  @IsObject()
  @ValidateNested()
  @Type(() => RouteStartDto)
  start?: RouteStartDto;
}
