# Fusion One — Production Infrastructure and Operations

**Configuration record:** 8 December 2026  
**Scope:** Fusion One private Go backend, OCI resources, security controls, Cloudflare ingress, Debian administration and deployment.  
**Status:** Production operational; local and public readiness HTTP 200; controlled deployment restart verified.

This document describes the retained architecture, not the migration history. It contains no credentials, public client IP addresses, tenancy/resource OCIDs, or private keys. Values not established by the configuration record are explicitly identified as unverified. The separate Fusion Gadgets workload is outside scope.

## 1. Architecture

```mermaid
flowchart LR
    Admin[Debian workstation] -->|OCI temporary browser authentication| Bastion[OCI Bastion]
    Admin -->|SSH via temporary Bastion session| Bastion
    Client[Application clients] -->|HTTPS| Edge[Cloudflare Edge]
    subgraph OCI[OCI Mumbai / fusion-vcn]
      subgraph Private[Private subnet 10.0.1.0/24]
        Bastion -->|TCP 22 from 10.0.1.164| SSH[OpenSSH]
        SSH --> VM[Private VM 10.0.1.11]
        Tunnel[cloudflared] -->|HTTP 127.0.0.1:6547| App[Fusion One Go service]
        App --> NAT[NAT gateway / outbound internet]
        Tunnel --> NAT
      end
    end
    Tunnel <-->|Outbound encrypted tunnel| Edge
    NAT --> DB[Supabase PostgreSQL]
    NAT --> R2[Cloudflare R2]
    NAT --> Email[Resend HTTPS API]
    NAT --> Meta[Meta Cloud API]
```

The VM has no public IP. Public application traffic arrives through Cloudflare Tunnel, not through inbound OCI application ports. Administration is via OCI Bastion and OpenSSH only. The backend is a native Linux AMD64 executable managed by systemd. Application dependencies are external services; no application build toolchain is required on the VM.

## 2. Oracle Cloud Infrastructure inventory

| Resource | Current configuration | Lifecycle / notes |
|---|---|---|
| Region | `ap-mumbai-1` (Mumbai; tenancy home region) | Existing |
| Compute compartment | `fusion-production` | Existing |
| VCN | `fusion-vcn`, `10.0.0.0/16` | Reused; networking is in a separate compartment |
| Public subnet | `10.0.0.0/24` | Existing; unchanged; not used by this VM |
| Private subnet | `10.0.1.0/24` | Reused for Fusion One and Bastion private endpoint |
| NAT gateway | Existing VCN NAT gateway | Reused for outbound internet access |
| Service gateway | Existing VCN service gateway | Reused; exact service CIDRs and route entries not recorded here |
| Compute instance | `fusion-one-private` | Created for this deployment |
| Shape | `VM.Standard.E2.1.Micro` (AMD x86-64, 1 GB nominal RAM) | Free-tier shape selected; actual billing not independently verified |
| Boot volume | 50 GB allocated | Created with instance; Ubuntu reports approximately 48 GiB filesystem |
| Private VNIC IP | `10.0.1.11` | No public IP assigned |
| Image | `Canonical-Ubuntu-24.04-Minimal-2026.11.05-0` | Official Canonical image |
| Bastion | `fusion-one-bastion` | Created; private endpoint `10.0.1.164` |
| NSG | `fusion-one-private-nsg` | Created and associated with instance VNIC |
| Private subnet security list | Existing private subnet security list | Restricted ingress, see section 3 |
| Instance metadata | Legacy IMDS endpoints disabled | IMDSv2 retained |
| Serial console | On-demand recovery connection | No permanent connection required; deletion of last temporary connection not independently confirmed |

The compartment storage quota observed during provisioning was 180 GB. Expected allocation after provisioning was 140 GB across the compartment; this is not a fresh quota measurement. The networking compartment name, availability domain, fault domain, VNIC OCID, route table OCIDs, boot volume performance settings and exact gateway names are not available in the recorded configuration. Retrieve them from the OCI Console or saved OCI configuration rather than inventing values.

### 2.1 Resource identifiers

The authoritative workstation mapping is `~/.config/fusion-one/oci.env`, protected with mode `0600`. It contains shell variable declarations for:

```text
OCI_CLI_PROFILE
OCI_CLI_AUTH
OCI_CLI_REGION
TENANCY_OCID
COMPARTMENT_OCID
NEW_INSTANCE_OCID
NEW_PRIVATE_IP
VCN_OCID
PRIVATE_SUBNET_OCID
SUBNET_COMPARTMENT_OCID
PRIVATE_SL_OCID
NSG_OCID
BASTION_OCID
BASTION_PRIVATE_IP
```

