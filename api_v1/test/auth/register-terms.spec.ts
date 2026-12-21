import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../../src/auth/auth.service';

// AuthService.register with stubbed databases: records each query's SQL and
// parameters to check what is stored.
describe('AuthService.register Terms of Service', () => {
  type Call = { text: string; values: unknown[] };
  let authCalls: Call[];
  let auditCalls: Call[];
  let service: AuthService;

  // A tagged-template stub that answers with the next queued rows.
  function stubSql(calls: Call[], results: unknown[][]) {
    return jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ text: strings.join('$'), values });
      return Promise.resolve(results.shift() ?? []);
    }) as unknown as ConstructorParameters<typeof AuthService>[0];
  }

  beforeEach(() => {
    authCalls = [];
    auditCalls = [];
    // No existing email, no existing username, the new user, user_secret.
    const authSql = stubSql(authCalls, [
      [],
      [],
      [{ id: 7, username: 'alice', email: 'alice@epfl.ch' }],
      [],
    ]);
    service = new AuthService(
      authSql,
      stubSql(auditCalls, []),
      new JwtService(),
    );
  });

  const insert = () =>
    authCalls.find((c) => c.text.includes('INSERT INTO users'))!;
  const audit = () => JSON.parse(auditCalls[0].values[7] as string) as unknown;

  it('stores the version and lets the database set the time', async () => {
    await expect(
      service.register('alice', 'alice@epfl.ch', 'longenough', '1.0'),
    ).resolves.toEqual({ message: 'User registered successfully', userId: 7 });

    expect(insert().text).toContain('terms_version, terms_accepted_at');
    expect(insert().text).toContain('NOW()');
    expect(insert().values).toEqual(['alice', 'alice@epfl.ch', '1.0', '1.0']);
    expect(audit()).toEqual({ username: 'alice', terms_version: '1.0' });
  });

  it.each([undefined, '', '   '])(
    'leaves both columns null for the version %p',
    async (version) => {
      await service.register('alice', 'alice@epfl.ch', 'longenough', version);

      expect(insert().values).toEqual(['alice', 'alice@epfl.ch', null, null]);
      expect(audit()).toEqual({ username: 'alice', terms_version: null });
    },
  );
});
