import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The Docker build sets NEXT_STANDALONE=1 to emit a self-contained server
  // (.next/standalone) for a small image. Off by default because standalone
  // tracing creates symlinks, which Windows only allows in Developer Mode.
  output: process.env.NEXT_STANDALONE === '1' ? 'standalone' : undefined,
  // This app lives in a pnpm workspace; trace dependencies from the repo root.
  outputFileTracingRoot: path.join(import.meta.dirname, '..'),
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