Use `source "$HOME/.config/fusion-one/oci.env"` in a trusted local shell. Do not publish its contents. OCI authentication uses profile `DEFAULT`, `security_token` authentication and a temporary browser-authenticated session.

## 3. OCI network and access policy

### 3.1 Private subnet security list

Recorded IPv4 ingress policy:

| Source | Protocol | Type/code | Purpose |
|---|---|---|---|
| `0.0.0.0/0` | ICMP | Type 3, code 4 | Path MTU discovery |
| `10.0.0.0/16` | ICMP | Type 3, any code | Destination unreachable feedback within VCN |

No TCP ingress is present in the private subnet security list. Existing unrestricted IPv4 egress was retained. OCI security lists and NSGs are additive; preserve the restrictive subnet policy and avoid attaching broad ingress rules.

### 3.2 Dedicated network security group

| Direction | Source | Protocol | Destination port | Stateful |
|---|---|---|---|---|
| Ingress | `10.0.1.164/32` | TCP | 22 | Yes |

SSH traffic is permitted only from the Bastion private endpoint. The public application port is not opened at the OCI layer. The subnet provides outbound connectivity; exact NSG egress entries should be checked against the saved NSG JSON if needed.

### 3.3 Bastion

- Bastion name: `fusion-one-bastion`.
- Target subnet: Fusion One private subnet.
- Session type: SSH port forwarding to `10.0.1.11:22`.
- Maximum session TTL: 3600 seconds.
- Client CIDR allowlist: exactly one current administrator public IPv4 address as `/32`.
- Authentication: existing passphrase-protected Ed25519 key; session-specific public-key registration.
- Session endpoint: `host.bastion.ap-mumbai-1.oci.oraclecloud.com:22`.
- Session lifecycle: create on demand, connect through native OpenSSH, delete on exit; expiration limits abandoned sessions.

When the public IP changes, `fusion-ssh` asks for approval before replacing the allowlist. It never widens the CIDR. A mismatch was diagnosed and corrected successfully during setup. Temporary public-key authentication failures immediately after session creation were observed; bounded retries recovered successfully. Exact cause was not independently established.

### 3.4 Metadata and OCI management plugins

- OCI instance option `areLegacyImdsEndpointsDisabled=true`.
- IMDSv1 returned HTTP 404; IMDSv2 returned HTTP 200 during testing.
- Both application and tunnel services deny access to `169.254.169.254/32` using systemd IP filtering.
- The IP filtering mechanism was tested with a transient service before deployment.
- Compute Instance Monitoring and Cloud Guard Workload Protection were observed running.
- Compute Instance Run Command is disabled. Other plugins were observed stopped or unsupported.
- OCI agent, cloud-init, Oracle kernel and required storage services remain installed.
- Actual Cloud Guard entitlements and OCI charges have not been independently verified.

## 4. VM operating system

| Setting | Value |
|---|---|
| Hostname | `fusion-one-private` |
| Operating system | Ubuntu 24.04.5 LTS Minimal |
| Kernel observed | `7.0.0-1020-oracle` |
| Architecture | `x86_64` / AMD64 |
| Administrative user | `ubuntu` |
| Application user/group | `fusionone` / `fusionone` (system account, no interactive login) |
| Tunnel user/group | `cloudflared` / `cloudflared` (system account, no interactive login) |
| Swap | `/swapfile`, 1 GiB, mode `0600`, persistent |
| Swappiness | `10` |
| ASLR | `kernel.randomize_va_space=2` |
| Privileged process core dumps | `fs.suid_dumpable=0` |
| AppArmor | Active |
| Persistent logging | systemd journal, 256 MiB limit, 30-day retention configured |
| Core dump storage | Disabled; `ProcessSizeMax=0` |
| Security updates | Unattended upgrades enabled; Ubuntu security and Cloudflare APT origin configured |
| Automatic reboot | Disabled; schedule maintenance explicitly |

Configuration locations:

- `/etc/fstab`
- `/etc/sysctl.d/`
- `/etc/systemd/journald.conf.d/90-fusionone.conf`
- `/etc/systemd/coredump.conf.d/` (core dump policy)
- `/etc/apt/apt.conf.d/52fusionone-updates`
- `/etc/apt/sources.list.d/cloudflared.list`
- `/usr/share/keyrings/cloudflare-main.gpg`

Use normal security updates within Ubuntu 24.04 LTS; a distribution release upgrade is a separate planned operation. Do not remove Oracle storage or initialization components without verifying their dependencies.

## 5. Host firewall and SSH

### 5.1 Persistent host firewall

Managed using iptables and `netfilter-persistent`; the OCI-provided `InstanceServices` chain is retained. Rules are persisted in `/etc/iptables/` and were verified across VM reboots before backend deployment.

