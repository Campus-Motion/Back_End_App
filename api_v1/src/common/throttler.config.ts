import { ThrottlerModuleOptions } from '@nestjs/throttler';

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
};

// Sign-in and sign-up: slows down password guessing and scripted accounts.
export const AUTH_THROTTLE = { default: { ttl: 60_000, limit: 5 } };

// Public event and news reads: the feed pages through them and opens details,
// and students on one campus network can share an address.
export const PUBLIC_READ_THROTTLE = { default: { ttl: 60_000, limit: 60 } };
