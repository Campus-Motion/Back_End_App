import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../../src/auth/auth.service';
import { UsersService } from '../../src/users/users.service';

// The DTOs lowercase emails, but rows stored before that may keep capitals:
// every lookup compares lower(email) with the normalised value.
type Sql = ConstructorParameters<typeof AuthService>[0];
type Call = { text: string; values: unknown[] };

function stubSql(calls: Call[], results: unknown[][] = []) {
  return jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('$'), values });
    return Promise.resolve(results.shift() ?? []);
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