IPv4 policy:

- INPUT and FORWARD default DROP; OUTPUT ACCEPT.
- Allow established/related traffic, loopback, ICMP and DHCP replies on `ens3` (UDP source 67, destination 68).
- Allow TCP 22 only from `10.0.1.164/32`.
- Final INPUT REJECT after explicit rules.

IPv6 policy:

- INPUT and FORWARD default DROP; OUTPUT ACCEPT.
- Allow established/related traffic, loopback, ICMPv6 and DHCPv6.
- No general inbound SSH or application-port rule.

Do not replace the entire ruleset with a generic firewall configuration; OCI platform-specific rules matter.

### 5.2 SSH hardening

Configuration: `/etc/ssh/sshd_config.d/00-fusionone-hardening.conf`.

- `PermitRootLogin no`
- `PasswordAuthentication no`
- `KbdInteractiveAuthentication no`
- `PubkeyAuthentication yes`
- `AuthenticationMethods publickey`
- `AllowUsers ubuntu`
- `MaxAuthTries 3`
- SSH forwarding disabled on the VM SSH daemon.
- Existing administrative account can use `sudo -n` for deployment operations.

SSH may listen on wildcard IPv4/IPv6 addresses; OCI and host firewall policy restrict network reachability. Host keys are pinned through the workstation known-hosts file and `HostKeyAlias=fusion-one-private`. Independent fingerprint verification was not recorded, so do not treat initial trust establishment as independently attested.

### 5.3 Emergency access

A separate passphrase-protected RSA 4096 key is retained for OCI serial console recovery. Local `ubuntu` login through `/dev/ttyS0` and sudo were tested. Keep the local recovery password and key passphrase in a secure separate store. The serial console is independent of normal VM network connectivity. Create a temporary console connection only when needed, and delete it afterward.

## 6. Cloudflare Tunnel

| Setting | Value |
|---|---|
| Connector | `cloudflared` (official signed APT repository) |
| Version recorded at installation | `2026.12.0` |
| Executable | `/usr/local/bin/cloudflared` |
| Service | `cloudflared.service` |
| Public hostname | `fusionone-backend.fusiongadgets.in` |
| Origin | `http://127.0.0.1:6547` |
| Ingress management | Remotely managed tunnel; unmatched routes return 404 |
| WARP routing | Disabled |
| Metrics/readiness | `127.0.0.1:20241` (`/ready`) |
| Tunnel authentication | Token file, delivered using systemd credentials |

Token source: `/etc/cloudflared/token`, root-owned mode `0600`. Directory `/etc/cloudflared` is `root:cloudflared`, mode `0750`. Never print or copy the token into documentation, logs or Git. Keep the token independently recoverable via the Cloudflare account.

The service uses `LoadCredential=token:/etc/cloudflared/token` and starts with:

```ini
ExecStart=/usr/local/bin/cloudflared tunnel --no-autoupdate --metrics 127.0.0.1:20241 run --token-file %d/token
```

The unit is located at `/etc/systemd/system/cloudflared.service`, with metadata protection in `/etc/systemd/system/cloudflared.service.d/90-metadata-protection.conf`. It uses `Type=exec`, the dedicated service identity, `Restart=on-failure`, five-second restart delay and the sandbox controls described in section 7. ICMP proxy capability is intentionally not granted. Updates are handled by APT, not connector self-update.

Four QUIC connections to Cloudflare were observed; tunnel readiness and HTTP/2 fallback diagnostics passed. Public HTTPS readiness subsequently returned 200.

## 7. Fusion One application service

### 7.1 Filesystem layout

| Path | Owner | Mode | Purpose |
|---|---|---|---|
| `/opt/fusionone` | root:root | 0755 | Executable directory |
| `/opt/fusionone/fusionone` | root:root | 0755 | Native Linux AMD64 executable |
| `/etc/fusionone` | root:root | 0700 | Protected configuration |
| `/etc/fusionone/backend.env` | root:root | 0600 | Runtime environment file |
| `/etc/fusionone/.deployment` | root:root | 0700 | Deployment lock, transaction and rollback state |
| `/var/lib/fusionone` | fusionone:fusionone | 0750 | Writable persistent application state |
| `/etc/systemd/system/fusionone.service` | root:root | 0644 expected | Service definition |

The systemd manager reads the root-owned environment file and provides the variables to the application. The application cannot directly read the file through its service identity. Environment variables are still accessible to the process and privileged inspection; this is not a dedicated secret vault.

### 7.2 Service definition

The deployed service was configured with the following baseline (the archived unit file is authoritative):

