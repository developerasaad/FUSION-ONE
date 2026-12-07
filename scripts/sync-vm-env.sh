#!/usr/bin/env bash
# Copyright (c) 2026 developerasaad
# All rights reserved.

#
# Push server/.env to the production VM as a systemd environment drop-in,
# then restart the service so the new environment actually takes effect.
#
# Authentication: the VM uses password login, so this script does NOT use
# BatchMode. You are prompted for the SSH password ONCE (the connection is
# multiplexed via a control socket) and, if your sudoers requires it, for the
# sudo password ONCE (all privileged work happens in a single session).
# No password is stored, echoed or written anywhere.
#
# Why a drop-in instead of copying .env onto the host:
#   * systemd `Environment=` needs every `%` escaped as `%%` (specifier syntax),
#     which a raw .env does not satisfy;
#   * `EnvironmentFile=` points at a path that must exist, and the previous
#     deployment deliberately kept no .env on the host;
#   * drop-ins are read after the unit, so `Environment=` here overrides any
#     `EnvironmentFile=` still present in the base unit.
#
# Values are never printed. Only key names are reported.
#
# Usage:
#   scripts/sync-vm-env.sh                # upload, reload, restart, health check
#   scripts/sync-vm-env.sh --dry-run      # show what would change, touch nothing
#   scripts/sync-vm-env.sh --no-restart   # upload + daemon-reload only
#
# Overridable environment:
#   ENV_FILE=server/.env  SSH_HOST=fusionone  SSH_USER=""  SERVICE=fusionone
#   HEALTH_TIMEOUT=30  RESTART_TIMEOUT=30  CONTROL_PERSIST=600

set -euo pipefail

ENV_FILE=${ENV_FILE:-server/.env}
SSH_HOST=${SSH_HOST:-fusionone}
SSH_USER=${SSH_USER:-}
SERVICE=${SERVICE:-fusionone}
DROPIN_DIR="/etc/systemd/system/${SERVICE}.service.d"
DROPIN="${DROPIN_DIR}/env.conf"
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-30}
RESTART_TIMEOUT=${RESTART_TIMEOUT:-30}
CONTROL_PERSIST=${CONTROL_PERSIST:-600}

DRY_RUN=0
RESTART=1
for arg in "$@"; do
  case "$arg" in
    --dry-run)    DRY_RUN=1 ;;
    --no-restart) RESTART=0 ;;
    -h|--help)    sed -n '2,31p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $arg (try --help)" >&2; exit 2 ;;
  esac
done

TARGET="${SSH_USER}${SSH_HOST}"
WORKDIR=$(mktemp -d)
# Short, stable control socket path: unix socket paths are limited to ~104 chars.
SOCKET="/tmp/fusionone-ssh-$(printf '%s' "$TARGET" | cksum | cut -d' ' -f1).sock"

cleanup() {
  ssh -o ControlPath="$SOCKET" -O exit "$TARGET" >/dev/null 2>&1 || true
  rm -rf "$WORKDIR"
}
trap cleanup EXIT

# Multiplexing is what keeps this to a single password prompt: the first call
# opens the master connection, every later call (there are many: diff, poll,
# health checks) reuses that socket.
SSH_OPTS=(
  -o ControlMaster=auto
  -o ControlPath="$SOCKET"
  -o ControlPersist="$CONTROL_PERSIST"
  -o NumberOfPasswordPrompts=1
  -o ConnectTimeout=15
)
SCP_OPTS=(-o ControlPath="$SOCKET" -o NumberOfPasswordPrompts=1 -o ConnectTimeout=15)

# A pseudo-terminal is required for sudo (and the SSH password) to prompt.
if [ -t 0 ]; then
  TTY_OPTS=(-t)
else
  TTY_OPTS=(-T)
  SSH_OPTS+=(-o BatchMode=yes)
fi

