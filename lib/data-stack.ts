import { RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as rds from 'aws-cdk-lib/aws-rds';
import type * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';
import type { EnvConfig } from './config';
import { acknowledge } from './nag';

export interface DataStackProps extends StackProps {
  config: EnvConfig;
  vpc: ec2.IVpc;
}

export const DB_NAME = 'app';
export const DB_PORT = 5432;

/** PostgreSQL 16 on RDS in isolated subnets; credentials in Secrets Manager. */
export class DataStack extends Stack {
  readonly database: rds.DatabaseInstance;
  readonly secret: secretsmanager.ISecret;
  readonly securityGroup: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    const { config, vpc } = props;
    const isProd = config.envName === 'prod';

    // No ingress rules here: the App stack grants its own security group
    // access, so this stack never needs to know who its clients are.
    this.securityGroup = new ec2.SecurityGroup(this, 'DbSecurityGroup', {
      vpc,
      description: 'PostgreSQL - ingress only from the app service',
      allowAllOutbound: false,
    });

    this.database = new rds.DatabaseInstance(this, 'Postgres', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16_13 }),
      instanceType: config.database.instanceType,
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [this.securityGroup],
      publiclyAccessible: false,
      port: DB_PORT,
      databaseName: DB_NAME,
      credentials: rds.Credentials.fromGeneratedSecret('app_admin'),
      storageEncrypted: true,
      allocatedStorage: config.database.allocatedStorageGb,
      maxAllocatedStorage: config.database.maxAllocatedStorageGb,
      storageType: rds.StorageType.GP3,
      multiAz: config.database.multiAz,
      backupRetention: config.database.backupRetention,
      deletionProtection: config.database.deletionProtection,
      removalPolicy: isProd ? RemovalPolicy.SNAPSHOT : RemovalPolicy.DESTROY,
      iamAuthentication: true,
      autoMinorVersionUpgrade: true,
      cloudwatchLogsExports: ['postgresql'],
      parameters: { 'rds.force_ssl': '1' },
    });

    if (!this.database.secret) throw new Error('Expected a generated database secret');
    this.secret = this.database.secret;

    acknowledge(
      this.database.node.findChild('Secret'),
      'SMG4',
      'Tasks read the password once at start-up; rotating it would break running tasks. ' +
        'Planned: rotation together with RDS Proxy or IAM database auth (see README).',
    );
    acknowledge(
      this.database,
      'RDS11',
      'A non-default port is obscurity only; the instance sits in isolated subnets and ' +
        'accepts traffic solely from the app security group.',
    );
    if (!isProd) {
      acknowledge(this.database, 'RDS3', 'dev is single-AZ to save cost; prod is Multi-AZ.');
      acknowledge(
        this.database,
        'RDS10',
        'dev databases are disposable; prod has deletion protection.',
      );
    }
  }
}
