const TIMEOUT_MS = 2000;

try {
  const response = await fetch(`http://127.0.0.1:${process.env.WEB_PORT}/privacy`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    process.exit(1);
  }
} catch {
  process.exit(1);
}