say()  { printf '%s\n' "$*"; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
rsh()  { ssh "${SSH_OPTS[@]}" "$TARGET" "$@"; }

# ---------------------------------------------------------------- validate input
[ -f "$ENV_FILE" ] || fail "$ENV_FILE not found"
[ -s "$ENV_FILE" ] || fail "$ENV_FILE is empty — nothing to push"

# ---------------------------------------------------------------- parse .env
# Emits "KEY=VALUE" (no quotes, no comments, CR stripped) into $WORKDIR/cur.raw
python3 - "$ENV_FILE" "$WORKDIR/cur.raw" <<'PY'
import re, sys

src, dst = sys.argv[1], sys.argv[2]
key_re = re.compile(r'^([A-Za-z_][A-Za-z0-9_]*)=(.*)$')
out, seen = [], {}

with open(src, 'r', encoding='utf-8', newline='') as fh:
    for lineno, raw in enumerate(fh, 1):
        line = raw.rstrip('\r\n')
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        m = key_re.match(line.strip())
        if not m:
            sys.exit(f'{src}:{lineno}: not a KEY=VALUE line')
        key, value = m.group(1), m.group(2).strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
            value = value[1:-1]
        elif ' #' in value:
            value = value.split(' #', 1)[0].rstrip()
        if key in seen and seen[key] != value:
            sys.exit(f'{src}:{lineno}: duplicate key {key}')
        seen[key] = value
        out.append(f'{key}={value}')

if not out:
    sys.exit(f'{src}: no variables found')

with open(dst, 'w', encoding='utf-8') as fh:
    fh.write('\n'.join(out) + '\n')
print(f'parsed {len(out)} variables from {src}')
PY

# ---------------------------------------------------------------- render drop-in
python3 - "$WORKDIR/cur.raw" "$WORKDIR/env.conf" <<'PY'
import sys

src, dst = sys.argv[1], sys.argv[2]
lines = [
    '# Managed by scripts/sync-vm-env.sh — do not edit on the host.',
    '# Regenerate from the workstation copy of server/.env instead.',
    '[Service]',
]
with open(src, encoding='utf-8') as fh:
    for line in fh:
        line = line.rstrip('\n')
        if not line:
            continue
        key, value = line.split('=', 1)
        if '\n' in value:
            sys.exit(f'{key}: multi-line values are not supported by systemd Environment=')
        # systemd: backslash and double quote are escape sequences inside quotes,
        # and % introduces a specifier — it must be doubled.
        value = value.replace('\\', '\\\\').replace('"', '\\"').replace('%', '%%')
        lines.append(f'Environment="{key}={value}"')

with open(dst, 'w', encoding='utf-8') as fh:
    fh.write('\n'.join(lines) + '\n')
PY

KEYS=$(sed -n 's/^Environment="\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' "$WORKDIR/env.conf")
say "rendered $(printf '%s\n' "$KEYS" | wc -l | tr -d ' ') Environment= directives"

# Escaped KEY=VALUE view of what we are about to write. The comparison below
# must use this, not the raw .env: the host stores values systemd-escaped
# (%% \\ \"), so comparing raw against escaped would flag every such value as
# changed on every run.
sed -n 's/^Environment="\([A-Za-z_][A-Za-z0-9_]*\)=\(.*\)"$/\1=\2/p' "$WORKDIR/env.conf" >"$WORKDIR/cur.esc"

# ---------------------------------------------------------------- reachability
# First connection: this is where the SSH password is asked for (once).
say "connecting to $TARGET (SSH password may be requested)…"
rsh true 2>/dev/null || fail "cannot ssh to $TARGET — check the host, user and password"
say "ssh $TARGET: ok"

# ---------------------------------------------------------------- diff (names only)
# Best effort: reading a root-owned 0600 drop-in needs passwordless sudo.
rsh "sudo -n cat '$DROPIN' 2>/dev/null" >"$WORKDIR/prev.conf" 2>/dev/null || true
: >"$WORKDIR/prev.raw"
if [ -s "$WORKDIR/prev.conf" ]; then
  sed -n 's/^Environment="\([A-Za-z_][A-Za-z0-9_]*\)=\(.*\)"$/\1=\2/p' "$WORKDIR/prev.conf" >"$WORKDIR/prev.raw"
fi

CHANGES=$(awk '
  FNR==NR { if (match($0, /^[A-Za-z_][A-Za-z0-9_]*=/)) { k=substr($0,1,RLENGTH-1); prev[k]=substr($0,RLENGTH+1) } next }
  { if (match($0, /^[A-Za-z_][A-Za-z0-9_]*=/)) { k=substr($0,1,RLENGTH-1); cur[k]=substr($0,RLENGTH+1); seen[k]=1 } }
  END {
    for (k in cur)  { if (!(k in prev)) print "  + " k; else if (prev[k] != cur[k]) print "  ~ " k }
    for (k in prev) { if (!(k in seen)) print "  - " k }
  }' "$WORKDIR/prev.raw" "$WORKDIR/cur.esc" | sort)

if [ -s "$WORKDIR/prev.conf" ]; then
  if [ -n "$CHANGES" ]; then
    say "changes vs the drop-in currently on the host (+added ~changed -removed):"
    printf '%s\n' "$CHANGES"
  else
    say "no changes — host already matches $ENV_FILE"
  fi
else
  say "note: existing drop-in not readable without passwordless sudo — diff skipped"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  say "dry run: nothing uploaded, service untouched"
  exit 0
fi

# ---------------------------------------------------------------- stage remote files
REMOTE_CONF="/tmp/fusionone-env.$$.conf"
REMOTE_APPLY="/tmp/fusionone-apply.$$.sh"

cat >"$WORKDIR/apply.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
install -d -m 755 '$DROPIN_DIR'
install -m 600 -o root -g root '$REMOTE_CONF' '$DROPIN'
rm -f '$REMOTE_CONF'
systemctl daemon-reload
echo "wrote $DROPIN (0600 root:root)"
if [ "\${1:-restart}" = restart ]; then
  systemctl restart '$SERVICE'
  echo "restart: issued for $SERVICE"
else
  echo "restart: skipped (--no-restart)"
fi
EOF
chmod +x "$WORKDIR/apply.sh"

scp -q "${SCP_OPTS[@]}" "$WORKDIR/env.conf" "$TARGET:$REMOTE_CONF" || fail "scp of the drop-in failed"
scp -q "${SCP_OPTS[@]}" "$WORKDIR/apply.sh" "$TARGET:$REMOTE_APPLY" || fail "scp of the apply script failed"

# ---------------------------------------------------------------- apply (one sudo prompt)
MODE=restart
[ "$RESTART" -eq 1 ] || MODE=norestart

say "applying via sudo (the sudo password may be requested now)…"
ssh "${SSH_OPTS[@]}" "${TTY_OPTS[@]}" "$TARGET" \
  "sudo bash '$REMOTE_APPLY' '$MODE'; rc=\$?; rm -f '$REMOTE_APPLY'; exit \$rc" \
  || fail "applying the environment failed (sudo/install/systemctl)"

# ---------------------------------------------------------------- verify restart
if [ "$RESTART" -eq 1 ]; then
  STATE_AFTER=""
  for _ in $(seq 1 "$RESTART_TIMEOUT"); do
    STATE_AFTER=$(rsh "systemctl show -p ActiveState --value '$SERVICE'" 2>/dev/null || true)
    [ "$STATE_AFTER" = "active" ] && break
    sleep 1
  done

  START_AFTER=$(rsh "systemctl show -p ActiveEnterTimestamp --value '$SERVICE'" 2>/dev/null || true)
  if [ "$STATE_AFTER" != "active" ]; then
    say "$SERVICE is '${STATE_AFTER:-unknown}' after restart — last log lines:"
    rsh "sudo -n journalctl -u '$SERVICE' -n 20 --no-pager --since '2 min ago'" 2>/dev/null || \
      say "  (journal not readable without passwordless sudo)"
    fail "restart did not bring $SERVICE back to active"
  fi
  say "restarted $SERVICE: active since ${START_AFTER:-unknown}"
else
  say "skipped restart (--no-restart); apply it with: sudo systemctl restart $SERVICE"
  exit 0
fi

# ---------------------------------------------------------------- health
PORT=$(sed -n 's/^FUSIONONE_HTTP_PORT=//p' "$WORKDIR/cur.raw")
PORT=${PORT:-3001}

say "waiting for /health/ready on 127.0.0.1:${PORT} (up to ${HEALTH_TIMEOUT}s)…"
REMOTE_OK=0
for _ in $(seq 1 "$HEALTH_TIMEOUT"); do
  if rsh "curl -fsS --max-time 3 http://127.0.0.1:${PORT}/health/ready >/dev/null 2>&1"; then
    REMOTE_OK=1
    break
  fi
  sleep 1
done

if [ "$REMOTE_OK" -eq 1 ]; then
  say "health: /health/ready 200 — environment applied and service restarted"
else
  say "health: /health/ready did not answer within ${HEALTH_TIMEOUT}s"
  say "inspect: ssh $TARGET 'sudo journalctl -u $SERVICE -n 50 --no-pager --since \"2 min ago\"'"
  exit 1
fi
