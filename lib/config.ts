import { Duration } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';

export type EnvName = 'dev' | 'prod';

/** Everything that differs between environments lives here, nowhere else. */
export interface EnvConfig {
  envName: EnvName;
  region: string;
  network: { maxAzs: number; natGateways: number };
  database: {
    instanceType: ec2.InstanceType;
    allocatedStorageGb: number;
    maxAllocatedStorageGb: number;
    multiAz: boolean;
    backupRetention: Duration;
    deletionProtection: boolean;
  };
  service: {
    cpu: number;
    memoryMiB: number;
    desiredCount: number;
    minTasks: number;
    maxTasks: number;
    /** Placeholder ACM certificate; replace before any real deployment. */
    certificateArn: string;
    imageTag: string;
  };
  logRetentionDays: number;
}

/** Obviously fake account id used only to render placeholder ARNs. */
const PLACEHOLDER_ACCOUNT = '111111111111';
const placeholderCert = (region: string) =>
  `arn:aws:acm:${region}:${PLACEHOLDER_ACCOUNT}:certificate/00000000-0000-0000-0000-000000000000`;

export function loadConfig(
  envName: string,
  overrides: { imageTag?: string; certificateArn?: string } = {},
): EnvConfig {
  const region = 'us-east-1';
  const base = {
    region,
    service: {
      certificateArn: overrides.certificateArn ?? placeholderCert(region),
      imageTag: overrides.imageTag ?? 'latest',
    },
  };

  switch (envName) {
    case 'dev':
      return {
        envName: 'dev',
        region: base.region,
        network: { maxAzs: 2, natGateways: 1 },
        database: {
          instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
          allocatedStorageGb: 20,
          maxAllocatedStorageGb: 50,
          multiAz: false,
          backupRetention: Duration.days(1),
          deletionProtection: false,
        },
        service: {
          ...base.service,
          cpu: 256,
          memoryMiB: 512,
          desiredCount: 1,
          minTasks: 1,
          maxTasks: 2,
        },
        logRetentionDays: 7,
      };
    case 'prod':
      return {
        envName: 'prod',
        region: base.region,
        network: { maxAzs: 2, natGateways: 2 },
        database: {
          instanceType: ec2.InstanceType.of(ec2.InstanceClass.M7G, ec2.InstanceSize.LARGE),
          allocatedStorageGb: 50,
          maxAllocatedStorageGb: 200,
          multiAz: true,
          backupRetention: Duration.days(14),
          deletionProtection: true,
        },
        service: {
          ...base.service,
          cpu: 512,
          memoryMiB: 1024,
          desiredCount: 2,
          minTasks: 2,
          maxTasks: 6,
        },
        logRetentionDays: 90,
      };
    default:
      throw new Error(`Unknown env "${envName}". Use -c env=dev or -c env=prod.`);
  }
}
