import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GenerateRouteDto } from './dto/generate-route.dto';

@Injectable()
export class RoutesService {
  private readonly plannerUrl =
    process.env.ROUTE_PLANNER_URL ?? 'http://route-planner:8000';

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
      throw new BadRequestException('Invalid route request');
    }
    if (!res.ok) {
      throw new ServiceUnavailableException(
        'Route planner is busy, try again shortly',
      );
    }
    const body = (await res.json()) as { routes: unknown[] };
    return { data: body.routes };
  }
}