```ini
[Unit]
Description=Fusion One Backend
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=exec
User=fusionone
Group=fusionone
WorkingDirectory=/opt/fusionone
ExecStart=/opt/fusionone/fusionone
EnvironmentFile=/etc/fusionone/backend.env
Restart=on-failure
RestartSec=5s
TimeoutStartSec=30s
TimeoutStopSec=30s
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
ProtectProc=invisible
RestrictSUIDSGID=yes
RestrictRealtime=yes
RestrictNamespaces=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
LockPersonality=yes
MemoryDenyWriteExecute=yes
CapabilityBoundingSet=
AmbientCapabilities=
SystemCallArchitectures=native
IPAddressDeny=169.254.169.254/32
ReadWritePaths=/var/lib/fusionone
UMask=0077
LimitCORE=0
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

Both Fusion One and cloudflared run as non-root services with empty capability sets, privilege escalation blocked, protected OS filesystems, isolated temporary directories, kernel protections and metadata IP denial. The application sandbox permits outbound network access for required APIs. These restrictions passed actual application startup; they do not constitute an exhaustive application security audit.

Both units are enabled for automatic startup and were observed active. A controlled restart of Fusion One passed local and public readiness checks.

## 8. Application runtime configuration and dependencies

The current backend is version `f67d3a7`, with observed binary SHA-256:

```text
1579b50932c781b572c9a47c1acaad4a914b6520e26a73690803c5a1da914a18
```

This checksum identifies the release deployed on 8 December 2026; future releases will differ. Source code and build artifacts are maintained separately from this infrastructure record.

Production environment settings:

| Variable | Value / policy |
|---|---|
| `FUSIONONE_APP_ENV` | `production` |
| `FUSIONONE_HTTP_HOST` | `127.0.0.1` |
| `FUSIONONE_HTTP_PORT` | `6547` |
| `FUSIONONE_LOG_LEVEL` | `info` recommended |
| `FUSIONONE_ALLOWED_ORIGINS` | Exact trusted BROWSER/Tauri client origins; no wildcards. The first-party ANDROID/iOS apps do NOT need an entry: the native transports identify themselves on the `X-FusionOne-Client` header (a closed `android`/`ios` vocabulary the server accepts on unsafe methods and never grants to browsers — see server/internal/platform/origin). Adding the API's own origin for a native client is WRONG (the previous, retired seam). |
| `FUSIONONE_APP_ORIGIN` | Canonical frontend origin, if explicitly set; must be trusted |
| `FUSIONONE_COOKIE_SAMESITE` | Match actual client topology; `lax` for same-site production domains |
| `SUPABASE_DB_URL` | Least-privileged runtime PostgreSQL role, TLS required |
| `RESEND_API_KEY` | Restricted sending-only API key |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Scoped R2 credentials |
| `R2_PUBLIC_BUCKET` | `fusionone-assets` |
| `R2_PRIVATE_BUCKET` | `fusionone-private` |
| `R2_PUBLIC_BASE_URL` | `https://asset-fusionone.fusiongadgets.in` |
| `DOCUMENTS_MASTER_KEY` | Existing base64-encoded 32-byte document encryption key; preserve across deployments |
| `MAX_DOCUMENT_FILE_BYTES` | Application upload limit; example default 10485760 |
| `META_ACCESS_TOKEN`, `META_APP_ID`, `META_APP_SECRET` | Meta server credentials |
| `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WABA_ID`, `WHATSAPP_GRAPH_VERSION`, `WHATSAPP_VERIFY_TOKEN` | Messaging configuration |

Use the current repository environment template and configuration implementation for the complete supported variable list and runtime tuning. Do not blindly copy development defaults or placeholder values into production. In particular, the deployed port must remain 6547 unless the tunnel and deployment health checks are deliberately changed together. Do not source the application environment as a shell script.

The observed trusted-origin list includes a localhost development origin, a preview client and a Tauri client. These were accepted by the application but have not been independently reviewed for least-privilege production access. Retain only the exact origins genuinely required by clients. Do not publish runtime credentials or database migration/admin credentials.

### 8.1 Supabase

The Go service uses a runtime PostgreSQL DSN for a bounded connection pool and a separate dedicated LISTEN connection. Use the least-privileged runtime role, not the migration or database owner role. Keep TLS enabled. The actual endpoint, route and IP family used by the live DSN are not disclosed here. Database pool connection, schema compatibility with `0074_link_free_alert_outbox.sql`, messaging database access and LISTEN on `message_job_ready` passed at startup.

### 8.2 Resend

The backend uses Resend HTTPS REST API with published templates. A configured sending-only API key is required in production (a full-access key is operator-only and temporary, for template provisioning). The optional endpoint override is for tests and should be omitted in production. The six templates are LINK-FREE: no template variable carries an application URL and no template renders links, buttons or deep links — `scripts/provision-resend-templates.ts` is the one idempotent alias-based provisioning/verification tool.

