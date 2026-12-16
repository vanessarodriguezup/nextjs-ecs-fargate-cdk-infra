import { describe, expect, it } from 'vitest';
import { synth } from './synth';

/**
 * Snapshot tests make every infrastructure change visible in code review:
 * an unexpected diff in the snapshot is a red flag before `cdk diff` is run.
 * Update intentionally with `pnpm test:update`.
 */
describe.each(['dev', 'prod'] as const)('%s snapshots', (env) => {
  it.each(['network', 'data', 'app'] as const)('%s stack matches snapshot', (stack) => {
    expect(synth(env)[stack].toJSON()).toMatchSnapshot();
  });
});
