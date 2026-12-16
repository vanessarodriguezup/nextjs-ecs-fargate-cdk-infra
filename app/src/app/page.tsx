import { describeDatabase } from '@/lib/database-url';

export const dynamic = 'force-dynamic';

export default function Home() {
  return (
    <main>
      <h1>Next.js on ECS Fargate</h1>
      <p>
        Environment: <code>{process.env.APP_ENV ?? 'local'}</code>
      </p>
      <p>
        Database: <code>{describeDatabase(process.env)}</code>
      </p>
      <p>
        Health check: <a href="/healthz">/healthz</a>
      </p>
    </main>
  );
}