| Template alias | Required variables |
|---|---|
| `security-verification` | `OTP_CODE`, `PURPOSE`, `EXPIRY_MINUTES` |
| `account-setup` | (none) |
| `account-setup-reminder` | (none) |
| `password-reset-notification` | (none) |
| `security-alert` | `TITLE`, `MESSAGE` |
| `system-alert` | `TITLE`, `MESSAGE` |

Template publication, verified sender/domain configuration and actual email delivery must be tested in the application. The startup logs establish transport initialization and alert email worker startup, not proof of a delivered email.

### 8.3 R2 and messaging

R2 public/private storage initialization passed. The document encryption master key must be preserved: replacing it without a migration plan may make existing encrypted data unreadable. Actual object operations are separate functional checks.

Meta messaging dispatcher, recovery loop, outbound worker and PostgreSQL listener were observed running. Application delivery and webhook processing require their own functional tests. The application can perform database writes and background jobs immediately upon successful startup; file rollback does not reverse those external side effects or database migrations.

## 9. Debian administration workstation

The current workstation is Debian, local user `asaad`, hostname `origin`. OCI CLI `3.97.1` was verified. It is installed in an isolated Python virtual environment, with the executable exposed under `~/.local/bin/oci`. Required local utilities include Bash, OpenSSH client and agent, curl, OpenSSL, Python 3, Git, file, tar, jq and standard checksum/core utilities. The Go build toolchain belongs on the development workstation or CI build environment, not the production VM.

### 9.1 Retained files

```text
~/.local/bin/
  oci                         # symlink to OCI CLI virtual environment
  fusion-ssh                  # mode 0700
  deploy.sh                   # mode 0700
~/.local/share/oci-cli/       # reinstallable CLI environment
~/.config/fusion-one/         # mode 0700
  oci.env                     # mode 0600
  backend.env                 # mode 0600; local source of runtime configuration
  ingress-backup.json          # restricted historical recovery configuration
  backups/                    # protected configuration archives
~/.ssh/                       # mode 0700
  fusion-one-private          # mode 0600
  fusion-one-private.pub
  fusion-one-console          # mode 0600
  fusion-one-console.pub
  known_hosts                 # mode 0600
~/.oci/                       # mode 0700, temporary CLI authentication data
```

Keep `~/.local/bin` on the shell PATH. Use a fresh temporary OCI session when required:

```bash
oci session authenticate --region ap-mumbai-1 --profile-name DEFAULT \
  --session-expiration-in-minutes 60
oci session validate --profile DEFAULT --auth security_token
```

If the desktop session does not provide an SSH agent, initialize one and load the passphrase-protected key locally:

```bash
if [[ -z "${SSH_AUTH_SOCK:-}" || ! -S "$SSH_AUTH_SOCK" ]]; then
  eval "$(ssh-agent -s)"
fi
ssh-add -t 3600 "$HOME/.ssh/fusion-one-private"
```

Never send key material or application environment values to an AI, repository, terminal transcript or external service.

### 9.2 Bastion transport helper

`fusion-ssh` owns OCI connectivity. It reads the protected infrastructure configuration, validates or refreshes temporary authentication, detects the public IPv4 using `api.ipify.org`, asks before changing the single `/32` allowlist, loads the SSH identity only when needed, and creates a temporary port-forwarding session with a unique name. It establishes a strict-host-key-checked SSH master connection via `ProxyCommand` with five bounded connection attempts, five-second retry spacing, SSH timeouts and keepalives. A private temporary directory holds the control socket. Child operations reuse the master and are not allowed to fall back to a direct connection. Cleanup closes the master, requests Bastion session deletion and removes the temporary directory; failed deletion is reported and TTL provides a fallback.

```bash
# Interactive VM administration
fusion-ssh

# Noninteractive command through a temporary shared session
fusion-ssh --with fusion-ssh --exec hostname
```

Expected hostname: `fusion-one-private`. Interactive and noninteractive access were tested on Debian; automatic connection retries were tested successfully during setup. The helper's dynamic-IP approval branch and deletion-failure handling are implemented but not independently exercised in every scenario.

## 10. Unified deployment workflow

`~/.local/bin/deploy.sh` is the workstation deployment command. Keep the maintained copy in the repository under `scripts/deploy.sh` if desired, and synchronize the installed command with that copy. The installed corrected script is the operational implementation; verify repository synchronization before assuming it is committed.

