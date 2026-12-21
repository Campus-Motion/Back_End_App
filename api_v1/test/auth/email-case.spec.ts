import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../../src/auth/auth.service';
import { UsersService } from '../../src/users/users.service';

// The DTOs lowercase emails, but rows stored before that may keep capitals:
// every lookup compares lower(email) with the normalised value.
type Sql = ConstructorParameters<typeof AuthService>[0];
type Call = { text: string; values: unknown[] };

// Answers each query with the next result; an Error rejects, as postgres does.
function stubSql(calls: Call[], results: (unknown[] | Error)[] = []) {
  return jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('$'), values });
    const result = results.shift() ?? [];
    return result instanceof Error
      ? Promise.reject(result)
      : Promise.resolve(result);
  }) as unknown as Sql;
}

describe('email lookups ignore the stored case', () => {
  let calls: Call[];
  beforeEach(() => (calls = []));

  it('register checks for an existing email with lower(email)', async () => {
    // An account exists whose stored email is "Alice@epfl.ch".
    const service = new AuthService(
      stubSql(calls, [[{ id: 1 }]]),
      stubSql([]),
      new JwtService(),
    );
    await expect(
      service.register('alice2', 'alice@epfl.ch', 'longenough'),
    ).rejects.toThrow('Email already in use');
    expect(calls[0].text).toContain('WHERE lower(email) = $');
    expect(calls[0].values).toEqual(['alice@epfl.ch']);
  });

  it('login finds the account with lower(email)', async () => {
    const service = new AuthService(
      stubSql(calls),
      stubSql([]),
      new JwtService(),
    );
    await expect(
      service.login('alice@epfl.ch', 'wrong'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(calls[0].text).toContain('WHERE lower(email) = $');
    expect(calls[0].values).toEqual(['alice@epfl.ch']);
  });

  it('updateMe checks for another account with lower(email)', async () => {
    const service = new UsersService(
      stubSql(calls, [[{ id: 8 }]]) as never,
      stubSql([]) as never,
      stubSql([]) as never,
    );
    await expect(
      service.updateMe(7, { email: 'alice@epfl.ch' }),
    ).rejects.toThrow('Email already in use');
    const lookup = calls.find((c) => c.text.includes('lower(email)'))!;
    expect(lookup.values).toEqual(['alice@epfl.ch', 7]);
  });
});

// The error postgres.js throws when a unique index refuses a write.
const uniqueViolation = (constraint: string) =>
  Object.assign(new Error('duplicate key value'), {
    code: '23505',
    constraint_name: constraint,
  });

describe('services called without the DTO', () => {
  const messy = '  Alice@EPFL.ch ';
  let calls: Call[];
  beforeEach(() => (calls = []));

  const auth = (...results: (unknown[] | Error)[]) =>
    new AuthService(stubSql(calls, results), stubSql([]), new JwtService());
  const users = (...results: (unknown[] | Error)[]) =>
    new UsersService(
      stubSql(calls, results) as never,
      stubSql([]) as never,
      stubSql([]) as never,
    );

  it('register looks up and stores the normalised email', async () => {
    await auth([], [], [{ id: 7, username: 'alice' }]).register(
      'alice',
      messy,
      'longenough',
    );
    expect(calls[0].values).toEqual(['alice@epfl.ch']);
    const insert = calls.find((c) => c.text.includes('INSERT INTO users'))!;
    expect(insert.values).toEqual(['alice', 'alice@epfl.ch']);
  });

  it('login looks up the normalised email', async () => {
    await expect(auth().login(messy, 'wrong')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(calls[0].values).toEqual(['alice@epfl.ch']);
  });

  it('updateMe looks up and stores the normalised email', async () => {
    await users([], [{ id: 7 }]).updateMe(7, { email: messy });
    expect(calls[0].values).toEqual(['alice@epfl.ch', 7]);
    const update = calls.find((c) => c.text.includes('UPDATE users'))!;
    expect(update.values).toEqual([null, 'alice@epfl.ch', null, 7]);
  });

  // Both requests passed the lookups; the index refuses the second write.
  it.each([
    ['users_email_lower_key', 'Email already in use'],
    ['users_email_key', 'Email already in use'],
    ['users_username_key', 'Username already in use'],
  ])('register answers 409 when %s refuses it', async (constraint, message) => {
    const error: unknown = await auth([], [], uniqueViolation(constraint))
      .register('alice', messy, 'longenough')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).message).toBe(message);
  });

  it.each([
    ['users_email_lower_key', 'Email already in use'],
    ['users_username_key', 'Username already taken'],
  ])('updateMe answers 409 when %s refuses it', async (constraint, message) => {
    const error: unknown = await users([], uniqueViolation(constraint))
      .updateMe(7, { email: messy })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).message).toBe(message);
  });

  it('leaves other database errors alone', async () => {
    const other = Object.assign(new Error('down'), { code: '08006' });
    await expect(
      auth([], [], other).register('alice', messy, 'longenough'),
    ).rejects.toBe(other);
    await expect(users([], other).updateMe(7, { email: messy })).rejects.toBe(
      other,
    );
  });
});
