import { AuditRetentionService } from '../../src/common/audit-retention.service';

describe('AuditRetentionService.runOnce', () => {
  function build(result: () => Promise<unknown>) {
    const auditDb = jest.fn(result);
    const service = new AuditRetentionService(auditDb as never);
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    const errorSpy = jest
      .spyOn(service['logger'], 'error')
      .mockImplementation(() => undefined);
    return { service, auditDb, errorSpy };
  }

  it('calls the database purge and returns the count', async () => {
    const { service, auditDb } = build(() => Promise.resolve([{ purged: 3 }]));
    await expect(service.runOnce()).resolves.toBe(3);
    const [strings] = auditDb.mock.calls[0] as unknown as [string[]];
    expect(strings.join('')).toContain('purge_expired_audit_log()');
  });

  it('survives a database error and reports zero', async () => {
    const { service, errorSpy } = build(() =>
      Promise.reject(new Error('db down')),
    );
    await expect(service.runOnce()).resolves.toBe(0);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
