import type { Sql } from 'postgres';
import { UsersService } from '../../src/users/users.service';

// UsersService.getMe with a stubbed database that records the query.
describe('UsersService.getMe', () => {
  it('returns the accepted Terms version and time', async () => {
    const me = {
      id: 7,
      username: 'alice',
      terms_version: '1.0',
      terms_accepted_at: new Date('2026-12-21T10:15:00Z'),
    };
    const apiDb = jest.fn((strings: TemplateStringsArray, userId: number) => {
      const selected = strings.join('$');
      expect(selected).toMatch(/SELECT[^;]*\bterms_version\b[^;]*FROM users/);
      expect(selected).toMatch(
        /SELECT[^;]*\bterms_accepted_at\b[^;]*FROM users/,
      );
      expect(userId).toBe(7);
      return Promise.resolve([me]);
    });
    const unused = jest.fn() as unknown as Sql;
    const service = new UsersService(apiDb as unknown as Sql, unused, unused);

    await expect(service.getMe(7)).resolves.toEqual(me);
    expect(apiDb).toHaveBeenCalledTimes(1);
  });
});