```bash
# Validate local inputs only; no OCI calls or remote changes
deploy.sh --env "$HOME/.config/fusion-one/backend.env" \
   --binary /path/to/fusionone-linux-amd64 --restart --dry-run

# Environment-only installation
deploy.sh --env "$HOME/.config/fusion-one/backend.env"

# Executable-only installation
deploy.sh --binary /path/to/fusionone-linux-amd64

# Install both artifacts and explicitly activate
deploy.sh --env "$HOME/.config/fusion-one/backend.env" \
   --binary /path/to/fusionone-linux-amd64 --restart

# Restart current installed release
deploy.sh --restart

# Adopt healthy manually activated files (no restart)
deploy.sh --adopt-current
```

Local artifact paths are explicit arguments; remote destinations are fixed to the intended production service. The script accepts environment and/or executable inputs and permits a restart-only invocation. `--adopt-current` must be used alone or with `--dry-run`. Without `--restart`, the current process is not explicitly restarted, but a crash recovery or reboot can activate the newly installed files.

### 10.1 Implementation controls

- Local files are copied once into a mode-restricted temporary directory, validated, hashed and packaged into a tar payload. Environment validation accepts a conservative single-line `KEY=VALUE` subset and rejects duplicate keys, NUL bytes, CR characters, backslash escapes and ambiguous quoting/comments. It does not establish application-level completeness.
- Binary validation checks Linux-style ELF 64-bit x86-64 executable format; startup is the runtime compatibility test.
- One Bastion master connection is used per operation. The remote transaction runs under existing noninteractive sudo; no persistent remote deployment agent or uploaded root shell script is needed.
- The target hostname, architecture, service executable, environment path and service identity are checked.
- Remote root-only state is maintained at `/etc/fusionone/.deployment/`; `flock` prevents simultaneous deployments. An interrupted transaction blocks further deployment until inspected.
- Payload hashes are verified before installation. Unchanged artifacts are not reinstalled. Files are installed with `root:root` ownership and fixed permissions via same-filesystem rename.
- The current disk state and pending rollback baseline are preserved while installing. Both artifacts are restored on relevant failure; individual renames are atomic, not a single atomic two-file transaction.
- The restart implementation reloads changed systemd metadata when required, resets the failure state only when the unit is actually failed, restarts the unit and checks process stability, loopback-only listening and HTTP 200 readiness.
- A local startup/readiness failure triggers recovery. If the recorded prior baseline was healthy, the script attempts to restore it and restart; if not, it restores prior files and leaves the service stopped. Recovery failure is reported and transaction state retained.
- A public readiness failure with a healthy local service is reported without automatically rolling back application files.
- Successful restart clears the pending rollback baseline. Adoption also clears stale baseline state after checking service health, running executable identity, permissions and file timestamps relative to process start. It does not independently compare every running environment value.

Do not delete `.deployment` manually. Do not use adoption to bypass an unresolved transaction. The successful corrected restart on 8 December 2026 cleared the pending baseline in the script's success path; a separate adoption command was requested for finalization but its execution was not shown. Live rollback under a deliberately failed release has not been tested against production.

## 11. Operations and troubleshooting

### 11.1 Read-only production checks

Inside the VM:

```bash
systemctl is-active fusionone cloudflared
systemctl is-enabled fusionone cloudflared
systemctl --failed --no-pager
sudo ss -lntp | grep ':6547'
curl -fsS --max-time 10 -o /dev/null \
  -w 'Local readiness: %{http_code}\n' http://127.0.0.1:6547/health/ready
curl -fsS --max-time 10 -o /dev/null \
  -w 'Tunnel readiness: %{http_code}\n' http://127.0.0.1:20241/ready
free -h
df -h /
systemctl show fusionone.service -p MainPID -p MemoryCurrent \
  -p MemoryPeak -p NRestarts -p TasksCurrent
```

From the workstation:

```bash
curl -fsS --max-time 15 -o /dev/null \
  -w 'Public readiness: %{http_code}\n' \
  https://fusionone-backend.fusiongadgets.in/health/ready
```

Expected: services active and enabled, backend listening only on `127.0.0.1:6547`, HTTP 200 readiness. Readiness is not a substitute for application feature tests.

### 11.2 Troubleshooting guide

| Symptom | Action |
|---|---|
| Bastion remote connection closes | Check current `/32` allowlist, approve a replacement if appropriate, use a fresh session |
| Initial Bastion public-key denial | Let the helper's bounded retries run; investigate key/session/allowlist if persistent |
| OCI temporary session expired | Authenticate again using the helper or OCI CLI |
| No local listener / HTTP 000 | Inspect systemd state and application startup logs locally |
| Local ready but public endpoint fails | Inspect cloudflared readiness, tunnel ingress and Cloudflare routing |
| Service unit changed on disk | `sudo systemctl daemon-reload` before activation |
| Unloaded inactive unit | Start/restart normally; do not require unconditional `reset-failed` |
| Backend crash-loop | Stop the failing service if needed, inspect journal and deployment state |
| Deployment transaction remains | Preserve state; inspect protected transaction directory and recovery outcome before retrying |

