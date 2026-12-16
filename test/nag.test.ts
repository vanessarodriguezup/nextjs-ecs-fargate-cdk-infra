import { App } from 'aws-cdk-lib';
import { describe, expect, it } from 'vitest';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildStacks } from '../lib/build';
import { loadConfig } from '../lib/config';
import { synth } from './synth';

describe('cdk-nag (AwsSolutions pack)', () => {
  it.each(['dev', 'prod'] as const)('%s has no unacknowledged findings', (env) => {
    expect(() => synth(env)).not.toThrow();
  });

  it('catches a regression: an SSH port open to the world fails synth', () => {
    const app = new App({ outdir: mkdtempSync(join(tmpdir(), 'cdk-nag-')) });
    const { app: stack } = buildStacks(app, loadConfig('dev'));
    const sg = new ec2.SecurityGroup(stack, 'Oops', { vpc: stack.service.cluster.vpc });
    sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(22));
    expect(() => app.synth()).toThrow(/Security Group allows for 0\.0\.0\.0\/0/);
  });
});
