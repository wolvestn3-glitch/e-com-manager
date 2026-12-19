const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isUnsafeMethod(method: string) {
  return !SAFE_METHODS.has(method.toUpperCase());
}

function normalizeLoopbackHostname(hostname: string) {
  return hostname === "127.0.0.1" || hostname === "[::1]" ? "localhost" : hostname;
}

export function isSameOriginRequest(req: Request) {
  const origin = req.headers.get("origin");

  if (!origin) {
    return true;
  }

  let originUrl: URL;
  try {
    originUrl = new URL(origin.trim().replace(/\/+$/, ""));
  } catch {
    return false;
  }

  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const host = forwardedHost || req.headers.get("host")?.trim();

  if (!host) {
    return false;
  }

  const protocol = forwardedProto || new URL(req.url).protocol.replace(":", "");

  let expectedUrl: URL;
  try {
    expectedUrl = new URL(`${protocol}://${host}`);
  } catch {
    return false;
  }

  if (originUrl.origin === expectedUrl.origin) {
    return true;
  }

  return (
    originUrl.protocol === expectedUrl.protocol &&
    originUrl.port === expectedUrl.port &&
    normalizeLoopbackHostname(originUrl.hostname) ===
      normalizeLoopbackHostname(expectedUrl.hostname)
  );
}

export function isSameOriginUnsafeRequest(req: Request) {
  return !isUnsafeMethod(req.method) || isSameOriginRequest(req);
}
