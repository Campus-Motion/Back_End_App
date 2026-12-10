import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GenerateRouteDto } from './dto/generate-route.dto';

@Injectable()
export class RoutesService {
  private readonly plannerUrl = (
    process.env.ROUTE_PLANNER_URL ?? 'http://route-planner:8000'
  ).replace(/\/+$/, '');

  // The request body holds the user's start location: never log it or put it
  // in an error message.
  async generate(dto: GenerateRouteDto) {
    let res: Response;
    try {
      res = await fetch(`${this.plannerUrl}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(dto),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new ServiceUnavailableException('Route planner is unavailable');
    }
    if (res.status === 422) {
      await res.body?.cancel();
      throw new BadRequestException('Invalid route request');
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new ServiceUnavailableException(
        res.status === 503
          ? 'Route planner is busy, try again shortly'
          : 'Route planner is unavailable',
      );
    }
    let body: { routes?: unknown };
    try {
      body = (await res.json()) as { routes?: unknown };
    } catch {
      throw new ServiceUnavailableException('Route planner is unavailable');
    }
    if (!Array.isArray(body?.routes)) {
      throw new ServiceUnavailableException('Route planner is unavailable');
    }
    return { data: body.routes };
  }
}
