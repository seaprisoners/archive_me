const PORTS = [process.env.WEB_PORT, process.env.DEMO_WEB_PORT];
const TIMEOUT_MS = 2000;

async function answers(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/privacy`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    return response.ok;
  } catch {
    return false;
  }
}

let healthy = false;
for (const port of PORTS) {
  if (await answers(port)) {
    healthy = true;
  }
}

if (!healthy) {
  process.exit(1);
}
