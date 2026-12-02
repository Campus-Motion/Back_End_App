import {
  ArgumentMetadata,
  BadRequestException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { GenerateRouteDto } from '../../src/routes/dto/generate-route.dto';
import { RoutesService } from '../../src/routes/routes.service';

// Same options as the global pipe in main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

function validate(metatype: ArgumentMetadata['metatype'], value: unknown) {
  return pipe.transform(value, { type: 'body', metatype });
}

describe('route generation DTO', () => {
  it('accepts a request without a start point', async () => {
    await expect(
      validate(GenerateRouteDto, { distance_km: 5, difficulty: 'moderate' }),
    ).resolves.toMatchObject({ distance_km: 5, difficulty: 'moderate' });
  });

  it('accepts a start point', async () => {
    await expect(
      validate(GenerateRouteDto, {
        distance_km: 5,
        difficulty: 'easy',
        start: { latitude: 46.52, longitude: 6.57 },
      }),
    ).resolves.toMatchObject({ start: { latitude: 46.52, longitude: 6.57 } });
  });

  it.each([
    [{ distance_km: 0.5, difficulty: 'easy' }],
    [{ distance_km: 50, difficulty: 'easy' }],
    [{ distance_km: 5, difficulty: 'extreme' }],
    [
      {
        distance_km: 5,
        difficulty: 'easy',
        start: { latitude: 99, longitude: 6 },
      },
    ],
    [{ distance_km: 5, difficulty: 'easy', extra: true }],
  ])('rejects invalid input %j', async (body) => {
    await expect(validate(GenerateRouteDto, body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('RoutesService', () => {
  const service = new RoutesService();
  const dto = { distance_km: 5, difficulty: 'moderate' } as GenerateRouteDto;
  const realFetch = global.fetch;

  afterEach(() => {
    global.fetch = realFetch;
  });

  it('returns the planner routes in the data envelope', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ routes: [{ id: 1 }] }),
    }) as unknown as typeof fetch;
    await expect(service.generate(dto)).resolves.toEqual({
      data: [{ id: 1 }],
    });
  });

  it('returns an empty list when the start is outside the graph', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ routes: [] }),
    }) as unknown as typeof fetch;
    await expect(service.generate(dto)).resolves.toEqual({ data: [] });
  });

  it('answers 503 when the planner is down', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('refused'));
    await expect(service.generate(dto)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('answers 503 when the planner is busy', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 503 }) as unknown as typeof fetch;
    await expect(service.generate(dto)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('never puts the start location in an error message', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('refused'));
    const withStart = {
      ...dto,
      start: { latitude: 46.5123, longitude: 6.5987 },
    } as GenerateRouteDto;
    await expect(service.generate(withStart)).rejects.toThrow(
      /^(?!.*46\.5123).*$/,
    );
  });
});
