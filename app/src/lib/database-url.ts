/**
 * ECS injects the database credentials as separate variables, each read from
 * a field of the RDS-generated secret in Secrets Manager:
 *   DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD
 * This builds the DATABASE_URL an ORM expects. An explicit DATABASE_URL (for
 * local development) wins.
 */
export type Env = Record<string, string | undefined>;

const REQUIRED = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'] as const;

export function databaseUrl(env: Env): string | null {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (REQUIRED.some((key) => !env[key])) return null;

  const url = new URL('postgres://placeholder');
  url.hostname = env.DB_HOST!;
  url.port = env.DB_PORT!;
  url.pathname = `/${env.DB_NAME!}`;
  // URL setters percent-encode, so generated passwords with symbols are safe.
  url.username = env.DB_USER!;
  url.password = env.DB_PASSWORD!;
  url.searchParams.set('sslmode', 'require');
  return url.toString();
}

/** A log-safe description: never includes the password. */
export function describeDatabase(env: Env): string {
  const url = databaseUrl(env);
  if (!url) return 'not configured';
  const parsed = new URL(url);
  return `${parsed.hostname}:${parsed.port}${parsed.pathname}`;
}
