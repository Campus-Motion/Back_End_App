import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AuthController } from '../../src/auth/auth.controller';
import { AuthService } from '../../src/auth/auth.service';
import { JwtGuard } from '../../src/auth/jwt.guard';
import { AppModule } from '../../src/app.module';
import { throttlerOptions } from '../../src/common/throttler.config';

// The real controller with the same throttler setup as AppModule and the same
// proxy setting as main.ts. Each test uses its own client address, as Caddy
// would forward it, so the counters do not leak between tests.
describe('auth rate limits', () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  const authService = {
    register: jest.fn().mockResolvedValue({ message: 'ok', userId: 1 }),
    // A wrong password is rejected, as in AuthService.
    login: jest.fn((_email: string, password: string) =>
      password === 'wrong'
        ? Promise.reject(new UnauthorizedException('Invalid credentials'))
        : Promise.resolve({ access_token: 't', role: 'user' }),
    ),
    changePassword: jest
      .fn()
      .mockResolvedValue({ message: 'Password updated successfully' }),
    logout: jest.fn().mockResolvedValue({ message: 'Logged out' }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(throttlerOptions)],
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    })
      .overrideGuard(JwtGuard)
      .useValue({
        canActivate: (ctx: {
          switchToHttp: () => { getRequest: () => { user?: unknown } };
        }) => {
          ctx.switchToHttp().getRequest().user = { id: 1 };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    (app as NestExpressApplication).set('trust proxy', 1);
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
    server = app.getHttpServer() as Parameters<typeof request>[0];
  });

  afterAll(() => app.close());

  const login = (ip: string, password = 'rightPassword') =>
    request(server)
      .post('/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ email: 'alice@epfl.ch', password });

  it('answers the 6th failed login in a minute with a readable 429', async () => {
    const ip = '203.0.113.1';
    for (let i = 0; i < 5; i++) await login(ip, 'wrong').expect(401);
    const res = await login(ip, 'wrong').expect(429);
    expect((res.body as { message: unknown }).message).toBe(
      'Too many requests. Wait a minute and try again.',
    );
    // The right password does not get through either until the minute ends.
    await login(ip).expect(429);
  });

  it('counts each client address separately', async () => {
    for (let i = 0; i < 5; i++) await login('203.0.113.2').expect(200);
    await login('203.0.113.2').expect(429);
    await login('203.0.113.3').expect(200);
  });

  it('limits register to 5 a minute, apart from login', async () => {
    const ip = '203.0.113.4';
    await login(ip).expect(200);
    const register = () =>
      request(server).post('/auth/register').set('X-Forwarded-For', ip).send({
        username: 'alice',
        email: 'alice@epfl.ch',
        password: 'longenough',
      });
    for (let i = 0; i < 5; i++) await register().expect(201);
    await register().expect(429);
  });

  it('limits password change to 5 a minute', async () => {
    const change = () =>
      request(server)
        .put('/auth/password')
        .set('X-Forwarded-For', '203.0.113.5')
        .send({ current_password: 'old', new_password: 'newPassword2' });
    for (let i = 0; i < 5; i++) await change().expect(200);
    await change().expect(429);
  });

  it('keeps the default limit on other routes such as logout', async () => {
    for (let i = 0; i < 6; i++) {
      await request(server)
        .post('/auth/logout')
        .set('X-Forwarded-For', '203.0.113.6')
        .expect(200);
    }
  });

  describe('DISABLE_THROTTLE', () => {
    const env = { ...process.env };
    afterEach(() => {
      process.env = { ...env };
    });

    it('turns the limits off outside production, for the E2E suite', async () => {
      process.env.DISABLE_THROTTLE = 'true';
      process.env.NODE_ENV = 'test';
      for (let i = 0; i < 7; i++) {
        await login('203.0.113.7', 'wrong').expect(401);
      }
    });

    it('is ignored in production', async () => {
      process.env.DISABLE_THROTTLE = 'true';
      process.env.NODE_ENV = 'production';
      for (let i = 0; i < 5; i++) {
        await login('203.0.113.8', 'wrong').expect(401);
      }
      await login('203.0.113.8', 'wrong').expect(429);
    });
  });
});

// The spec above builds its own module: check that the real one wires the
// same guard and options, so removing them fails a test.
describe('AppModule rate limiting', () => {
  it('registers ThrottlerGuard as a global guard', () => {
    const providers = Reflect.getMetadata('providers', AppModule) as unknown[];
    expect(providers).toContainEqual({
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    });
  });

  it('imports ThrottlerModule with the shared options', () => {
    const imports = Reflect.getMetadata('imports', AppModule) as {
      module?: unknown;
      providers?: { useValue?: unknown }[];
    }[];
    const throttler = imports.find((m) => m.module === ThrottlerModule);
    expect(
      throttler?.providers?.some((p) => p.useValue === throttlerOptions),
    ).toBe(true);
  });
});
