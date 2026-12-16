import { Tags, Validations, type App } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { AppStack } from './app-stack';
import type { EnvConfig } from './config';
import { DataStack } from './data-stack';
import { NetworkStack } from './network-stack';

export interface Stacks {
  network: NetworkStack;
  data: DataStack;
  app: AppStack;
}

/**
 * Builds the three stacks for one environment. Shared by bin/app.ts and the
 * tests so that what is tested is exactly what would be synthesized.
 */
export function buildStacks(app: App, config: EnvConfig): Stacks {
  const prefix = `NextApp-${config.envName}`;
  const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: config.region };

  const network = new NetworkStack(app, `${prefix}-Network`, { env, config });
  const data = new DataStack(app, `${prefix}-Data`, { env, config, vpc: network.vpc });
  const appStack = new AppStack(app, `${prefix}-App`, {
    env,
    config,
    vpc: network.vpc,
    dbSecret: data.secret,
    dbSecurityGroup: data.securityGroup,
  });

  for (const stack of [network, data, appStack]) {
    Tags.of(stack).add('project', 'nextjs-ecs-fargate');
    Tags.of(stack).add('environment', config.envName);
  }
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app));

  return { network, data, app: appStack };
}
