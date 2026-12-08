#!/bin/bash
# Fusion One production artifact deployment. Run on the workstation.
set -euo pipefail
umask 077
say(){ printf '%s\n' "$*"; }
fail(){ printf 'ERROR: %s\n' "$*" >&2; exit 1; }
usage(){ cat <<'USAGE'
Usage: deploy.sh [--env PATH] [--binary PATH] [--restart] [--dry-run] | deploy.sh --adopt-current [--dry-run]
  --env PATH     Install a systemd EnvironmentFile-compatible file.
  --binary PATH  Install a Linux AMD64 executable.
  --restart      Explicitly restart and verify Fusion One (also usable alone).
  --adopt-current  Accept manually activated healthy files; clear stale rollback baseline.
  --dry-run      Local validation only; no network or production changes.
Without --restart, installed files take effect at the next service start.
USAGE
}
ENV_PATH='' BIN_PATH='' RESTART=0 DRY=0 ADOPT=0
while [[ $# -gt 0 ]]; do
  case $1 in
    --env) [[ $# -ge 2 && -z $ENV_PATH && -n $2 && $2 != --* ]] || fail 'Invalid or duplicate --env'; ENV_PATH=$2; shift 2;;
    --binary) [[ $# -ge 2 && -z $BIN_PATH && -n $2 && $2 != --* ]] || fail 'Invalid or duplicate --binary'; BIN_PATH=$2; shift 2;;
    --restart) [[ $RESTART == 0 ]] || fail 'Duplicate --restart'; RESTART=1; shift;;
    --adopt-current) [[ $ADOPT == 0 ]] || fail 'Duplicate --adopt-current'; ADOPT=1; shift;;
    --dry-run) [[ $DRY == 0 ]] || fail 'Duplicate --dry-run'; DRY=1; shift;;
    --help|-h) usage; exit 0;;
    *) fail 'Unknown argument (see --help)';;
  esac
