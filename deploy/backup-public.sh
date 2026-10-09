#!/bin/sh
# Consistent offline snapshot of this stack only; never stops other services.
# Stop this stack's backend and db in Portainer before running. Keep web up.
set -eu
umask 077
: "${BACKUP_ROOT:?Set a private server backup directory outside Docker volumes}"
: "${DEPLOY_ENV_FILE:?Set the private production environment file}"
: "${AI_KEY_FILE:?Set the private AI credential file (empty when disabled)}"
STACK_NAME=${STACK_NAME:-teacher-platform-public}
DB_VOLUME=${DB_VOLUME:-teacher-platform-public-db}
FILES_VOLUME=${FILES_VOLUME:-teacher-platform-public-files}
test -f "$DEPLOY_ENV_FILE"
test -f "$AI_KEY_FILE"
for service in backend db; do
  running=$(docker ps -q --filter "label=com.docker.compose.project=$STACK_NAME" --filter "label=com.docker.compose.service=$service")
  if [ -n "$running" ]; then
    echo "Stop $STACK_NAME/$service in Portainer first; no snapshot was created." >&2
    exit 1
  fi
done
db=$(docker ps -aq --filter "label=com.docker.compose.project=$STACK_NAME" --filter 'label=com.docker.compose.service=db')
case "$db" in ''|*' '*) echo 'Exactly one stopped database container is required.' >&2; exit 1;; esac
test "$(printf '%s\n' "$db" | wc -l)" -eq 1
backend=$(docker ps -aq --filter "label=com.docker.compose.project=$STACK_NAME" --filter 'label=com.docker.compose.service=backend')
test -n "$backend"
test "$(printf '%s\n' "$backend" | wc -l)" -eq 1
image=$(docker inspect --format '{{.Image}}' "$db")
actual_volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$db")
test "$actual_volume" = "$DB_VOLUME"
actual_files=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/.data"}}{{.Name}}{{end}}{{end}}' "$backend")
test "$actual_files" = "$FILES_VOLUME"
test "$DB_VOLUME" != "$FILES_VOLUME"
BACKUP_ROOT=$(realpath -m "$BACKUP_ROOT")
for volume in "$DB_VOLUME" "$FILES_VOLUME"; do
  # Also catches another project or an unlabeled container using these volumes.
  # Conservatively refuse even a running read-only mount during the snapshot.
  if [ -n "$(docker ps -q --filter "volume=$volume")" ]; then
    echo "Volume $volume is still attached to a running container; refusing snapshot." >&2
    exit 1
  fi
  mountpoint=$(docker volume inspect --format '{{.Mountpoint}}' "$volume")
  mountpoint=$(realpath "$mountpoint")
  case "$BACKUP_ROOT/" in "$mountpoint/"*) echo 'Backup directory must be outside source volumes.' >&2; exit 1;; esac
done
mkdir -p "$BACKUP_ROOT"
chmod 700 "$BACKUP_ROOT"
destination="$BACKUP_ROOT/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir "$destination"
destination=$(cd "$destination" && pwd)
for pair in "$DB_VOLUME:database.tar.gz" "$FILES_VOLUME:files.tar.gz"; do
  volume=${pair%:*}
  archive=${pair#*:}
  docker run --rm --network none --read-only --entrypoint tar \
    --mount "type=volume,src=$volume,dst=/source,readonly" \
    --mount "type=bind,src=$destination,dst=/backup" \
    "$image" -czf "/backup/$archive" -C /source .
done
cp "$DEPLOY_ENV_FILE" "$destination/production.env"
cp "$AI_KEY_FILE" "$destination/deepseek.env"
docker inspect --format '{{.Image}}' "$db" > "$destination/postgres-image-id.txt"
printf '%s\n' "$STACK_NAME" > "$destination/stack-name.txt"
(cd "$destination" && sha256sum database.tar.gz files.tar.gz production.env deepseek.env postgres-image-id.txt stack-name.txt > SHA256SUMS)
chmod 600 "$destination"/*
printf 'Snapshot completed: %s\nRestart db, then backend in Portainer and verify readiness.\n' "$destination"
