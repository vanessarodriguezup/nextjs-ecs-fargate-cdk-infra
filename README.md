# nextjs-ecs-fargate-cdk-infra

[![CI](https://github.com/vanessarodriguezup/nextjs-ecs-fargate-cdk-infra/actions/workflows/ci.yml/badge.svg)](https://github.com/vanessarodriguezup/nextjs-ecs-fargate-cdk-infra/actions/workflows/ci.yml)

Production-shaped AWS infrastructure as code (CDK v2, TypeScript) to run a Next.js container on ECS Fargate with PostgreSQL. It is documented for a reviewer who will never deploy it.

> **Not deployed: synth and tests only.** Nothing in this repository or its CI has AWS credentials. CI runs `cdk synth`, cdk-nag and unit tests; no command here creates cloud resources.

## Why it exists

"It works on my laptop" rarely covers a production Next.js deployment. This repo shows the parts that matter in review: network tiers, private data, least-privilege IAM, encryption, autoscaling, alarms and safe rollouts. Every one of those properties is **asserted by tests** instead of claimed in prose. CI fails on a public database, a stray `0.0.0.0/0` rule or an unacknowledged cdk-nag finding.

## Architecture

```mermaid
flowchart TB
  user([Users]) -->|HTTPS 443| alb
  subgraph vpc[VPC 10.40.0.0/16 - 2 AZs]
    subgraph public[Public subnets]
      alb[Application Load Balancer<br/>TLS policy, HTTPS only]
      nat[NAT gateway<br/>dev: 1, prod: 1 per AZ]
    end
    subgraph app[Private app subnets]
      svc[ECS Fargate service<br/>Next.js on ARM64<br/>circuit breaker + rollback]
    end
    subgraph data[Isolated data subnets - no internet route]
      rds[(RDS PostgreSQL 16<br/>encrypted, force SSL<br/>prod: Multi-AZ)]
    end
    alb -->|3000| svc
    svc -->|5432, SG to SG| rds
    svc -.->|egress| nat
  end
  ecr[(ECR<br/>immutable tags, scan on push)] -.->|image pull| svc
  sm[Secrets Manager<br/>generated DB credentials] -.->|injected at task start<br/>by execution role| svc
  svc -->|logs| cw[CloudWatch Logs]
  cw --> alarms[3 alarms] --> sns[SNS topic, KMS-encrypted]
  alb -->|access logs| s3[(S3, encrypted, TLS only)]
```

### Stacks

| Stack                   | Contents                                                                                                     | Depends on    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ | ------------- |
| `NextApp-<env>-Network` | VPC with public / private-with-egress / isolated subnets, NAT, VPC flow logs (rejected traffic)              | none          |
| `NextApp-<env>-Data`    | RDS PostgreSQL 16, its security group (no ingress rules), generated secret in Secrets Manager                | Network       |
| `NextApp-<env>-App`     | ECR, ECS cluster + Fargate service, ALB + HTTPS listener, autoscaling, logs, 3 alarms + SNS, DB ingress rule | Network, Data |

Dependencies flow one way (Network → Data → App). The App stack owns the rule that opens the database to its own security group, so the Data stack never needs to know about its clients and redeploying App never touches the database.

### Environments

Selected with CDK context, e.g. `-c env=prod`. All differences live in [`lib/config.ts`](lib/config.ts).

| Setting                   | dev                       | prod                                          |
| ------------------------- | ------------------------- | --------------------------------------------- |
| NAT gateways              | 1                         | 2 (one per AZ)                                |
| RDS instance              | `db.t4g.micro`, single-AZ | `db.m7g.large`, **Multi-AZ**                  |
| Deletion protection       | off, destroy on delete    | **on**, snapshot on delete, ECR/logs retained |
| Backups                   | 1 day                     | 14 days                                       |
| Fargate task              | 0.25 vCPU / 512 MiB       | 0.5 vCPU / 1 GiB                              |
| Tasks (desired / min–max) | 1 / 1–2                   | **2 / 2–6**                                   |
| Log retention             | 7 days                    | 90 days                                       |

## Stack

| Concern       | Choice                                                          |
| ------------- | --------------------------------------------------------------- |
| IaC           | AWS CDK v2 (TypeScript), three stacks                           |
| Policy checks | cdk-nag v3, AwsSolutions pack (runs on every synth and test)    |
| Tests         | Vitest + `aws-cdk-lib/assertions` (snapshot + assertion tests)  |
| Container     | Next.js 15 standalone server, `node:22-alpine`, non-root, ARM64 |
| CI            | GitHub Actions: lint, typecheck, tests, `cdk synth` (no deploy) |
| Tooling       | pnpm workspace, TypeScript `strict`, ESLint, Prettier           |

## Run locally

Prerequisites: Node 22+ and pnpm 9. No AWS account or credentials needed.

```bash
pnpm install

# Synthesize CloudFormation for both environments (also runs cdk-nag)
pnpm synth
ls cdk.out/*.template.json

# Synthesize one environment, optionally with a real image tag / certificate
npx cdk synth --all -c env=prod -c imageTag=3f2a1bc -c certificateArn=arn:aws:acm:...

# Run the placeholder app
pnpm --filter app dev        # http://localhost:3000 and /healthz
```

The container image builds from the repo root (not run in CI):

```bash
docker build --platform linux/arm64 -f app/Dockerfile -t web .
```

## Tests

```bash
pnpm test          # all tests (CDK + app)
pnpm test:update   # accept intentional snapshot changes
pnpm lint && pnpm typecheck
```

What the tests prove, for **both** dev and prod:

- **cdk-nag:** synthesis fails on any unacknowledged AwsSolutions finding. A regression test opens SSH to the world and expects synth to fail.
- **Network exposure:** the only `0.0.0.0/0` ingress in all three stacks is the ALB on 443. The only listener is HTTPS 443. The database security group has a single ingress rule, from the service security group on 5432. RDS sits in the isolated subnets. Tasks get no public IP.
- **Encryption:** RDS storage, S3, SNS (KMS) and ECR are encrypted at rest. TLS is required for RDS (`rds.force_ssl`) and S3 (deny `aws:SecureTransport=false`).
- **Least privilege:** exactly one IAM statement can read a secret. It belongs to the task **execution** role and is scoped to the database secret ARN. The task role, which application code runs as, has no Secrets Manager access.
- **Operations:** 3 alarms, all wired to SNS. The deployment circuit breaker rolls back. Autoscaling tracks both CPU and requests per target. Log retention is set.
- **Environment differences:** Multi-AZ, deletion protection, snapshot policy, task counts and NAT count per environment.
- **Snapshots** of all six templates, so any infrastructure change shows up as a readable diff in review.
- The app's `databaseUrl()` builds a correctly percent-encoded URL from the secret fields and never logs the password.

### cdk-nag acknowledgements

Every acknowledged rule sits next to its construct with a reason ([`lib/nag.ts`](lib/nag.ts)):

| Rule        | Where                              | Reason                                                                        |
| ----------- | ---------------------------------- | ----------------------------------------------------------------------------- |
| SMG4        | DB secret                          | Rotation would break tasks that read the password at start-up; see next steps |
| RDS11       | DB instance                        | A non-default port is obscurity; the DB is isolated and SG-restricted         |
| RDS3, RDS10 | DB instance (dev only)             | dev is single-AZ and disposable by design; prod enables both                  |
| ECS2        | Task definition                    | Only non-secret env vars; credentials come from Secrets Manager               |
| IAM5        | Execution role, `Resource::*` only | `ecr:GetAuthorizationToken` has no resource-level permissions                 |
| EC23        | ALB security group                 | Public load balancer; only 443 is open                                        |
| S1          | ALB access-log bucket              | It is the log destination itself                                              |

## Design decisions and tradeoffs

- **Secrets are injected by the ECS agent, not read by the app.** The execution role pulls five fields of the RDS secret into environment variables at task start. Application code (the task role) never gets Secrets Manager permissions, so an RCE in the app cannot list or read other secrets. The cost: a rotated password only reaches new tasks, which is why rotation is deferred (see below).
- **Three stacks with one-way dependencies.** The database has a different lifecycle and blast radius from the app. Keeping the DB ingress rule in the App stack (via an explicit `CfnSecurityGroupIngress`) avoids a cross-stack cycle; CDK's `addIngressRule` would place it in the Data stack.
- **Isolated data subnets.** RDS has no route to or from the internet at all, not just "no public IP".
- **Liveness check without the database.** `/healthz` does not query Postgres. If the DB has an outage, replacing every healthy web task would turn a partial outage into a full one. DB health belongs in alarms, not in ECS liveness.
- **Graviton (ARM64) tasks and `gp3` storage:** roughly 20% cheaper for the same work. The image is built for `linux/arm64`.
- **Immutable ECR tags + `imageTag` context.** Each deploy names an exact image (a git SHA), so a rollback is a redeploy of the previous tag, and `cdk diff` shows which image changes.
- **dev/prod as data, not code branches.** One `EnvConfig` object per environment, validated in tests, instead of `if (prod)` scattered through constructs.

## Cost estimate (order of magnitude)

Rough us-east-1 on-demand figures, excluding traffic and data transfer. Check with the AWS Pricing Calculator before deploying.

| Item                       | dev (≈ / month) | prod (≈ / month) |
| -------------------------- | --------------- | ---------------- |
| NAT gateway(s)             | $35             | $70              |
| ALB                        | $20             | $25              |
| RDS                        | $15             | $250 (Multi-AZ)  |
| Fargate (ARM)              | $8              | $30              |
| Logs, alarms, secrets, ECR | $5              | $15              |
| **Total**                  | **≈ $80**       | **≈ $400**       |

NAT gateways and the ALB bill by the hour even when idle. **Destroy dev when idle** (`npx cdk destroy --all -c env=dev`). VPC endpoints for ECR, Logs and Secrets Manager can replace the NAT in dev.

## How I would deploy safely

1. **One-time setup:** `cdk bootstrap` in each account. Create a GitHub **OIDC** identity provider and a deploy role per environment, trusted only for this repo and branch (`repo:<owner>/<repo>:ref:refs/heads/main`). No long-lived AWS keys in GitHub.
2. **First deploy order:** Network → Data → App with `desiredCount` 0 (or deploy ECR first). Then push the first image and set the real desired count, so the service never waits on a missing image.
3. **Per change, in CI:** build and push the image tagged with the git SHA. Run `cdk diff -c env=prod -c imageTag=<sha>` and post it to the pull request. Any IAM or security-group change gets a human review (CDK's `--require-approval broadening`).
4. **Promotion:** deploy to dev automatically on merge. Deploy prod through a GitHub **environment with required reviewers** (manual approval) using the prod OIDC role.
5. **Rollout safety:** the ECS deployment circuit breaker rolls back automatically when new tasks fail health checks. For traffic shifting with a bake time, switch the service to CodeDeploy blue/green (`deploymentController: CODE_DEPLOY`) with the 5xx alarm as the rollback trigger.
6. **Data safety:** prod RDS has deletion protection, a snapshot-on-delete policy and 14-day PITR. Before risky migrations, take a manual snapshot.

## Pointing it at the RLS starter

The companion repo [nextjs-postgres-rls-starter](https://github.com/vanessarodriguezup/nextjs-postgres-rls-starter) can replace `app/`:

1. Build its image with `output: 'standalone'` and push it to this ECR repository.
2. Run its migrations as a one-off ECS task using the admin secret, and store the `app_user` password in a **second** secret.
3. Inject that second secret into the service instead of the admin one, so the web tasks connect as the RLS-restricted role.

## Known limitations / what I'd do next

- **Never deployed.** Synth- and test-verified only. The certificate ARN is a placeholder; supply a real one with `-c certificateArn=...`. The image has not been built in CI.
- **No secret rotation yet.** Next step: RDS Proxy (or IAM database auth, already enabled on the instance) plus rotation, so tasks never hold a long-lived password.
- **No WAF, no HTTP→HTTPS redirect listener and no Route 53 record.** A WAF web ACL with AWS managed rules and a port-80 redirect would come next. The redirect is left out on purpose for now, so the "only 443 is public" test stays strict.
- **No dashboard.** A CloudWatch dashboard for latency, 5xx and DB connections would come next.
- **Single region.** No cross-region backups.

## License

[MIT](LICENSE)
