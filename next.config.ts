import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: 'standalone',

  // Runtime state must never be baked into the build artifact: the tracer
  // otherwise copies data/ (databases, WAL files, logs) and dist/ into
  // .next/standalone — a multi-gigabyte bundle whose stale copy of data/ would
  // shadow the real one if the server were started from inside it.
  //
  // This covers route entries only; Next applies these globs per route, so the
  // instrumentation entry is not affected by them. The `postbuild:prune` script
  // in package.json removes what slips through.
  outputFileTracingExcludes: {
    '*': [
      'data/**',
      'dist/**',
      '.next/cache/**',
    ],
  },

  experimental: {
    proxyClientMaxBodySize: '450mb',
  },

  async headers() {
    return [
      {
        // Allow framing for API stream endpoint (for PDF viewing)
        source: '/api/stream',
        headers: [
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
        ],
      },
      {
        // Deny framing for all other pages
        source: '/:path*',
        headers: [
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
    ];
  },

  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },

  compress: true,
};

export default nextConfig;
