#!/usr/bin/env bash
# The Movies app's deploys (docs/deployment.md): what runs is always main on GitHub.
# Installed as /usr/local/bin/movies-deploy; movies-deploy.timer runs `auto` every minute.
#
#   movies-deploy auto      deploy main if it moved (skips a commit that already failed, and holds)
#   movies-deploy now       the same, right away, and tries a failed commit again
#   movies-deploy status    what's deployed, what's on main, failures, holds
#   movies-deploy rollback  go back to the image before the last deploy; holds until main moves
#   movies-deploy hold [why] / release   pause and resume automatic deploys
#
# A deploy builds the commit into a new image while the old container keeps running (the build type-checks and runs
# the tests), then swaps containers and waits for the health check; if the new one isn't healthy, the old image comes
# back. A failure is kept in state/failed for monitoring to pick up.
set -euo pipefail
HERE=${MOVIES_HOME:-/srv/services/movies}
REPO=$HERE/repo
STATE=$HERE/state
URL=${MOVIES_REPO_URL:-https://github.com/aleto44/movies.git}
mkdir -p "$STATE"
cd "$HERE"

log() { echo "$(date '+%F %T') $*"; }

exec 9>"$STATE/lock"
flock 9

fetch() {
  [ -d "$REPO/.git" ] || git clone -q --no-checkout "$URL" "$REPO"
  git -C "$REPO" fetch -q origin main
  git -C "$REPO" rev-parse origin/main
}

wait_healthy() {
  local state=missing
  for _ in $(seq 1 60); do
    state=$(docker inspect -f '{{.State.Health.Status}}' movies 2>/dev/null || echo missing)
    [ "$state" = healthy ] && return 0
    sleep 2
  done
  log "movies did not become healthy (state: $state)"
  docker logs --tail 40 movies || true
  return 1
}

install_if_changed() { # src dest mode
  if ! sudo cmp -s "$1" "$2"; then sudo install -m "$3" "$1" "$2"; echo "$2"; fi
}

deploy() {
  local commit=$1 short=${1:0:7} subject
  subject=$(git -C "$REPO" log -1 --format=%s "$commit" | tr -d "'\"\$\`\\\\")
  log "deploying $short: $subject"
  rm -rf src.new && mkdir src.new
  git -C "$REPO" archive "$commit" | tar -x -C src.new
  if docker image inspect movies:local >/dev/null 2>&1; then
    docker tag movies:local movies:previous
    [ -f .env ] && cp .env .env.previous
  fi
  if ! docker build --progress=plain -f src.new/deploy/Dockerfile -t movies:local src.new >"$STATE/build.log" 2>&1; then
    log "build failed for $short (state/build.log):"
    tail -n 30 "$STATE/build.log"
    docker image inspect movies:previous >/dev/null 2>&1 && docker tag movies:previous movies:local
    echo "$commit build failed: $subject" >"$STATE/failed"
    rm -rf src.new
    return 1
  fi
  rm -rf src.old
  [ -d src ] && mv src src.old
  mv src.new src
  rm -rf src.old
  install -m 644 src/deploy/docker-compose.yml docker-compose.yml
  install -m 644 src/deploy/snapshot.conf snapshot.conf
  mkdir -p data cache/posters secrets && chmod 700 secrets
  cat >.env <<ENV
MOVIES_COMMIT=$commit
MOVIES_SUBJECT='$subject'
MOVIES_DEPLOYED_AT=$(date -Is)
ENV
  docker compose up -d --no-build --quiet-pull 2>&1 | grep -v '^ *$' || true
  if ! wait_healthy; then
    log "$short isn't healthy; going back to the previous image"
    echo "$commit not healthy after deploy: $subject" >"$STATE/failed"
    if docker image inspect movies:previous >/dev/null 2>&1; then
      docker tag movies:previous movies:local
      [ -f .env.previous ] && cp .env.previous .env
      docker compose up -d --no-build 2>&1 | grep -v '^ *$' || true
      wait_healthy || log "the previous image isn't healthy either"
    fi
    return 1
  fi
  echo "$commit" >"$STATE/deployed"
  rm -f "$STATE/failed"
  docker image prune -f >/dev/null
  # This script, its timer and the helper commands come from the repo too.
  local changed
  changed=$(install_if_changed src/deploy/auto-deploy.sh /usr/local/bin/movies-deploy 755
    install_if_changed src/deploy/systemd/movies-deploy.service /etc/systemd/system/movies-deploy.service 644
    install_if_changed src/deploy/systemd/movies-deploy.timer /etc/systemd/system/movies-deploy.timer 644
    install_if_changed src/deploy/movies /usr/local/bin/movies 755
    install_if_changed src/deploy/import-from-ha /usr/local/bin/movies-import-from-ha 755)
  if grep -q systemd <<<"$changed"; then sudo systemctl daemon-reload; fi
  log "deployed $short"
}

cmd=${1:-auto}
case $cmd in
  auto|now)
    target=$(fetch)
    deployed=$(cat "$STATE/deployed" 2>/dev/null || true)
    if [ "$target" = "$deployed" ]; then [ "$cmd" = now ] && log "main ($target) is already deployed"; exit 0; fi
    if [ "$cmd" = auto ]; then
      held=$(cut -d' ' -f1 "$STATE/hold" 2>/dev/null || true)
      [ "$held" = '*' ] || [ "$held" = "$target" ] && exit 0
      [ "$(cut -d' ' -f1 "$STATE/failed" 2>/dev/null)" = "$target" ] && exit 0
    fi
    rm -f "$STATE/hold"
    deploy "$target" || { [ "$cmd" = auto ] && exit 0; exit 1; }
    ;;
  status)
    echo "deployed: $(cat "$STATE/deployed" 2>/dev/null || echo none)"
    grep -E '^MOVIES_(SUBJECT|DEPLOYED_AT)=' .env 2>/dev/null | sed 's/^MOVIES_/  /' || true
    echo "main:     $(git -C "$REPO" rev-parse origin/main 2>/dev/null || echo unknown) (as last fetched)"
    [ -f "$STATE/failed" ] && echo "failed:   $(cat "$STATE/failed")"
    [ -f "$STATE/hold" ] && echo "on hold:  $(cat "$STATE/hold")"
    docker inspect -f 'container: {{.State.Status}} ({{.State.Health.Status}})' movies 2>/dev/null || echo "container: missing"
    ;;
  rollback)
    docker image inspect movies:previous >/dev/null || { echo "no previous image"; exit 1; }
    docker tag movies:previous movies:local
    [ -f .env.previous ] && cp .env.previous .env
    docker compose up -d --no-build
    wait_healthy
    prev=$(sed -n 's/^MOVIES_COMMIT=//p' .env)
    echo "$prev" >"$STATE/deployed"
    echo "$(git -C "$REPO" rev-parse origin/main) rolled back to ${prev:0:7} on $(date -Is)" >"$STATE/hold"
    log "rolled back to ${prev:0:7}; the next commit on main deploys again ('movies-deploy hold' to stop that)"
    ;;
  hold) echo "* ${2:-held by hand} ($(date -Is))" >"$STATE/hold"; log "automatic deploys are on hold" ;;
  release) rm -f "$STATE/hold"; log "automatic deploys are on" ;;
  *) sed -n '2,10p' "$0"; exit 2 ;;
esac
