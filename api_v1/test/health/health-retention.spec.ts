import { HealthRetentionService } from '../../src/health/health-retention.service';

describe('HealthRetentionService.runOnce', () => {
  function build(purged: { id: number; user_id: number }[], fail = false) {
    const audited: unknown[][] = [];
    const apiDb = jest.fn(() =>
      fail ? Promise.reject(new Error('db down')) : Promise.resolve(purged),
    );
    const auditDb = jest.fn(
      (_s: TemplateStringsArray, ...values: unknown[]) => {
        audited.push(values);
        return Promise.resolve([]);
      },
    );
    const service = new HealthRetentionService(
      apiDb as never,
      auditDb as never,
    );
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
    return { service, audited };
  }

  it('audits every purged record without health values', async () => {
    const { service, audited } = build([
      { id: 1, user_id: 10 },
      { id: 2, user_id: 20 },
    ]);
    await expect(service.runOnce()).resolves.toBe(2);
    expect(audited).toHaveLength(2);
    expect(audited[0]).toContain(10);
    expect(JSON.stringify(audited)).not.toContain('sensitive');
  });

  it('does nothing when no record has expired', async () => {
    const { service, audited } = build([]);
    await expect(service.runOnce()).resolves.toBe(0);
    expect(audited).toHaveLength(0);
  });

  it('survives a database error and reports zero', async () => {
    const { service } = build([], true);
    await expect(service.runOnce()).resolves.toBe(0);
  });
});
