#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="$ROOT_DIR/mysql-data"
RUN_DIR="$ROOT_DIR/mysql-run"
MYSQLD="/opt/homebrew/opt/mysql/bin/mysqld"
MYSQLADMIN="/opt/homebrew/bin/mysqladmin"
MYSQL="/opt/homebrew/bin/mysql"
SOCKET="$RUN_DIR/mysql.sock"
PORT="3307"

mkdir -p "$DATA_DIR" "$RUN_DIR"

if [ ! -d "$DATA_DIR/mysql" ]; then
  "$MYSQLD" --initialize-insecure --datadir="$DATA_DIR" --basedir=/opt/homebrew/opt/mysql
fi

if [ -f "$RUN_DIR/mysql.pid" ] && kill -0 "$(cat "$RUN_DIR/mysql.pid")" 2>/dev/null; then
  echo "MySQL already running at socket $SOCKET"
else
  "$MYSQLD" \
    --datadir="$DATA_DIR" \
    --socket="$SOCKET" \
    --port="$PORT" \
    --pid-file="$RUN_DIR/mysql.pid" \
    --log-error="$RUN_DIR/mysql.err" \
    --mysqlx=0 \
    --bind-address=127.0.0.1 \
    --skip-name-resolve \
    --daemonize
fi

for _ in $(seq 1 60); do
  if "$MYSQLADMIN" --user=root --socket="$SOCKET" ping >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

"$MYSQLADMIN" --user=root --socket="$SOCKET" ping
"$MYSQL" --user=root --socket="$SOCKET" < "$ROOT_DIR/global_science_kg_schema.sql"

echo "SCIENCE_KG_MYSQL_SOCKET=$SOCKET"
echo "SCIENCE_KG_MYSQL_PORT=$PORT"

