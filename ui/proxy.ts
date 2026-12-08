import { NextResponse, type NextRequest } from "next/server";

// Clerk Bot Protection probes *.client.protect.clerk.com on port 8443/18443/…, and a
// CSP host-source without a port only matches 443. That is why the wildcard needs
// an explicit `:*` there; without it Clerk's probe fails on every page load.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://clerk.hookclip.pro https://*.clerk.com https://*.clerk.accounts.dev",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://img.clerk.com https://clerk.hookclip.pro",
  "font-src 'self'",
  "connect-src 'self' https://clerk.hookclip.pro https://*.clerk.com https://*.clerk.accounts.dev wss://*.clerk.accounts.dev https://*.clerk.hookclip.pro https://*.client.protect.clerk.com:*",
  "worker-src 'self' blob:",
  "frame-src 'self' https://clerk.hookclip.pro https://*.clerk.accounts.dev",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

export function proxy(request: NextRequest) {
  const response = NextResponse.next({ request: { headers: request.headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
