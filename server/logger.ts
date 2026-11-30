export function logInfo(scope: string, message: string, details?: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const suffix = details ? ` | ${JSON.stringify(details)}` : '';
  console.log(`[${ts}] [INFO] [${scope}] ${message}${suffix}`);
}

export function logWarn(scope: string, message: string, details?: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const suffix = details ? ` | ${JSON.stringify(details)}` : '';
  console.warn(`[${ts}] [WARN] [${scope}] ${message}${suffix}`);
}

export function logError(scope: string, message: string, err?: unknown): void {
  const ts = new Date().toISOString();
  const detail =
    err instanceof Error
      ? `${err.message}${err.stack ? `\n${err.stack}` : ''}`
      : err !== undefined
        ? String(err)
        : '';
  console.error(`[${ts}] [ERROR] [${scope}] ${message}${detail ? ` | ${detail}` : ''}`);
}
