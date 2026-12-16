import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { buildStacks } from '../lib/build';
import { loadConfig, type EnvName } from '../lib/config';

export interface Synthesized {
  network: Template;
  data: Template;
  app: Template;
  all: Template[];
}

const cache = new Map<EnvName, Synthesized>();

/**
 * Synthesizes all stacks for one environment, exactly like `cdk synth`.
 * `app.synth()` also runs the cdk-nag plugin and throws on any
 * unacknowledged finding, so every test file implicitly checks it.
 */
export function synth(env: EnvName): Synthesized {
  const cached = cache.get(env);
  if (cached) return cached;

  const app = new App({ outdir: mkdtempSync(join(tmpdir(), `cdk-${env}-`)) });
  const stacks = buildStacks(app, loadConfig(env));
  app.synth();

  const result = {
    network: Template.fromStack(stacks.network),
    data: Template.fromStack(stacks.data),
    app: Template.fromStack(stacks.app),
    all: [stacks.network, stacks.data, stacks.app].map((s) => Template.fromStack(s)),
  };
  cache.set(env, result);
  return result;
}

type Resource = { Type: string; Properties?: Record<string, unknown> };

/** All resources of a type, as plain objects. */
export function resources(template: Template, type: string): Resource[] {
  return Object.values(template.findResources(type)) as Resource[];
}
