import { Match } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { resources, synth } from './synth';

const ENVS = ['dev', 'prod'] as const;

interface IngressRule {
  CidrIp?: string;
  CidrIpv6?: string;
  FromPort?: number;
  ToPort?: number;
}

describe.each(ENVS)('%s: network exposure', (env) => {
  const { all, app, data } = synth(env);

  it('only the ALB is reachable from the internet, and only on 443', () => {
    const open: Array<{ group: string; from?: number; to?: number }> = [];
    for (const template of all) {
      for (const [id, sg] of Object.entries(template.findResources('AWS::EC2::SecurityGroup'))) {
        const ingress =
          (sg as { Properties: { SecurityGroupIngress?: IngressRule[] } }).Properties
            .SecurityGroupIngress ?? [];
        for (const rule of ingress) {
          if (rule.CidrIp === '0.0.0.0/0' || rule.CidrIpv6 === '::/0') {
            open.push({ group: id, from: rule.FromPort, to: rule.ToPort });
          }
        }
      }
      for (const rule of resources(template, 'AWS::EC2::SecurityGroupIngress')) {
        const p = rule.Properties as IngressRule;
        expect(p.CidrIp).not.toBe('0.0.0.0/0');
        expect(p.CidrIpv6).not.toBe('::/0');
      }
    }
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ from: 443, to: 443 });
    expect(open[0]?.group).toMatch(/^AlbSecurityGroup/);
  });

  it('the load balancer listens on HTTPS 443 only', () => {
    app.resourceCountIs('AWS::ElasticLoadBalancingV2::Listener', 1);
    app.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      Port: 443,
      Protocol: 'HTTPS',
      SslPolicy: Match.stringLikeRegexp('TLS'),
    });
  });

  it('the database is private, encrypted and reachable only from the service', () => {
    data.hasResourceProperties('AWS::RDS::DBInstance', {
      PubliclyAccessible: false,
      StorageEncrypted: true,
      Engine: 'postgres',
      EngineVersion: Match.stringLikeRegexp('^16\\.'),
    });
    // The DB security group has no inline ingress at all...
    data.hasResourceProperties('AWS::EC2::SecurityGroup', {
      GroupDescription: Match.stringLikeRegexp('PostgreSQL'),
      SecurityGroupIngress: Match.absent(),
    });
    // ...and exactly one rule, from the service security group, on 5432.
    const rules = resources(app, 'AWS::EC2::SecurityGroupIngress').filter(
      (r) => r.Properties?.FromPort === 5432,
    );
    expect(rules).toHaveLength(1);
    expect(rules[0]?.Properties).toMatchObject({
      ToPort: 5432,
      SourceSecurityGroupId: {
        'Fn::GetAtt': [expect.stringMatching(/^ServiceSecurityGroup/), 'GroupId'],
      },
    });
  });

  it('the database lives in isolated subnets', () => {
    const groups = resources(data, 'AWS::RDS::DBSubnetGroup');
    expect(groups).toHaveLength(1);
    const subnetRefs = JSON.stringify(groups[0]?.Properties?.SubnetIds);
    expect(subnetRefs).toMatch(/dataSubnet/);
    expect(subnetRefs).not.toMatch(/publicSubnet|appSubnet/);
  });

  it('tasks run in private subnets without public IPs', () => {
    app.hasResourceProperties('AWS::ECS::Service', {
      NetworkConfiguration: {
        AwsvpcConfiguration: { AssignPublicIp: 'DISABLED' },
      },
    });
  });
});

describe.each(ENVS)('%s: encryption', (env) => {
  const { app, data } = synth(env);

  it('encrypts data at rest everywhere', () => {
    data.hasResourceProperties('AWS::RDS::DBInstance', { StorageEncrypted: true });
    for (const bucket of resources(app, 'AWS::S3::Bucket')) {
      expect(bucket.Properties?.BucketEncryption).toBeDefined();
    }
    app.hasResourceProperties('AWS::SNS::Topic', { KmsMasterKeyId: Match.anyValue() });
    // ECR always encrypts at rest; AES256 is the default, so CDK omits it.
    app.hasResourceProperties('AWS::ECR::Repository', {
      EncryptionConfiguration: Match.absent(),
      ImageScanningConfiguration: { ScanOnPush: true },
    });
  });

  it('requires TLS to the database and to S3', () => {
    data.hasResourceProperties('AWS::RDS::DBParameterGroup', {
      Parameters: { 'rds.force_ssl': '1' },
    });
    app.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    });
  });
});

