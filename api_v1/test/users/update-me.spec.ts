import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Sql } from 'postgres';
import { UsersService } from '../../src/users/users.service';

// UsersService.updateMe with a stubbed database: each tagged-template query
// resolves to the next queued result.
describe('UsersService.updateMe username rules', () => {
  const updated = { id: 7, username: 'new_name' };
  let apiDb: jest.Mock;
  let service: UsersService;

  // Queues the rows the next queries return, in call order.
  function queue(...results: unknown[][]) {
    for (const rows of results) apiDb.mockResolvedValueOnce(rows);
  }

  beforeEach(() => {
    apiDb = jest.fn();
    const unused = jest.fn() as unknown as Sql;
    service = new UsersService(apiDb as unknown as Sql, unused, unused);
  });

  it('accepts an unchanged username that predates the rules', async () => {
    queue([{ username: 'Old Name With Spaces' }], [updated]);
    await expect(
      service.updateMe(7, { username: 'Old Name With Spaces' }),
    ).resolves.toBe(updated);
    // No conflict lookup for an unchanged username.
    expect(apiDb).toHaveBeenCalledTimes(2);
  });

  it.each([['ab'], ['a'.repeat(31)], ['jean d'], ['jean-d'], ['']])(
    'rejects the changed username %p with the rule message',
    async (username) => {
      queue([{ username: 'current' }]);
      const error = await service
        .updateMe(7, { username })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).message).toContain(
        'username must be 3 to 30 characters',
      );
      // Rejected before the conflict check and the update.
      expect(apiDb).toHaveBeenCalledTimes(1);
    },
  );

  it('accepts a valid changed username', async () => {
    queue([{ username: 'current' }], [], [updated]);
    await expect(service.updateMe(7, { username: 'new_name' })).resolves.toBe(
      updated,
    );
  });

  it('still reports a taken username', async () => {
    queue([{ username: 'current' }], [{ id: 8 }]);
    await expect(
      service.updateMe(7, { username: 'taken.name' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('skips the username checks when the username is null', async () => {
    queue([updated]);
    await expect(
      service.updateMe(7, { username: null as unknown as string }),
    ).resolves.toBe(updated);
    expect(apiDb).toHaveBeenCalledTimes(1);
  });

  it('skips the username checks when no username is sent', async () => {
    queue([updated]);
    await expect(service.updateMe(7, { section: 'IC' })).resolves.toBe(updated);
    expect(apiDb).toHaveBeenCalledTimes(1);
  });
});
