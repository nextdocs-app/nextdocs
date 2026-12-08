#!/usr/bin/env bash
set -euo pipefail

# Dump both PostgreSQL databases (nextdocs metadata + nextdocs_yhub Y.Docs) into
# ${DATA_DIR}/backups alongside uploaded attachments.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-${ROOT_DIR}/.env}"
COMPOSE_FILE="${ROOT_DIR}/docker-compose.prod.yml"
RETENTION_DAYS="${RETENTION_DAYS:-7}"

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "Missing env file: ${ENV_FILE}" >&2
  exit 1
fi

# Resolve settings through Compose so inline comments and quoting match Compose itself,
# without ever evaluating .env as shell code.
COMPOSE_ENV="$(docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" config --environment)"

read_env_value() {
  local key="$1"
  local value=""
  local line
  while IFS= read -r line; do
    if [[ "${line}" == "${key}="* ]]; then
      value="${line#*=}"
    fi
  done <<< "${COMPOSE_ENV}"
  printf '%s' "${value}"
}

DATA_DIR="${DATA_DIR:-$(read_env_value DATA_DIR)}"
DATA_DIR="${DATA_DIR:-${ROOT_DIR}/data}"
if [[ "${DATA_DIR}" != /* ]]; then
  DATA_DIR="${ROOT_DIR}/${DATA_DIR#./}"
fi
POSTGRES_USER="${POSTGRES_USER:-$(read_env_value POSTGRES_USER)}"
POSTGRES_USER="${POSTGRES_USER:-nextdocs}"
POSTGRES_DB="${POSTGRES_DB:-$(read_env_value POSTGRES_DB)}"
POSTGRES_DB="${POSTGRES_DB:-nextdocs}"
YHUB_POSTGRES_DB="${YHUB_POSTGRES_DB:-$(read_env_value YHUB_POSTGRES_DB)}"
YHUB_POSTGRES_DB="${YHUB_POSTGRES_DB:-nextdocs_yhub}"

BACKUP_DIR="${DATA_DIR}/backups"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
CURRENT_TMP=""

cleanup() {
  if [[ -n "${CURRENT_TMP}" ]]; then
    rm -f "${CURRENT_TMP}"
  fi
}
trap cleanup EXIT

umask 077
mkdir -p "${BACKUP_DIR}"

dump_db() {
  local db="$1"
  local target="${BACKUP_DIR}/${db}-${STAMP}.dump"
  CURRENT_TMP="${target}.part"
  docker compose -f "${COMPOSE_FILE}" --env-file "${ENV_FILE}" exec -T postgres \
    pg_dump -U "${POSTGRES_USER}" -Fc "${db}" > "${CURRENT_TMP}"
  mv "${CURRENT_TMP}" "${target}"
  CURRENT_TMP=""
  echo "Created ${target}"
}

dump_db "${POSTGRES_DB}"
dump_db "${YHUB_POSTGRES_DB}"

find "${BACKUP_DIR}" -maxdepth 1 -type f -name '*.dump' -mtime +"${RETENTION_DAYS}" -delete
