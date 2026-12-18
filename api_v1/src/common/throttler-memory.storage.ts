import { ThrottlerStorage } from '@nestjs/throttler';

// The package does not export the record type itself.
type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;

interface Entry {
  hits: number[]; // request times (ms) still inside the window
  expiresAt: number; // when the last hit leaves the window
  blockedUntil: number;
}

/**
 * In-memory throttler storage with a sliding window per key.
 *
 * Replaces the default `ThrottlerStorageService` of @nestjs/throttler 6.5.0:
 * when one key's block ends, it cancels the expiry timers of every other key
 * under the same throttler name, so their counts never go down again. Here
 * each key only reads its own timestamps, and nothing is shared between keys.
 */
export class ThrottlerMemoryStorage implements ThrottlerStorage {
  private readonly entries = new Map<string, Entry>();
  private nextSweep = 0;

  // The fifth argument, the throttler name, is not needed: the guard already
  // puts it in the key.
  increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
  ): Promise<ThrottlerStorageRecord> {
    const now = Date.now();
    this.sweep(now);

    const entry = this.entries.get(key) ?? {
      hits: [],
      expiresAt: 0,
      blockedUntil: 0,
    };
    this.entries.set(key, entry);

    // A blocked request is not counted, as in the default storage.
    if (entry.blockedUntil <= now) {
      entry.hits = entry.hits.filter((time) => time > now - ttl);
      entry.hits.push(now);
      entry.expiresAt = now + ttl;
      if (entry.hits.length > limit) entry.blockedUntil = now + blockDuration;
    }

    const isBlocked = entry.blockedUntil > now;
    return Promise.resolve({
      totalHits: entry.hits.length,
      timeToExpire: seconds(entry.hits[0] + ttl - now),
      isBlocked,
      timeToBlockExpire: isBlocked ? seconds(entry.blockedUntil - now) : 0,
    });
  }

  /** Number of keys held, for tests. */
  get size(): number {
    return this.entries.size;
  }

  // Drops keys with no hit in their window and no block, at most once a minute.
  private sweep(now: number): void {
    if (now < this.nextSweep) return;
    this.nextSweep = now + 60_000;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now && entry.blockedUntil <= now) {
        this.entries.delete(key);
      }
    }
  }
}

const seconds = (ms: number) => Math.max(0, Math.ceil(ms / 1000));