Useful commands inside the VM:

```bash
sudo systemd-analyze verify /etc/systemd/system/fusionone.service
systemctl show fusionone.service -p LoadState -p ActiveState \
  -p FragmentPath -p NeedDaemonReload -p EnvironmentFiles
sudo journalctl -u fusionone.service -n 50 --no-pager
sudo journalctl -u cloudflared.service -n 50 --no-pager
```

Journal output may contain sensitive application information. Inspect locally and redact before sharing. Do not print the environment file or service process environment.

## 12. Backup and disaster recovery

### 12.1 Retained configuration backups

Workstation directory: `~/.config/fusion-one/backups/`.

The 7 December configuration snapshot contains the recorded OCI instance, NSG and security-list JSON, infrastructure environment mapping, package and service inventories, transport helper, VM configuration archive and checksums. It covers the base system including logging, core dump policy and APT configuration.

The 8 December snapshot contains:

```text
backups/2026-12-08/
  deploy.sh
  fusion-ssh
  vm-config.tar.gz
  SHA256SUMS
```

Its VM archive includes both systemd service definitions, cloudflared drop-ins, iptables configuration, SSH configuration drop-ins, sysctl configuration and fstab. It does not include application credentials or tunnel token. The refreshed archive is narrower than the initial base-system snapshot; preserve both for full configuration coverage. SHA-256 verification passed for all three files on 8 December. Structural archive validation was requested but the result was not shown.

```bash
BACKUP_DIR="$HOME/.config/fusion-one/backups/2026-12-08"
(cd "$BACKUP_DIR" && sha256sum -c SHA256SUMS && tar -tzf vm-config.tar.gz >/dev/null)
```

These are configuration backups, not full disk images or database backups. Recovery should use the current recorded configuration rather than applying historical network rules indiscriminately.

### 12.2 Encrypted off-device recovery

Retain an encrypted archive containing current SSH keys, known-hosts records, infrastructure mapping, configuration snapshots, scripts and application environment. Keep the archive password and account MFA recovery information separately. The finalization plan specified `~/Backups/fusion-one-final-2026-12-08.tar.gz.enc` and its SHA-256 companion, encrypted using OpenSSL AES-256-CBC with PBKDF2 and 600000 iterations. Creation, verification and external transfer of that final archive have not been confirmed. An ordinary SHA-256 companion checks transfer integrity when trusted; it is not cryptographic authentication of an archive against malicious replacement.

Keep access to the Cloudflare tunnel token, OCI account, GitHub repository, Supabase, Resend, Meta and R2 accounts independently recoverable. The document encryption key is particularly important. The encrypted workstation backup is not a substitute for Supabase backup/recovery policy or independent object-storage recovery.

### 12.3 Recovery order

1. Restore workstation access material and scripts from the encrypted archive; reinstall OCI CLI and local utilities.
2. Authenticate through a fresh OCI browser session and verify resource mappings and SSH host trust.
3. Recover the existing VM through Bastion or use the temporary serial console if networking is unavailable.
4. If rebuilding the instance is necessary, use the recorded OCI resources and hardening configuration, establish and test access before enforcing restrictive network rules, restore configuration selectively, and update identifiers and trusted host keys after independent verification.
5. Restore application configuration, service definitions and connector token securely; deploy the correct Linux AMD64 binary from the trusted build source.
6. Verify database compatibility, backend startup, local/public readiness, workers and application features. Do not assume rollback of application files reverses database changes.

A complete disaster recovery restore has not been performed. Do not claim an established recovery time or recovery point objective without testing.

## 13. Verified production state and remaining checks

Recorded on 8 December 2026:

| Measurement | Observed value |
|---|---|
| Application release | `f67d3a7` |
| Local backend readiness | HTTP 200 |
| Public backend readiness | HTTP 200 |
| Fusion One service | Active and enabled |
| Cloudflare service | Active and enabled |
| Listener | `127.0.0.1:6547` |
| RAM total / used / available | 952 / 201 / 750 MiB |
| Swap total / used | 1 GiB / 52 KiB |
| Root filesystem | 48 GiB, 3.5 GiB used, 44 GiB available, 8% used |
| Backend cgroup memory | 9,375,744 bytes (~8.94 MiB) |
| Backend automatic restarts | 0 at measurement |
| Backend tasks | 8 |
| Corrected deployment restart | Passed, stable process and both readiness checks |
| Configuration backup checksums | Passed |

Resource measurements are a point-in-time snapshot, not load-test results. No additional VM capacity was indicated by these measurements.

