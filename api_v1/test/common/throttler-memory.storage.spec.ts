import { ThrottlerMemoryStorage } from '../../src/common/throttler-memory.storage';

// 5 requests a minute, blocked for a minute after that, as AUTH_THROTTLE.
const TTL = 60_000;
const LIMIT = 5;

describe('ThrottlerMemoryStorage', () => {
  let now: number;
  let storage: ThrottlerMemoryStorage;

  beforeEach(() => {
    now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    storage = new ThrottlerMemoryStorage();
  });

  afterEach(() => jest.restoreAllMocks());

  const hit = (key: string) => storage.increment(key, TTL, LIMIT, TTL);

  it('blocks the 6th request in a minute, then lets the client in again', async () => {
    for (let i = 0; i < LIMIT; i++) {
      expect((await hit('a')).isBlocked).toBe(false);
    }
    const blocked = await hit('a');
    expect(blocked).toMatchObject({ isBlocked: true, timeToBlockExpire: 60 });

    now += TTL;
    expect(await hit('a')).toMatchObject({ isBlocked: false, totalHits: 1 });
  });

  it('keeps a block for its full minute, then counts afresh', async () => {
    for (let i = 0; i < LIMIT; i++) await hit('a');
    now += TTL - 1;
    expect((await hit('a')).isBlocked).toBe(true);
    // The first five have left the window, but the block lasts a minute.
    now += 1;
    expect(await hit('a')).toMatchObject({ isBlocked: true });
    now += TTL;
    expect(await hit('a')).toMatchObject({ isBlocked: false, totalHits: 1 });
  });

  it("does not freeze another client's count when one block ends", async () => {
    // A is blocked, then B makes 3 requests half a minute later.
    for (let i = 0; i <= LIMIT; i++) await hit('a');
    now += TTL / 2;
    for (let i = 0; i < 3; i++) await hit('b');

    // A's block ends and A comes back while B's requests are still counted:
    // the default 6.5.0 storage cancelled B's expiry timers here, so ten
    // minutes later B was still at 3 and blocked after 2 more requests.
    now += TTL / 2;
    await hit('a');
    now += 10 * TTL;

    // B's earlier requests have left the window: B has 5 fresh ones again.
    for (let i = 0; i < LIMIT; i++) {
      expect((await hit('b')).isBlocked).toBe(false);
    }
    expect((await hit('b')).isBlocked).toBe(true);
  });

  it('forgets clients whose window and block have ended', async () => {
    await hit('a');
    for (let i = 0; i <= LIMIT; i++) await hit('b');
    expect(storage.size).toBe(2);

    now += TTL;
    await hit('c');
    expect(storage.size).toBe(1);
  });
});