describe.each(ENVS)('%s: least-privilege IAM', (env) => {
  const { app } = synth(env);
  const policies = resources(app, 'AWS::IAM::Policy');
  const policyFor = (rolePrefix: RegExp) =>
    policies.filter((p) =>
      JSON.stringify(p.Properties?.Roles).match(new RegExp(`"Ref":"${rolePrefix.source}`)),
    );

  it('only the execution role can read the database secret, and only that secret', () => {
    const statements = policies.flatMap(
      (p) =>
        (p.Properties?.PolicyDocument as { Statement: Array<Record<string, unknown>> }).Statement,
    );
    const secretReads = statements.filter((s) =>
      JSON.stringify(s.Action).includes('secretsmanager:GetSecretValue'),
    );
    expect(secretReads).toHaveLength(1);
    // A single, imported secret ARN: never "*".
    expect(JSON.stringify(secretReads[0]?.Resource)).toMatch(/Fn::ImportValue/);
    expect(secretReads[0]?.Resource).not.toBe('*');

    const execPolicies = policyFor(/TaskDefExecutionRole/);
    expect(JSON.stringify(execPolicies)).toContain('secretsmanager:GetSecretValue');
  });

  it('the task role (application code) has no Secrets Manager or wildcard access', () => {
    const taskPolicies = policyFor(/TaskDefTaskRole/);
    const json = JSON.stringify(taskPolicies);
    expect(json).not.toContain('secretsmanager');
    expect(json).not.toMatch(/"Action":"\*"/);
  });
});

describe.each(ENVS)('%s: operations', (env) => {
  const { app } = synth(env);

  it('defines three alarms, all wired to the alarm topic', () => {
    const alarms = resources(app, 'AWS::CloudWatch::Alarm');
    expect(alarms).toHaveLength(3);
    for (const alarm of alarms) {
      expect(JSON.stringify(alarm.Properties?.AlarmActions)).toMatch(/AlarmTopic/);
    }
  });

  it('rolls back failed deployments automatically', () => {
    app.hasResourceProperties('AWS::ECS::Service', {
      DeploymentConfiguration: {
        DeploymentCircuitBreaker: { Enable: true, Rollback: true },
        MinimumHealthyPercent: 100,
      },
    });
  });

  it('scales on CPU and on requests per target', () => {
    const policies = resources(app, 'AWS::ApplicationAutoScaling::ScalingPolicy');
    const metrics = policies.map(
      (p) =>
        (
          p.Properties?.TargetTrackingScalingPolicyConfiguration as {
            PredefinedMetricSpecification: { PredefinedMetricType: string };
          }
        ).PredefinedMetricSpecification.PredefinedMetricType,
    );
    expect(metrics.sort()).toEqual(['ALBRequestCountPerTarget', 'ECSServiceAverageCPUUtilization']);
  });

  it('keeps container logs with a retention policy', () => {
    app.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: Match.anyValue() });
  });
});

describe('environment differences', () => {
  it('prod: Multi-AZ, deletion protection, snapshot on delete, 2+ tasks', () => {
    const { data, app } = synth('prod');
    data.hasResourceProperties('AWS::RDS::DBInstance', {
      MultiAZ: true,
      DeletionProtection: true,
    });
    data.hasResource('AWS::RDS::DBInstance', { DeletionPolicy: 'Snapshot' });
    app.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 2 });
    app.hasResourceProperties('AWS::ApplicationAutoScaling::ScalableTarget', {
      MinCapacity: 2,
      MaxCapacity: 6,
    });
  });

  it('dev: single-AZ, disposable, one task', () => {
    const { data, app } = synth('dev');
    data.hasResourceProperties('AWS::RDS::DBInstance', {
      MultiAZ: false,
      DeletionProtection: false,
    });
    data.hasResource('AWS::RDS::DBInstance', { DeletionPolicy: 'Delete' });
    app.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 1 });
  });

  it('NAT gateways: one in dev, one per AZ in prod', () => {
    synth('dev').network.resourceCountIs('AWS::EC2::NatGateway', 1);
    synth('prod').network.resourceCountIs('AWS::EC2::NatGateway', 2);
  });
});
