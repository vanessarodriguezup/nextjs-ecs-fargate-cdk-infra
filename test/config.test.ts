import { describe, expect, it } from 'vitest';
import { loadConfig } from '../lib/config';

describe('environment config', () => {
  it('rejects unknown environments', () => {
    expect(() => loadConfig('staging')).toThrow(/Unknown env "staging"/);
  });

  it('prod is highly available and protected; dev is cheap and disposable', () => {
    const dev = loadConfig('dev');
    const prod = loadConfig('prod');
    expect(prod.database.multiAz).toBe(true);
    expect(prod.database.deletionProtection).toBe(true);
    expect(prod.service.minTasks).toBeGreaterThanOrEqual(2);
    expect(prod.network.natGateways).toBe(prod.network.maxAzs);
    expect(dev.database.multiAz).toBe(false);
    expect(dev.network.natGateways).toBe(1);
  });

  it('accepts image tag and certificate overrides from context', () => {
    const cfg = loadConfig('dev', { imageTag: 'abc123', certificateArn: 'arn:aws:acm:x' });
    expect(cfg.service).toMatchObject({ imageTag: 'abc123', certificateArn: 'arn:aws:acm:x' });
  });
});
