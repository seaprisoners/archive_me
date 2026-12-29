#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "FAILED: $1"
  docker compose logs --tail 50
  exit 1
}

if [ -e .env ]; then
  echo "This test writes its own .env file and will not overwrite yours."
  exit 1
fi

cleanup() {
  docker rm -f archive-test > /dev/null 2>&1 || true
  docker compose down -v > /dev/null 2>&1 || true
  rm -f .env
}
trap cleanup EXIT

KEY=$(docker run --rm "$IMAGE:latest" node scripts/generate-key.js)
[ "${#KEY}" -eq 44 ] || fail "the key generator did not print a key"
sed -e "s|^ENCRYPTION_KEY=.*|ENCRYPTION_KEY=$KEY|" \
  -e "s|^DISCORD_TOKEN=.*|DISCORD_TOKEN=fake|" \
  -e "s|^DISCORD_CLIENT_ID=.*|DISCORD_CLIENT_ID=fake|" \
  -e "s|^DISCORD_CLIENT_SECRET=.*|DISCORD_CLIENT_SECRET=fake|" .env.example > .env

echo "The health check notices if the website is up or down"
HEALTH='node -e "require(\"http\").createServer((req, res) => res.end()).listen(3000)" & sleep 2; node scripts/healthcheck.js'
docker run --rm --init "$IMAGE:latest" sh -c "$HEALTH" || fail "the health check says a running website is down"
if docker run --rm "$IMAGE:latest" node scripts/healthcheck.js; then
  fail "the health check says a stopped website is up"
fi

echo "The app is not root and cannot change its own files"
[ "$(docker run --rm "$IMAGE:latest" id -u)" = "1000" ] || fail "the app runs as the wrong user"
if docker run --rm "$IMAGE:latest" sh -c "touch /app/src/x" 2> /dev/null; then
  fail "the app can change its own code"
fi

echo "Nothing private or unneeded is inside"
FILES=$(docker run --rm "$IMAGE:latest" ls -A /app | sort | tr '\n' ' ')
[ "$FILES" = "node_modules package.json scripts src " ] || fail "unexpected files: $FILES"

echo "Real app: starts the website, writes to the volume, and refuses a fake token"
docker compose run -T --name archive-test archive-me > /dev/null 2>&1 || true
LOGS=$(docker logs archive-test 2>&1)
echo "$LOGS"
echo "$LOGS" | grep -q "Website running" || fail "the website did not start"
echo "$LOGS" | grep -q "Could not log in to Discord" || fail "the fake token was not refused"
docker compose run -T --rm archive-me sh -c "test -s /data/archive.db" || fail "the archive is not in the volume"

echo "Everything works."
