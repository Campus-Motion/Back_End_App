import { ThrottlerModuleOptions } from '@nestjs/throttler';
import { ThrottlerMemoryStorage } from './throttler-memory.storage';

/**
 * True when `DISABLE_THROTTLE=true` and the server is not in production, so
 * the E2E suite (`npm run test:e2e`), which signs up and signs in many times
 * from one address, can run against a local server. Staging and production
 * set `NODE_ENV=production`, where the flag is ignored.
 */
export const throttleDisabled = () =>
  process.env.DISABLE_THROTTLE === 'true' &&
  process.env.NODE_ENV !== 'production';

// Requests per IP address. `main.ts` trusts the one proxy hop (Caddy), so the
// tracker is the client address, not the proxy's.
export const throttlerOptions: ThrottlerModuleOptions = {
  throttlers: [
    // Every route: a flood guard well above normal use. Routes override it
    // with @Throttle({ default: ... }).
    { name: 'default', ttl: 60_000, limit: 300 },
  ],
  // The mobile app shows a 4xx `message` as it is, so it must be readable.
  errorMessage: 'Too many requests. Wait a minute and try again.',
  storage: new ThrottlerMemoryStorage(),
  skipIf: throttleDisabled,
};

// Sign-in, sign-up and password change: slows down password guessing and
// scripted accounts, and caps the Argon2 work one client can trigger.
export const AUTH_THROTTLE = { default: { ttl: 60_000, limit: 5 } };

// Public event and news reads: the feed pages through them and opens details,
// and students on one campus network can share an address.
export const PUBLIC_READ_THROTTLE = { default: { ttl: 60_000, limit: 60 } };

// Joining or leaving an event as a guest, without an account.
export const GUEST_WRITE_THROTTLE = { default: { ttl: 60_000, limit: 5 } };
