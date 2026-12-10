import type { NextConfig } from 'next';
import path from 'node:path';

// The API sets its own headers; these cover the pages.
const pageHeaders = [
  // No other site may show these pages in a frame (clickjacking).
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

const config: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: '/((?!api/).*)', headers: pageHeaders }];
  },
  transpilePackages: ['@avp/client'],
  turbopack: { root: path.join(import.meta.dirname, '../..') },
  // Same-origin proxy so the refresh cookie is first-party. Read at build time.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${process.env.API_URL ?? 'http://127.0.0.1:4000'}/:path*` }];
  },
};
export default config;
