#!/usr/bin/env bash
# Build and roll out one environment from a checkout of the ref being deployed.
# Run by .github/workflows/deploy.yml on the compute runner, against the
# checkout in DEPLOY_APP_DIR (default: this script's repo). Also works by hand:
#   DEPLOY_ENV_DIR=/home/souper/git/soupi scripts/ci-deploy.sh <dev|prod> [vX.Y.Z]
# Only the api service is rebuilt. For prod it keeps the previous image as
# soupi:prod-previous, rolls back to it if the new container isn't healthy,
# tags a healthy build soupi:X.Y.Z and keeps the last three versions.
set -euo pipefail

cd "${DEPLOY_APP_DIR:-$(dirname "$0")/..}"

ENV_NAME="${1:?usage: ci-deploy.sh <dev|prod> [ref]}"
REF="${2:-}"
SERVICE=api
IMAGE=soupi
CONTAINER="soupi_${ENV_NAME}_api"
ENV_DIR="${DEPLOY_ENV_DIR:?set DEPLOY_ENV_DIR to the directory holding .env.$ENV_NAME}"
ENV_FILE=".env.$ENV_NAME"

case "$ENV_NAME" in dev | prod) ;; *)
    echo "error: environment must be dev or prod" >&2
    exit 1
    ;;
esac
if [ ! -f "$ENV_DIR/$ENV_FILE" ]; then
    echo "error: $ENV_DIR/$ENV_FILE not found" >&2
    exit 1
fi
# Compose reads the env file both for interpolation and as env_file, relative
# to this directory, so link the real one in (it never leaves compute).
ln -sfn "$ENV_DIR/$ENV_FILE" "$ENV_FILE"

compose() { docker compose --env-file "$ENV_FILE" "$@"; }

wait_healthy() {
    local status
    for _ in $(seq 1 60); do
        status="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo missing)"
        case "$status" in
            healthy) return 0 ;;
            unhealthy) break ;;
        esac
        sleep 5
    done
    echo "error: $CONTAINER is $status" >&2
    docker logs --tail 50 "$CONTAINER" >&2 || true
    return 1
}

echo "▶ Deploying $IMAGE ${REF:-(working tree)} to $ENV_NAME"

HAVE_PREVIOUS=false
if [ "$ENV_NAME" = prod ] && docker image inspect "$IMAGE:prod" >/dev/null 2>&1; then
    docker tag "$IMAGE:prod" "$IMAGE:prod-previous"
    HAVE_PREVIOUS=true
fi
if [ "$ENV_NAME" = prod ] && [ -n "$(docker ps -q -f name='^soupi_prod_db$')" ]; then
    BACKUP_DIR="${DEPLOY_BACKUP_DIR:-$HOME/backups/soupi}"
    mkdir -p "$BACKUP_DIR"
    backup="$BACKUP_DIR/soupi-prod-$(date +%Y%m%d-%H%M%S)-${REF:-manual}.sql.gz"
    echo "▶ pg_dump to $backup"
    docker exec soupi_prod_db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip >"$backup"
    # Keep the newest ten dumps.
    ls -1t "$BACKUP_DIR"/soupi-prod-*.sql.gz | tail -n +11 | xargs -r rm --
fi
compose build "$SERVICE"
# Starts anything that's down (db, tunnel) and recreates only what changed.
compose up -d

if ! wait_healthy; then
    if [ "$HAVE_PREVIOUS" = true ]; then
        echo "↩ Rolling back $ENV_NAME to the previous image" >&2
        docker tag "$IMAGE:prod-previous" "$IMAGE:prod"
        compose up -d --no-build "$SERVICE"
        wait_healthy || echo "error: the rollback isn't healthy either" >&2
    fi
    exit 1
fi

if [ "$ENV_NAME" = prod ] && [[ "$REF" =~ ^v([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
    docker tag "$IMAGE:prod" "$IMAGE:${BASH_REMATCH[1]}"
    docker images "$IMAGE" --format '{{.Tag}}' |
        grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | head -n -3 |
        while read -r old; do docker rmi "$IMAGE:$old" || true; done
fi
docker image prune -f >/dev/null

compose ps
echo "✓ $IMAGE $ENV_NAME is healthy"
