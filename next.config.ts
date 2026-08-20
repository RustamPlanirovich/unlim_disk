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

  // An externalised package is required at runtime, so all of it has to reach the
  // standalone output. Tracing alone brought over 1.1 MB of gramjs's 2.7 MB —
  // it loads parts of `tl/` in ways the tracer cannot follow — and a partial copy
  // is worse than none.
  outputFileTracingIncludes: {
    '*': ['node_modules/telegram/**'],
  },

  // gramjs must exist as exactly one module instance, so it is required at
  // runtime instead of being bundled.
  //
  // Its API is built on `instanceof`: `uploadFile` decides whether it may stream
  // from disk with `file instanceof CustomFile`, `_fileToMedia` recognises an
  // uploaded handle with `instanceof Api.InputFile`, and the client validates its
  // own session the same way. Bundled, the same module can be duplicated across
  // chunks — and whether it is depends on the chunk layout of that particular
  // build, so uploads worked in one build and died in the next on "Could not
  // create buffer from file [object Object]" with no source change between them.
  //
  // This only externalises the specifier `telegram`, not `telegram/sessions` or
  // `telegram/client/uploads`, which would still be bundled and reintroduce the
  // split. Everything the app needs is therefore reached through the package
  // root, from lib/telegram/gramjs.ts — see the note there.
  serverExternalPackages: ['telegram'],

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
