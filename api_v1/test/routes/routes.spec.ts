import {
  ArgumentMetadata,
  BadRequestException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { JwtGuard } from '../../src/auth/jwt.guard';
import { GenerateRouteDto } from '../../src/routes/dto/generate-route.dto';
import { RoutesController } from '../../src/routes/routes.controller';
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

  it.each([1, 12])('accepts the boundary distance %d km', async (km) => {
    await expect(
      validate(GenerateRouteDto, { distance_km: km, difficulty: 'hard' }),
    ).resolves.toMatchObject({ distance_km: km });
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
    [{ distance_km: 5, difficulty: 'easy', start: [] }],
    [{ distance_km: 5, difficulty: 'easy', start: { latitude: 46.52 } }],
    [
      {
        distance_km: 5,
        difficulty: 'easy',
        start: { latitude: '46.52', longitude: '6.57' },
      },
    ],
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
      json: () => Promise.resolve({ routes: [{ id: 1 }] }),
    }) as unknown as typeof fetch;
    await expect(service.generate(dto)).resolves.toEqual({
      data: [{ id: 1 }],
    });
  });

  it('returns an empty list when the start is outside the graph', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ routes: [] }),
    }) as unknown as typeof fetch;
    await expect(service.generate(dto)).resolves.toEqual({ data: [] });
  });

  it('answers 503 when the planner is down', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('refused'));
    await expect(service.generate(dto)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  function respond(status: number, json?: () => Promise<unknown>) {
    const cancel = jest.fn().mockResolvedValue(undefined);
    global.fetch = jest.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      body: { cancel },
      json: json ?? (() => Promise.resolve({})),
    }) as unknown as typeof fetch;
    return cancel;
  }

  it('answers 503 busy when the planner is busy', async () => {
    const cancel = respond(503);
    await expect(service.generate(dto)).rejects.toThrow(
      new ServiceUnavailableException(
        'Route planner is busy, try again shortly',
      ),
    );
    expect(cancel).toHaveBeenCalled();
  });

  it('answers 503 unavailable on other planner errors', async () => {
    respond(500);
    await expect(service.generate(dto)).rejects.toThrow(
      new ServiceUnavailableException('Route planner is unavailable'),
    );
  });

  it('answers 400 when the planner rejects the request', async () => {
    const cancel = respond(422);
    await expect(service.generate(dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(cancel).toHaveBeenCalled();
  });

  it.each([
    ['a body that is not JSON', () => Promise.reject(new SyntaxError('bad'))],
    ['a body without routes', () => Promise.resolve({ detail: 'x' })],
  ])('answers 503 on %s', async (_name, json) => {
    respond(200, json);
    await expect(service.generate(dto)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('strips trailing slashes from ROUTE_PLANNER_URL', async () => {
    const previous = process.env.ROUTE_PLANNER_URL;
    process.env.ROUTE_PLANNER_URL = 'http://planner:8000//';
    try {
      respond(200, () => Promise.resolve({ routes: [] }));
      await new RoutesService().generate(dto);
      expect(global.fetch).toHaveBeenCalledWith(
        'http://planner:8000/generate',
        expect.anything(),
      );
    } finally {
      if (previous === undefined) delete process.env.ROUTE_PLANNER_URL;
      else process.env.ROUTE_PLANNER_URL = previous;
    }
  });

  const withStart = {
    ...dto,
    start: { latitude: 46.5123, longitude: 6.5987 },
  } as GenerateRouteDto;
  const noLocation = /^(?!.*(46\.5123|6\.5987)).*$/;

  it('never puts the start location in an error message', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('refused'));
    await expect(service.generate(withStart)).rejects.toThrow(noLocation);
  });

  it.each([422, 500, 503])(
    'keeps the start location out of the %d error message',
    async (status) => {
      respond(status);
      await expect(service.generate(withStart)).rejects.toThrow(noLocation);
    },
  );
});

describe('RoutesController', () => {
  it('requires a signed-in user', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, RoutesController)).toEqual([
      JwtGuard,
    ]);
  });

  it('answers 200, not 201', () => {
    expect(
      Reflect.getMetadata(
        HTTP_CODE_METADATA,
        // eslint-disable-next-line @typescript-eslint/unbound-method
        RoutesController.prototype.generate,
      ),
    ).toBe(200);
  });
});
