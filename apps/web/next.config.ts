import type { NextConfig } from 'next';
import path from 'node:path';

const config: NextConfig = {
  transpilePackages: ['@avp/client'],
  turbopack: { root: path.join(import.meta.dirname, '../..') },
  // Same-origin proxy so the refresh cookie is first-party. Read at build time.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${process.env.API_URL ?? 'http://127.0.0.1:4000'}/:path*` }];
  },
};
export default config;
