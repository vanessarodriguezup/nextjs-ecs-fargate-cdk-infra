// Liveness for the ALB target group and the container health check. It does
// not touch the database: a DB outage should page via alarms, not make ECS
// kill and replace every healthy web task.
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
}
