#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { buildStacks } from '../lib/build';
import { loadConfig } from '../lib/config';

const app = new App();
const config = loadConfig(String(app.node.tryGetContext('env') ?? 'dev'), {
  imageTag: app.node.tryGetContext('imageTag') as string | undefined,
  certificateArn: app.node.tryGetContext('certificateArn') as string | undefined,
});
buildStacks(app, config);
