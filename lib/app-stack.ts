import { Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sns from 'aws-cdk-lib/aws-sns';
import type * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';
import type { EnvConfig } from './config';
import { acknowledge } from './nag';
import { DB_PORT } from './data-stack';

export interface AppStackProps extends StackProps {
  config: EnvConfig;
  vpc: ec2.IVpc;
  dbSecret: secretsmanager.ISecret;
  dbSecurityGroup: ec2.ISecurityGroup;
}

const CONTAINER_PORT = 3000;

/**
 * ECR repository, ECS Fargate service behind an HTTPS ALB, autoscaling,
 * logs and alarms.
 */
export class AppStack extends Stack {
  readonly repository: ecr.Repository;
  readonly service: ecs.FargateService;
  readonly loadBalancer: elbv2.ApplicationLoadBalancer;
  readonly alarms: cloudwatch.Alarm[];

  constructor(scope: Construct, id: string, props: AppStackProps) {
    super(scope, id, props);
    const { config, vpc, dbSecret, dbSecurityGroup } = props;
    const isProd = config.envName === 'prod';
    const removalPolicy = isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    // --- Image registry ----------------------------------------------------
    this.repository = new ecr.Repository(this, 'Repository', {
      imageScanOnPush: true,
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      encryption: ecr.RepositoryEncryption.AES_256,
      lifecycleRules: [{ description: 'Keep the last 20 images', maxImageCount: 20 }],
      removalPolicy,
      emptyOnDelete: !isProd,
    });

    // --- Cluster and task -------------------------------------------------
    const cluster = new ecs.Cluster(this, 'Cluster', {
      vpc,
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
    });

    const logGroup = new logs.LogGroup(this, 'AppLogs', {
      retention: config.logRetentionDays,
      removalPolicy,
    });

    const taskDefinition = new ecs.FargateTaskDefinition(this, 'TaskDef', {
      cpu: config.service.cpu,
      memoryLimitMiB: config.service.memoryMiB,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
    });

    taskDefinition.addContainer('web', {
      image: ecs.ContainerImage.fromEcrRepository(this.repository, config.service.imageTag),
      portMappings: [{ containerPort: CONTAINER_PORT }],
      logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: 'web' }),
      // Non-secret configuration only.
      environment: {
        NODE_ENV: 'production',
        PORT: String(CONTAINER_PORT),
        APP_ENV: config.envName,
      },
      // Injected by the ECS agent at start-up using the *execution* role, so
      // the application code (task role) never gets Secrets Manager access.
      secrets: {
        DB_HOST: ecs.Secret.fromSecretsManager(dbSecret, 'host'),
        DB_PORT: ecs.Secret.fromSecretsManager(dbSecret, 'port'),
        DB_NAME: ecs.Secret.fromSecretsManager(dbSecret, 'dbname'),
        DB_USER: ecs.Secret.fromSecretsManager(dbSecret, 'username'),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(dbSecret, 'password'),
      },
      healthCheck: {
        command: ['CMD-SHELL', `wget -qO- http://localhost:${CONTAINER_PORT}/healthz || exit 1`],
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        retries: 3,
        startPeriod: Duration.seconds(20),
      },
    });

    // --- Security groups ---------------------------------------------------
    const albSecurityGroup = new ec2.SecurityGroup(this, 'AlbSecurityGroup', {
      vpc,
      description: 'Public ALB - HTTPS only',
      allowAllOutbound: false,
    });
    albSecurityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS from internet');

    const serviceSecurityGroup = new ec2.SecurityGroup(this, 'ServiceSecurityGroup', {
      vpc,
      description: 'Fargate tasks - ingress only from the ALB',
      allowAllOutbound: true, // image pulls, Secrets Manager, CloudWatch via NAT
    });

    // Declared explicitly in this stack (the consumer). With addIngressRule,
    // CDK would place the rule in the Data stack and create a dependency
    // cycle (Data -> App for the group id, App -> Data for the secret).
    new ec2.CfnSecurityGroupIngress(this, 'DbIngressFromService', {
      groupId: dbSecurityGroup.securityGroupId,
      sourceSecurityGroupId: serviceSecurityGroup.securityGroupId,
      ipProtocol: 'tcp',
      fromPort: DB_PORT,
      toPort: DB_PORT,
      description: 'Postgres from the app service',
    });

    // --- Service -----------------------------------------------------------
    this.service = new ecs.FargateService(this, 'Service', {
      cluster,
      taskDefinition,
      desiredCount: config.service.desiredCount,
      securityGroups: [serviceSecurityGroup],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      assignPublicIp: false,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      // A deployment that cannot reach a steady state rolls back automatically.
      circuitBreaker: { enable: true, rollback: true },
      enableExecuteCommand: false,
    });

    // --- Load balancer -----------------------------------------------------
    const accessLogs = new s3.Bucket(this, 'AlbAccessLogs', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ expiration: Duration.days(config.logRetentionDays) }],
      removalPolicy,
      autoDeleteObjects: !isProd,
    });

    this.loadBalancer = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc,
      internetFacing: true,
      securityGroup: albSecurityGroup,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      dropInvalidHeaderFields: true,
      deletionProtection: isProd,
    });
    this.loadBalancer.logAccessLogs(accessLogs, 'alb');

    const listener = this.loadBalancer.addListener('Https', {
      port: 443,
      protocol: elbv2.ApplicationProtocol.HTTPS,
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
      certificates: [
        acm.Certificate.fromCertificateArn(this, 'Certificate', config.service.certificateArn),
      ],
      open: false, // ingress is managed explicitly on albSecurityGroup
    });

    const targetGroup = listener.addTargets('Web', {
      port: CONTAINER_PORT,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [this.service],
      deregistrationDelay: Duration.seconds(30),
      healthCheck: {
        path: '/healthz',
        healthyHttpCodes: '200',
        interval: Duration.seconds(15),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
    });

    // --- Autoscaling -------------------------------------------------------
    const scaling = this.service.autoScaleTaskCount({
      minCapacity: config.service.minTasks,
      maxCapacity: config.service.maxTasks,
    });
    scaling.scaleOnCpuUtilization('Cpu', {
      targetUtilizationPercent: 60,
      scaleOutCooldown: Duration.seconds(60),
      scaleInCooldown: Duration.seconds(300),
    });
    scaling.scaleOnRequestCount('Requests', {
      targetGroup,
      requestsPerTarget: 500,
    });

    // --- Alarms ------------------------------------------------------------
    const alarmTopic = new sns.Topic(this, 'AlarmTopic', {
      enforceSSL: true,
      masterKey: kms.Alias.fromAliasName(this, 'SnsKey', 'alias/aws/sns'),
    });
    const action = new cwActions.SnsAction(alarmTopic);

    this.alarms = [
      new cloudwatch.Alarm(this, 'Target5xxAlarm', {
        alarmDescription: 'The app returned 5xx responses',
        metric: targetGroup.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, {
          period: Duration.minutes(1),
          statistic: 'Sum',
        }),
        threshold: 10,
        evaluationPeriods: 5,
        datapointsToAlarm: 3,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }),
      new cloudwatch.Alarm(this, 'UnhealthyHostsAlarm', {
        alarmDescription: 'At least one target is failing /healthz',
        metric: targetGroup.metrics.unhealthyHostCount({ period: Duration.minutes(1) }),
        threshold: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 3,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }),
      new cloudwatch.Alarm(this, 'ServiceCpuAlarm', {
        alarmDescription: 'Service CPU is high even after autoscaling',
        metric: this.service.metricCpuUtilization({ period: Duration.minutes(5) }),
        threshold: 85,
        evaluationPeriods: 3,
      }),
    ];
    for (const alarm of this.alarms) alarm.addAlarmAction(action);

    // --- Reviewed cdk-nag findings -----------------------------------------
    acknowledge(
      taskDefinition,
      'ECS2',
      'Only non-secret settings (NODE_ENV, PORT, APP_ENV) are plain env vars; ' +
        'database credentials are injected from Secrets Manager.',
    );
    acknowledge(
      taskDefinition.obtainExecutionRole(),
      'IAM5[Resource::*]',
      'ecr:GetAuthorizationToken does not support resource-level permissions. ' +
        'Pull and secret permissions are scoped to this repository and secret.',
    );
    acknowledge(
      albSecurityGroup,
      'EC23',
      'Public load balancer: only TCP 443 is open to the internet, by design.',
    );
    acknowledge(
      accessLogs,
      'S1',
      'This bucket is the access-log destination itself; logging it would recurse.',
    );
  }
}
