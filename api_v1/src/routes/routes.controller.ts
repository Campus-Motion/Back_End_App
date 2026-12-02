import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { RoutesService } from './routes.service';
import { GenerateRouteDto } from './dto/generate-route.dto';

@Controller('routes')
@UseGuards(JwtGuard)
export class RoutesController {
  constructor(private readonly routesService: RoutesService) {}

  // POST /routes/generate
  @Post('generate')
  @HttpCode(HttpStatus.OK)
  generate(@Body() dto: GenerateRouteDto) {
    return this.routesService.generate(dto);
  }
}