done
if [[ $ADOPT == 1 && ( -n $ENV_PATH || -n $BIN_PATH || $RESTART == 1 ) ]]; then fail '--adopt-current must be used alone (or with --dry-run)'; fi
if [[ -z $ENV_PATH && -z $BIN_PATH && $RESTART == 0 && $ADOPT == 0 ]]; then usage; exit 2; fi
# An internal child reuses the transport; the public invocation owns validation.
if [[ -z ${FUSION_SSH_SOCKET:-} ]]; then
  STAGE=$(mktemp -d /tmp/fusion-deploy.XXXXXXXX)
  trap 'rm -rf -- "$STAGE"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  # Snapshot the inputs once, to avoid changing them between validation and upload.
  if [[ -n $ENV_PATH ]]; then
    [[ -f $ENV_PATH && -r $ENV_PATH && -s $ENV_PATH ]] || fail 'Environment file missing, unreadable or empty'
    cp -- "$ENV_PATH" "$STAGE/backend.env"
    chmod 600 "$STAGE/backend.env"
    if ! LC_ALL=C tr -d '\000' < "$STAGE/backend.env" | cmp -s - "$STAGE/backend.env"; then fail 'Environment contains NUL bytes'; fi
    # Intentionally conservative subset: single-line assignments, no backslash
    # escapes, no shell expansion, no ambiguous inline comments. Preserve bytes.
    LC_ALL=C awk '
      function bad(reason){printf "Environment line %d: %s\n", NR, reason > "/dev/stderr"; failed=1}
      /\r/ {bad("CR characters unsupported; use LF"); next}
      /^[ \t]*([#;]|$)/ {next}
      {if ($0 !~ /^[A-Za-z_][A-Za-z0-9_]*=/) {bad("expected KEY=VALUE"); next}
       k=substr($0,1,index($0,"=")-1); v=substr($0,index($0,"=")+1)
       if (seen[k]++) bad("duplicate key")
       if (v ~ /\\/) bad("backslash escapes unsupported")
       sub(/^[ \t]+/,"",v); sub(/[ \t]+$/,"",v)
       q=substr(v,1,1)
       if (q=="\047" || q=="\042") {if(length(v)<2 || substr(v,length(v),1)!=q || index(substr(v,2,length(v)-2),q)) bad("unsupported quoting")}
       else if(v ~ /[ \t][#;]/) bad("ambiguous inline comment")
       n++}
      END {if(!n || failed) exit 1; printf "Environment: %d assignments validated (values hidden)\n",n}
    ' "$STAGE/backend.env" || fail 'Environment validation failed'
  fi
  if [[ -n $BIN_PATH ]]; then
    [[ -f $BIN_PATH && -r $BIN_PATH && -s $BIN_PATH ]] || fail 'Binary missing, unreadable or empty'
    cp -- "$BIN_PATH" "$STAGE/fusionone"
    chmod 700 "$STAGE/fusionone"
    # ELF magic, 64-bit, little endian, x86-64 machine; require executable/PIE.
    desc=$(LC_ALL=C file -b "$STAGE/fusionone")
    [[ $desc == *'ELF 64-bit LSB'* && $desc == *'x86-64'* && ( $desc == *'executable'* ) ]] || fail 'Expected Linux AMD64 ELF executable'
    say 'Binary: ELF AMD64 executable validated (runtime compatibility requires startup)'
  fi
  if [[ $DRY == 1 ]]; then say 'Dry run complete: no network, upload or restart.'; exit 0; fi
  command -v fusion-ssh >/dev/null || fail 'Install fusion-ssh first'
  if command -v sha256sum >/dev/null; then HASH=(sha256sum); else HASH=(shasum -a 256); fi
  E_HASH=none B_HASH=none
  [[ -z $ENV_PATH ]] || E_HASH=$("${HASH[@]}" "$STAGE/backend.env" | awk '{print $1}')
  [[ -z $BIN_PATH ]] || B_HASH=$("${HASH[@]}" "$STAGE/fusionone" | awk '{print $1}')
  # An empty archive is valid for restart-only. Explicit filenames only.
  files=()
  [[ -z $ENV_PATH ]] || files+=(backend.env)
  [[ -z $BIN_PATH ]] || files+=(fusionone)
  if [[ -n $ENV_PATH || -n $BIN_PATH ]]; then COPYFILE_DISABLE=1 tar -cf "$STAGE/payload.tar" -C "$STAGE" "${files[@]}"; else tar -cf "$STAGE/payload.tar" -T /dev/null; fi
  export FUSION_DEPLOY_PAYLOAD="$STAGE/payload.tar" FUSION_DEPLOY_E_HASH="$E_HASH" FUSION_DEPLOY_B_HASH="$B_HASH"
  child_args=()
  [[ -z $ENV_PATH ]] || child_args+=(--env "$ENV_PATH")
  [[ -z $BIN_PATH ]] || child_args+=(--binary "$BIN_PATH")
  [[ $RESTART == 0 ]] || child_args+=(--restart)
  [[ $ADOPT == 0 ]] || child_args+=(--adopt-current)
  fusion-ssh --with /bin/bash "$0" "${child_args[@]}"
  exit
fi
[[ -r ${FUSION_DEPLOY_PAYLOAD:-} ]] || fail 'Missing deployment payload; run outside the transport session'
E_HASH=${FUSION_DEPLOY_E_HASH:?} B_HASH=${FUSION_DEPLOY_B_HASH:?}
# Remote transaction runs under existing sudo, without a remote script file.
# The only stdin data is the archive. No secrets in arguments or output.
REMOTE=$(cat <<'REMOTE_SCRIPT'
set -euo pipefail
umask 077
E_HASH=$1 B_HASH=$2 RESTART=$3 ADOPT=$4
ENV=/etc/fusionone/backend.env
BIN=/opt/fusionone/fusionone
SERVICE=fusionone.service
ROOT=/etc/fusionone/.deployment
BASE=$ROOT/baseline
TX=$ROOT/transaction
READY=http://127.0.0.1:6547/health/ready
say(){ printf '%s\n' "$*"; }
fail(){ printf 'ERROR: %s\n' "$*" >&2; exit 1; }
[[ $(id -u) == 0 && $(hostname) == fusion-one-private && $(uname -m) == x86_64 ]] || fail 'Unexpected target identity'
for x in "$E_HASH" "$B_HASH"; do [[ $x == none || $x =~ ^[0-9a-f]{64}$ ]] || fail 'Invalid checksum'; done
[[ ( $RESTART == 0 || $RESTART == 1 ) && ( $ADOPT == 0 || $ADOPT == 1 ) ]] || fail 'Invalid restart mode'
[[ -d /etc/fusionone && -d /opt/fusionone && ! -L /etc/fusionone && ! -L /opt/fusionone ]] || fail 'Unexpected production directories'
# Reload changed unit metadata before any activation; does not restart services.
if [[ $RESTART == 1 && $(systemctl show -p NeedDaemonReload --value "$SERVICE") == yes ]]; then
  systemctl daemon-reload
fi
[[ $(systemctl show -p ExecStart --value "$SERVICE") == *'path=/opt/fusionone/fusionone '* ]] || fail 'Unexpected service executable'
[[ $(systemctl show -p EnvironmentFiles --value "$SERVICE") == '/etc/fusionone/backend.env (ignore_errors=no)' ]] || fail 'Unexpected service environment configuration'
[[ $(systemctl show -p User --value "$SERVICE") == fusionone ]] || fail 'Unexpected service identity'
install -d -m 700 -o root -g root "$ROOT"
exec 9>"$ROOT/lock"
flock -n 9 || fail 'Another deployment is running'
[[ ! -e $TX ]] || fail 'Interrupted transaction exists; inspect root-only transaction directory before proceeding'
# Keep a baseline of the last pre-deployment state across no-restart uploads.
# Each transaction also snapshots the immediately preceding disk state.
install -d -m 700 "$TX"
STAGE=$TX/stage
install -d -m 700 "$STAGE"
MUTATED=0 RESTARTED=0 COMMITTED=0 NEWBASE=0
snapshot(){
  local dst=$1
  install -d -m 700 "$dst"
  [[ ! -e $ENV ]] || { [[ -f $ENV && ! -L $ENV ]] || return 1; install -m 600 "$ENV" "$dst/backend.env"; }
  [[ ! -e $BIN ]] || { [[ -f $BIN && ! -L $BIN ]] || return 1; install -m 700 "$BIN" "$dst/fusionone"; }
}
replace(){
  local src=$1 dst=$2 mode=$3 tmp
  tmp=$(mktemp "${dst}.stage.XXXXXXXX") || return 1
  if ! install -o root -g root -m "$mode" "$src" "$tmp" || ! mv -fT -- "$tmp" "$dst"; then rm -f -- "$tmp"; return 1; fi
}
restore(){
  local src=$1
  if [[ -f $src/backend.env ]]; then replace "$src/backend.env" "$ENV" 600 || return 1; else rm -f -- "$ENV" || return 1; fi
  if [[ -f $src/fusionone ]]; then replace "$src/fusionone" "$BIN" 755 || return 1; else rm -f -- "$BIN" || return 1; fi
}
probe(){ [[ $(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' "$READY" 2>/dev/null) == 200 ]]; }
listener(){
  ss -H -lnt 'sport = :6547' | awk '$4=="127.0.0.1:6547"{good++} $4!="127.0.0.1:6547"{bad++} END{exit !(good && !bad)}'
}
healthy(){ systemctl is-active --quiet "$SERVICE" && listener && probe; }
current_files_running(){
  local pid started epoch
  healthy || return 1
  pid=$(systemctl show -p MainPID --value "$SERVICE") || return 1
  [[ $pid =~ ^[1-9][0-9]*$ && /proc/$pid/exe -ef $BIN ]] || return 1
  started=$(systemctl show -p ExecMainStartTimestamp --value "$SERVICE") || return 1
  epoch=$(date -d "$started" +%s) || return 1
  [[ $(stat -c %Y "$ENV") -lt $epoch && $(stat -c %Y "$BIN") -lt $epoch ]]
}
wait_healthy(){
  local end=$((SECONDS+60)) pid prev='' count=0 restarts first=''
  while (( SECONDS < end )); do
    pid=$(systemctl show -p MainPID --value "$SERVICE") || return 1
    restarts=$(systemctl show -p NRestarts --value "$SERVICE") || return 1
    [[ -n $first ]] || first=$restarts
    [[ $restarts == "$first" ]] || return 1
    if [[ $pid != 0 && $pid == "$prev" ]] && healthy; then
      count=$((count+1)); [[ $count -lt 3 ]] || return 0
    else count=0; fi
    prev=$pid; sleep 2
  done
  return 1
}
start_service(){
  # An inactive, garbage-collected unit may reject reset-failed. Only clear
  # a real failure; restart itself loads an inactive unit from disk.
  if systemctl is-failed --quiet "$SERVICE"; then
    systemctl reset-failed "$SERVICE" || return 1
  fi
  systemctl restart "$SERVICE" && wait_healthy
}
cleanup(){
  local rc=$? ok=1
  trap - EXIT INT TERM HUP
  set +e
  if [[ $COMMITTED == 0 && $MUTATED == 1 ]]; then
    if [[ $RESTARTED == 1 ]]; then
      systemctl stop "$SERVICE" || ok=0
      if [[ -d $BASE ]]; then
        restore "$BASE" || ok=0
        if [[ $(cat "$BASE/state") == healthy && $ok == 1 ]]; then start_service || ok=0; fi
        if [[ $ok == 1 ]]; then
          if [[ $(cat "$BASE/state") == healthy ]]; then say 'Rollback restored previous healthy service.'; else say 'Previous files restored; service left stopped (no verified healthy baseline).'; fi
          rm -rf -- "$BASE"
        fi
      else
        say 'Restart failed; no recorded rollback baseline. Service stopped.'; ok=0
      fi
    else
      restore "$TX/previous" || ok=0
      [[ $NEWBASE == 0 || $ok == 0 ]] || rm -rf -- "$BASE"
    fi
  elif [[ $COMMITTED == 0 && $NEWBASE == 1 ]]; then rm -rf -- "$BASE"; fi
  if [[ $ok == 1 ]]; then rm -rf -- "$TX"; else say 'CRITICAL: recovery failed; transaction retained for manual recovery.' >&2; rc=1; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
# Root-only staging; archive is created locally from fixed filenames.
tar --extract --file=- --directory="$STAGE" --no-same-owner --no-same-permissions
verify(){ [[ -f $1 && ! -L $1 ]] && [[ $(sha256sum "$1" | awk '{print $1}') == "$2" ]]; }
CHANGE_E=0 CHANGE_B=0
if [[ $E_HASH != none ]]; then verify "$STAGE/backend.env" "$E_HASH" || fail 'Environment transfer integrity failure'; if ! verify "$ENV" "$E_HASH"; then CHANGE_E=1; fi; fi
if [[ $B_HASH != none ]]; then verify "$STAGE/fusionone" "$B_HASH" || fail 'Binary transfer integrity failure'; if ! verify "$BIN" "$B_HASH"; then CHANGE_B=1; fi; fi
if [[ $ADOPT == 1 ]]; then
  [[ $E_HASH == none && $B_HASH == none && $RESTART == 0 ]] || fail 'Invalid adoption request'
  [[ -f $ENV && ! -L $ENV && -s $ENV && -f $BIN && ! -L $BIN && -x $BIN ]] || fail 'Required installed files missing'
  [[ $(stat -c '%u:%g:%a' "$ENV") == 0:0:600 && $(stat -c '%u:%g:%a' "$BIN") == 0:0:755 ]] || fail 'Unexpected production permissions'
  wait_healthy || fail 'Cannot adopt: service is not stably healthy'
  pid=$(systemctl show -p MainPID --value "$SERVICE")
  [[ $pid =~ ^[1-9][0-9]*$ && /proc/$pid/exe -ef $BIN ]] || fail 'Cannot adopt: running executable differs from installed file'
  # Check file modification times against process start (conservative;
  # explicit operator adoption still attests to environment provenance).
  started=$(systemctl show -p ExecMainStartTimestamp --value "$SERVICE")
  epoch=$(date -d "$started" +%s) || fail 'Cannot determine process start time'
  [[ $(stat -c %Y "$ENV") -lt $epoch && $(stat -c %Y "$BIN") -lt $epoch ]] || fail 'Cannot adopt: installed files may have changed since start'
  [[ $(systemctl show -p MainPID --value "$SERVICE") == "$pid" ]] && healthy || fail 'Service changed during adoption'
  rm -rf -- "$BASE"
  COMMITTED=1
  say 'Current healthy release adopted; stale pending rollback baseline cleared. No restart performed.'
  exit 0
fi
# Record existing health before changing files. An inactive or failing service
# is not a known-good rollback candidate.
if [[ $CHANGE_E == 1 || $CHANGE_B == 1 ]]; then
  snapshot "$TX/previous"
  if [[ ! -d $BASE ]]; then
    snapshot "$TX/baseline"
    if current_files_running; then printf 'healthy\n' > "$TX/baseline/state"; else printf 'unverified\n' > "$TX/baseline/state"; fi
    mv -T "$TX/baseline" "$BASE"
    NEWBASE=1
  fi
  MUTATED=1
  if [[ $CHANGE_E == 1 ]]; then replace "$STAGE/backend.env" "$ENV" 600; verify "$ENV" "$E_HASH" || fail 'Installed environment checksum mismatch'; say 'Environment installed.'; fi
  if [[ $CHANGE_B == 1 ]]; then replace "$STAGE/fusionone" "$BIN" 755; verify "$BIN" "$B_HASH" || fail 'Installed binary checksum mismatch'; say 'Binary installed.'; fi
else say 'No supplied artifact changes.'; fi
[[ $E_HASH == none || $CHANGE_E == 1 ]] || say 'Environment unchanged (checksum matched).'
[[ $B_HASH == none || $CHANGE_B == 1 ]] || say 'Binary unchanged (checksum matched).'
if [[ $E_HASH != none ]]; then [[ $(stat -c '%u:%g:%a' "$ENV") == 0:0:600 && ! -L $ENV ]] || fail 'Unexpected environment ownership or permissions'; fi
if [[ $B_HASH != none ]]; then [[ $(stat -c '%u:%g:%a' "$BIN") == 0:0:755 && ! -L $BIN ]] || fail 'Unexpected binary ownership or permissions'; fi
if [[ $RESTART == 0 ]]; then
  COMMITTED=1
  say 'No restart requested. Running service untouched; new files load at next start.'
  exit 0
fi
[[ -f $ENV && ! -L $ENV && -s $ENV && -f $BIN && ! -L $BIN && -x $BIN ]] || fail 'Required installed files missing'
[[ $(stat -c '%u:%g:%a' "$ENV") == 0:0:600 && $(stat -c '%u:%g:%a' "$BIN") == 0:0:755 ]] || fail 'Unexpected production file permissions'
# Restart-only may activate a previously installed pending deployment.
if [[ ! -d $BASE ]]; then
  snapshot "$TX/baseline"
  if current_files_running; then printf 'healthy\n' > "$TX/baseline/state"; else printf 'unverified\n' > "$TX/baseline/state"; fi
  mv -T "$TX/baseline" "$BASE"
  NEWBASE=1
fi
MUTATED=1 RESTARTED=1
say 'Restarting Fusion One through systemd...'
start_service || fail 'Startup/readiness failed (inspect logs locally; values not printed)'
rm -rf -- "$BASE"
COMMITTED=1
say 'Fusion One ready: stable process, loopback-only port 6547, HTTP 200 readiness.'
REMOTE_SCRIPT
)
printf -v REMOTE_CMD 'sudo -n bash -c %q -- %q %q %q %q' "$REMOTE" "$E_HASH" "$B_HASH" "$RESTART" "$ADOPT"
fusion-ssh --exec "$REMOTE_CMD" < "$FUSION_DEPLOY_PAYLOAD"
if [[ $RESTART == 1 ]]; then
  code=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' https://fusionone-backend.fusiongadgets.in/health/ready) || code=000
  if [[ $code == 200 ]]; then say 'Public readiness: HTTP 200'; else say "WARNING: Public readiness HTTP $code; local service healthy, no automatic rollback." >&2; exit 1; fi
fi