Outstanding verification, not current infrastructure failures:

- Live failed-release rollback and interrupted-transaction recovery tests (prefer a safe test environment).
- Reboot persistence of the newly enabled application service; base firewall persistence was already tested.
- Actual Resend template delivery, R2 operations and Meta messaging/webhook behavior.
- Review of production trusted frontend origins.
- Final encrypted off-device backup and restore drill; original transfer checksum for the workstation migration was unavailable.
- Independent initial SSH fingerprint attestation and OCI billing/entitlement review.
- Confirmation of final temporary-file cleanup and any remaining temporary serial console connection.

## 14. Operating rules

Keep the private network architecture and dedicated service identities intact. Use `fusion-ssh` for administration and `deploy.sh` for artifact deployment. Build on the workstation or trusted CI, never expose production secrets in source control, and explicitly request restarts only when ready to activate a release. Maintain the current configuration records and encrypted recovery material after meaningful changes. No additional deployment platform is required for this single-VM architecture.

## 15. Repository CI and release workflows

Recorded on 11 December 2026 (the seven-workflow consolidation; see
`progress.md` for the delivery evidence):

```
.github/workflows/
├── server.yml    (Server CI + Server Release)
├── desktop.yml   (Web CI + Windows installer)
└── android.yml   (Android CI + Android Startup Smoke + Android Release)
```

All three workflows are **manual `workflow_dispatch` only** — no push or tag
triggers exist anywhere in the repository. Each takes the same three inputs:

| Input    | Type    | Default         | Meaning |
|---|---|---|---|
| `ref`    | string  | (empty = the branch selected for the dispatch) | The ref to build: an existing branch, tag, or commit SHA |
| `test`   | boolean | `false` | Run the platform's verification gate before building |
| `publish`| boolean | `false` | Publish the built artifacts into the GitHub Release of an existing version tag |

| test | publish | Execution |
|---|---|---|
| false | false | Build only |
| true  | false | Test and build |
| false | true  | Build and publish |
| true  | true  | Test, build and publish (failed tests block the build, so nothing can publish) |

**Reference-resolution contract.** Every dispatch resolves its ref through
`scripts/resolve-ref.sh` before anything is checked out or built: the ref is
validated to EXIST on the remote (branch / tag / commit SHA), resolved to the
immutable commit SHA, and the workflow checks out that exact revision.
`verify-checkout` gates every build (HEAD == resolved SHA, clean tree);
`verify-release-checkout` additionally gates publications (the tag, the
checkout and the platform's version declarations — desktop
`tauri.conf.json`/`Cargo.toml`/`Cargo.lock`, android `mobile/app.json` — must
agree). A ref that does not exist fails at resolution with a precise message
instead of inside `actions/checkout`'s fetch retries (the 10 December
`2.1.0`/`v2.1.0` dispatch failures). `scripts/verify-release-contract.sh`
verifies the whole gating contract in isolation — no publication is possible
in it.

**Publication discipline.** Publication is never automatic: it requires
`publish=true`, an existing version tag (`vMAJOR.MINOR.PATCH`), a matching
checkout, and — for Android — the operator's release keystore secrets; a
publication request without them fails clearly. Every successful build
uploads its artifacts and verified SHA-256 checksums to GitHub Actions
Artifacts even when `publish=false`. Publications targeting the same release
tag are serialized across the three workflows (queue semantics, nothing
discarded); build-only runs always run concurrently. Newly created releases
are **drafts** so a coordinated release is never advertised incomplete; the
operator publishes the complete draft from the GitHub UI. Each publisher
replaces only its own asset names and appends its release-body section once.

**Canonical scripts** (`scripts/`): `resolve-ref.sh` (the reference
contract), `android-build.sh` (the one Expo prebuild + standalone APK
architecture; ABI- and signing-parameterized), `build-linux-amd64.sh`
(server build + checksum), `verify-server.sh` (the server verification
gate), `ci-bootstrap-db.sh` (the CI database), `stage-artifacts.sh`
(artifact staging + checksum verification), `release-server.sh` /
`release-desktop.sh` / `release-android.sh` (the three publication twins),
`verify-release-contract.sh` (the isolated gating verification).

**Deployment independence.** These workflows never deploy anything to
production. Backend deployment stays the operator's explicit
`deploy.sh` transaction (§10); the workflows only produce and publish
artifacts.

---

**Record basis:** configuration commands, observed terminal output and retained transport/deployment scripts from the Fusion One setup on 6–8 December 2026. This is a documentation handover, not a fresh OCI API inventory or independent live security audit. Exact current cloud identifiers and unrecorded settings must be obtained from the protected OCI mapping and console.
