# Self-hosted beta deployment

For an image-only install without Git or local builds, use the
[published-image deployment guide](PUBLISHED_IMAGE_DEPLOYMENT.md). It covers
standalone Compose, GUI managers, separate image/configuration updates and rollback.
The Git-based installation below remains supported. Both Compose examples use
`restart: unless-stopped` to return after host/Docker restarts unless deliberately
stopped. See [restart behavior and existing installations](PUBLISHED_IMAGE_DEPLOYMENT.md#automatic-restart-after-reboot).
This does not enable automatic image updates.

This guide installs FORGE GameSheets from GitHub on a Docker host. The example
location, `/opt/forge-gamesheets`, is a recommendation rather than a
requirement. Use any location that the Docker operator can manage safely.

FORGE GameSheets is beta software. Back up both the PDF library and application
data before upgrades. Local accounts are optional and remain off until explicit
operator setup. FORGE GameSheets must not be exposed directly to the public internet or an
untrusted network. See [Accounts and QR access](ACCOUNTS.md).

## Requirements

- A Linux, macOS, or Windows host with Docker and Docker Compose v2
- Git for installation and updates
- A readable directory containing the source PDF library
- A separate writable directory for FORGE GameSheets application data
- Enough free space for previews and generated FORGE GameSheets Reprints
- A current browser with PDF viewing and printing support

Check the required commands:

```sh
docker --version
docker compose version
git --version
```

## CPU architecture

The updated publishing workflow targets Linux AMD64 and ARM64 under the same
image tag. Once that workflow has successfully published a tag, Docker selects
the matching variant automatically on Intel/AMD hosts, Apple Silicon Docker
Desktop, and ARM64 Linux hosts. Keep `compose.yml` architecture-neutral.

Older AMD64-only tags can run through emulation on Apple Silicon, but may report
an architecture mismatch warning. Explicitly forcing `linux/amd64` only selects
emulation; it does not add native support. A local `docker compose up -d --build
app` builds local source for the host architecture, not the published release.
After multi-platform publication, use the normal pull/update procedure and
verify the running image architecture; native ARM64 support is not established
merely by a successful local build.

## Choose storage locations

FORGE GameSheets uses two persistent host directories:

- **Library:** authoritative PDFs and detected game artwork. It is mounted
  read-only inside the container.
- **Data:** the SQLite database, uploaded artwork, previews, and generated
  FORGE GameSheets Reprints. It is mounted read-write.

The default locations are `library/` and `data/` inside the checkout. External
locations are supported and are preferable when an existing library or backup
policy already exists.

A library on NFS, SMB, or a NAS is supported only when the host operating system
has already mounted it as a normal directory. FORGE GameSheets and its Compose file do not
mount or authenticate to network storage themselves. Confirm that the mount is
available before starting FORGE GameSheets and after every host reboot.

Never use the same directory for both library and data.

## Install the application

Clone the repository:

```sh
sudo mkdir -p /opt/forge-gamesheets
sudo chown "$(id -u):$(id -g)" /opt/forge-gamesheets

git clone \
  https://github.com/natsteff/forge-gamesheets.git \
  /opt/forge-gamesheets

cd /opt/forge-gamesheets
```

Create a local configuration file and the default storage directories:

```sh
cp .env.example .env
mkdir -p data library
sudo chown -R 10001:10001 data
```

The fixed `10001:10001` identity is the non-root account used inside the
container. Do not give that account ownership of the source library. The source
library only needs to be readable and searchable by the container.

## Configure FORGE GameSheets

For this Git-checkout workflow, edit `.env`; do not edit `compose.yml` for
host-specific settings. Published-image GUI installations can instead configure
values directly in YAML; see the
[two configuration options](PUBLISHED_IMAGE_DEPLOYMENT.md#synology-container-manager).
A future Git update may need to replace the tracked Compose file, while `.env` is ignored by
Git and remains local to the installation.

```ini
FORGE_GAMESHEETS_BIND_ADDRESS=127.0.0.1
FORGE_GAMESHEETS_PORT=8000
FORGE_GAMESHEETS_MODE=full
FORGE_GAMESHEETS_BASE_URL=
FORGE_GAMESHEETS_ALLOWED_HOSTS=
FORGE_GAMESHEETS_FORWARDED_ALLOW_IPS=127.0.0.1
FORGE_GAMESHEETS_DATA_PATH=./data
FORGE_GAMESHEETS_LIBRARY_PATH=./library
FORGE_GAMESHEETS_IMAGE_TAG=main
# Optional; leave empty unless BGG approved a private token for this installation.
FORGE_GAMESHEETS_BGG_API_TOKEN=
```

The BGG token enables API-assisted matching and verification but is not required
for manual BGG URLs or website search. Keep it only in the untracked `.env` file;
never commit it or include it in screenshots, logs, or support reports. See
[BoardGameGeek API setup](BGG_API.md).

With a token configured, newly discovered game folders are queued for BGG
matching after startup or **Rescan library**. A trailing standalone four-digit
year in parentheses, such as `Bohnanza (1997)`, is removed from the BGG search
term and, for matching, used only to distinguish otherwise identical title
matches. The folder is not renamed; its default displayed title omits the year.
A manually edited display title is preserved. This title behavior also works
without a BGG token.
Each new title still requires its own search; automatically matched IDs share BGG detail
requests in groups of up to 20. This also applies when many folders are added
to an existing installation. Existing games are not re-queried by a normal
rescan; Admin **Refresh all eligible games** handles them separately. BGG
requests are paced, so a large import may continue in the background for
several minutes or longer.

Host paths may be absolute:

```ini
FORGE_GAMESHEETS_DATA_PATH=/srv/forge-gamesheets/data
FORGE_GAMESHEETS_LIBRARY_PATH=/mnt/tabletop/game-sheets
```

Create the configured data directory and make it writable by `10001:10001`
before starting FORGE GameSheets. Preserve the existing ownership of the library.

### Run only Sheet Designer

The same image can run as a standalone Designer web application. Set this in
`.env` before starting the container:

```ini
FORGE_GAMESHEETS_MODE=designer
```

Designer-only mode opens directly to Sheet Designer and stores shared drafts in
the configured data directory under `sheet-designer/`. It does not initialize
the PDF library, scanner, primary database, accounts, history, or FORGE GameSheets Reprint
features. The library mount remains configured but is ignored. An omitted value
or `full` starts the complete application, so existing installations retain
their current behavior.

Designer-only mode has no built-in account system. Keep the default localhost
bind unless a trusted access-control layer protects the service. To return to
the complete application, set the mode to `full` or remove the setting, then
recreate the container. Existing application data is not deleted when switching
modes.

### Select an access model

| Model | Bind address | Appropriate use |
| --- | --- | --- |
| Localhost only | `127.0.0.1` | Browser or reverse proxy on the Docker host |
| Trusted private LAN | `0.0.0.0` | Trusted household or isolated test network |
| HTTPS reverse proxy | Usually `127.0.0.1` | Non-local account sign-in through a protected frontend |

FORGE GameSheets supports owner-account protection or explicitly selected
trusted open access, roles, and login throttling, but has no built-in TLS or
general per-client traffic limit. See the
[deployment access-mode choice](ACCOUNTS.md#choose-the-deployment-access-mode). By default, non-local sign-in requires HTTPS through
a correctly configured proxy. Binding to `0.0.0.0` exposes the port on every
host interface allowed by the firewall. Use it only on a trusted private LAN.
Do not forward that port from an internet router.

### Account-protected HTTP on a private LAN

HTTPS remains the default. To intentionally retain accounts over unencrypted
LAN HTTP, add `FORGE_GAMESHEETS_ALLOW_LAN_HTTP=true` to `.env` with the matching
Compose environment entry, or set `FORGE_GAMESHEETS_ALLOW_LAN_HTTP: "true"`
directly in the existing YAML `environment` block. Keep access mode `owner`.
See [HTTP account setup, proxy configuration and risks](ACCOUNTS.md#optional-account-protected-lan-http).
Recreate the container after changing configuration. An older downloaded YAML
must forward the new variable; an image update alone cannot do that.

### HTTPS with Nginx Proxy Manager

FORGE GameSheets serves plain HTTP on its container port; do not open that port with an
`https://` URL. Nginx Proxy Manager (NPM) terminates HTTPS and forwards ordinary
HTTP to FORGE GameSheets. A private-CA or self-signed certificate is sufficient for a local
network, but each browser must trust its issuing CA to avoid a certificate warning.
A publicly trusted certificate is not required for a local-only installation.

Create a Proxy Host in NPM with:

| NPM field | Value |
| --- | --- |
| Domain Names | The FORGE GameSheets name, for example `forge.home.arpa` |
| Scheme | `http` |
| Forward Hostname / IP | The Docker host address |
| Forward Port | The configured FORGE GameSheets port, normally `8000` |
| Access List | Restrict to the intended network/users; do not publish the host to the Internet |
| Cache Assets | Off |
| Websockets Support | Off; FORGE GameSheets does not currently use WebSockets |
| SSL Certificate | A certificate valid for the FORGE GameSheets hostname |
| Force SSL | On |
| HSTS | Leave off until HTTPS and certificate trust are verified |

Use the HTTPS hostname in FORGE GameSheets. If NPM is on another host, FORGE GameSheets must listen on
the LAN interface so NPM can reach it; restrict port 8000 with the host firewall
to the NPM address when practical:

```dotenv
FORGE_GAMESHEETS_BIND_ADDRESS=0.0.0.0
FORGE_GAMESHEETS_PORT=8000
FORGE_GAMESHEETS_BASE_URL=https://forge.home.arpa
FORGE_GAMESHEETS_ALLOWED_HOSTS=forge.home.arpa
FORGE_GAMESHEETS_FORWARDED_ALLOW_IPS=192.0.2.10
```

Replace the example hostname and IP. `FORGE_GAMESHEETS_FORWARDED_ALLOW_IPS`
must be the NPM source address **as FORGE GameSheets sees it**, never `*`. When NPM runs on
the Docker host and reaches `127.0.0.1:8000`, keep the localhost bind and default
trusted-proxy address instead.

After changing `.env`, recreate FORGE GameSheets, then confirm that Compose passed all three
runtime values:

```sh
docker compose up -d --force-recreate
docker compose exec app env | grep -E 'FORWARDED|BASE_URL|ALLOWED_HOSTS'
```

Open only the public HTTPS hostname, without `:8000`. Verify the sign-in page from
another device before activating accounts. If FORGE GameSheets says `Use HTTPS to sign in`,
see [HTTPS is working at Nginx but FORGE GameSheets reports HTTP](#https-is-working-at-nginx-but-forge-gamesheets-reports-http).

### Configure FORGE GameSheets Reprint links

`FORGE_GAMESHEETS_BASE_URL` is the address encoded in generated QR codes. It
must be reachable by the phone, tablet, or computer that scans them. Examples:

```ini
FORGE_GAMESHEETS_BASE_URL=http://192.168.1.50:8000
```

```ini
FORGE_GAMESHEETS_BASE_URL=http://forge.home.arpa:8000
```

Use HTTPS when an authenticated HTTPS proxy provides access. Changing this
address makes existing generated copies stale; generate them again so their QR
codes use the new destination.

After changing the public address or installing a release with a new reprint
generator, open **Admin → FORGE GameSheets Reprints**. Use **Refresh existing
reprints** to update only stored copies or **Create or refresh all reprints** to
cover every eligible PDF. The operation continues independently of the browser
request and reports skipped or failed resources individually. Only one bulk job
runs at a time. If the container stops during a job, the job is marked interrupted
at startup and an Admin may resume its remaining items.

## Pull and start the published image

The recommended Docker-host workflow pulls the image published from GitHub:

```sh
docker compose pull
docker compose up -d
```

Check startup and health:

```sh
docker compose ps

curl --retry 10 \
  --retry-all-errors \
  --retry-delay 1 \
  http://127.0.0.1:8000/health
```

The health response and the bottom of Settings show the image's release,
revision, and build date.

Set `FORGE_GAMESHEETS_IMAGE_TAG=main` for the moving beta image. Use a
version tag for a fixed release when one is available. Published builds also
receive an immutable `sha-<revision>` tag, which can be used to recover a known
build without relying on the moving `main` tag.

### Local development build

A developer working from checked-out source can build locally instead:

```sh
./scripts/build
docker compose up -d
```

## Add and organize the library

Each first-level directory under the configured library path represents one
game. PDFs may be nested below it:

```text
game-sheets/
├── Farkle/
│   ├── Farkle - Rules.pdf
│   └── Farkle - Score Sheet.pdf
└── Yahtzee/
    └── variants/
        └── Yahtzee - Score Sheet Large Print.pdf
```

PDFs directly at the library root are ignored. For a collection that has not
yet been organized by game, create a normal first-level staging folder such as
`Unsorted/` and place the PDFs there. FORGE GameSheets treats **Unsorted** as an ordinary
game folder; it has no reserved or special behavior. Move each PDF to its proper
game folder and rescan as the collection is organized.

Start FORGE GameSheets after copying files, or select **Rescan library**. Files with
unrecognized names remain accessible and can receive display-title and document
type overrides in the interface. FORGE GameSheets does not rename or modify source PDFs.

Normal operation consists of adding or removing library files, rescanning,
editing display metadata, organizing categories, and optionally generating
FORGE GameSheets Reprints. Keep the host-mounted library available whenever FORGE GameSheets runs.

## Stop and restart

```sh
docker compose down
```

```sh
docker compose up -d
```

Stopping containers does not remove the host-mounted library or data. Do not
use commands that delete Docker volumes or manually delete the configured data
directory.

## Back up

Back up both configured directories. The library preserves source content; the
data directory preserves metadata, preferences, categories, favorites, pins,
history, uploaded artwork, and generated output.

For a consistent filesystem backup:

Stop FORGE GameSheets using the method appropriate to the deployment, then back up both
configured persistent locations: the source library and the complete
application data directory. Ensure the backup process can read container-owned
files, treat any permission error or omitted path as a failed backup, and verify
the result before restarting. Keep at least one verified copy on separate
storage.

See [Backup and recovery](BACKUP_AND_RECOVERY.md) for restoration guidance.

## Update an existing installation

An image pull does **not** update `compose.yml`, documentation, or `.env.example`.
Do not store server-specific changes in tracked files such as `compose.yml`;
they can block the Git update that delivers a new deployment contract. Move
server settings to `.env` before updating.

```sh
cd /opt/forge-gamesheets

git status --short --branch
```

Resolve any tracked-file changes deliberately before continuing. Do not discard
unknown changes. Update the deployment files first, review `.env.example` for new
settings, then stop FORGE GameSheets and back up its complete data directory. Pull and
recreate from the updated Compose definition:

```sh
git pull --ff-only origin main
docker compose config
docker compose down
docker compose pull

docker image inspect "$(docker compose config --images | head -n 1)" \
  --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep 'FORGE_GAMESHEETS_\(VERSION\|REVISION\|BUILD_DATE\)'

docker compose up -d --force-recreate

curl --retry 10 \
  --retry-all-errors \
  --retry-delay 1 \
  http://127.0.0.1:8000/health
```

Confirm that the downloaded image reports the intended revision before
recreating the container. This prevents an accidentally republished older
development image from being started against newer application data. Then
verify the same revision in `/health` or Settings, inspect one game, view one
original PDF, and open one FORGE GameSheets Reprint after every update. Database migrations
run automatically; the stopped data backup is the recovery point if an update
must be abandoned.

When the release adds deployment variables, verify that the resolved Compose
configuration and running container contain them. A value in `.env` is only an
input to Compose; an older `compose.yml` may not pass it into the container.

## Troubleshooting

### HTTPS is working at Nginx but FORGE GameSheets reports HTTP

If the browser reaches `https://` but the sign-in page returns `Use HTTPS to sign
in`, Nginx is probably forwarding correctly while FORGE GameSheets does not trust its
forwarded scheme. Confirm the source address in FORGE GameSheets’ logs and the running
environment:

```sh
docker compose logs --tail=30 app
docker compose exec app env | grep -E 'FORWARDED|BASE_URL|ALLOWED_HOSTS'
```

The proxy address in the request log must be covered by `FORWARDED_ALLOW_IPS`.
If that variable is absent even though it exists in `.env`, update `compose.yml`
through the normal Git upgrade before recreating the container. Do not compensate
by trusting `*`. NPM's upstream Scheme remains `http`; Force SSL applies to the
browser-facing connection. A browser `Not Secure` warning is a separate certificate
trust problem and does not mean FORGE GameSheets should trust unverified proxy headers.

### Data directory is not writable

Symptoms include permission errors in `docker compose logs app` or a container
that exits during startup. Stop FORGE GameSheets, then apply the container identity to the
configured data directory only:

```sh
docker compose down
sudo chown -R 10001:10001 /actual/path/to/forge-data
```

Do not run that command against the library, repository root, home directory,
or another broad path.

### Port is already in use

Check whether another service is listening on the configured port:

```sh
sudo ss -ltnp | grep ':8000'
```

Choose an unused `FORGE_GAMESHEETS_PORT` in `.env`, rebuild only when other
build settings changed, and recreate the container.

### FORGE GameSheets works locally but not from another device

Confirm `FORGE_GAMESHEETS_BIND_ADDRESS=0.0.0.0` is intentional for this trusted
LAN, the host firewall allows the configured port, and the client uses the
Docker host's LAN address rather than `127.0.0.1`. Confirm the hostname resolves
on the client or use the LAN IP address.

### Games or PDFs are missing

1. Run `docker compose config` and inspect the host source mounted at `/library`.
2. Confirm that source exists, is mounted, and is readable by Docker.
3. Confirm every game is a first-level directory beneath the library root.
4. Select **Rescan library** and review any scan warning shown by FORGE GameSheets.
5. Check `docker compose logs app` for permission and parsing errors.

Automatic rescanning is off by default after startup. Settings offers
**Automatic local-change detection only**, plus 15-minute, 30-minute, 1-hour,
8-hour and 24-hour options. The local-only option automatically scans when a
filesystem event arrives, with event scans spaced at least 30 seconds apart,
but has no scheduled fallback. Local disks normally report events; some NAS
shares do not. Timed options use event detection and ensure a scan even if no
event is received. Each
scan still checks the library's file metadata, so choose a longer interval for
large or slow network libraries. Only newly discovered games enter the optional
BGG initial lookup queue; a routine rescan does not refresh every existing game.

An unavailable NAS mount may look like an empty directory. Before applying any
index changes, FORGE checks for missing games and resources. If either count
reaches 10% of its indexed total, no changes from that scan are applied and
FORGE asks for manual review. Restore and verify the host mount before confirming any
removals. Confirmation performs a fresh scan and rejects a changed missing set.
FORGE never deletes source library files during a scan. Smaller removals are
applied automatically, so keep normal backups of both library and application
data and ensure the mount remains healthy.

### Container exits immediately

Inspect its status, fully rendered configuration, and logs:

```sh
docker compose ps -a
docker compose config
docker compose logs --tail=200 app
```

Common causes are a missing bind-mount path, an unwritable data directory, an
unreadable library, or an invalid `FORGE_GAMESHEETS_BASE_URL`.

### Health briefly returns an empty response

The application may still be initializing. Use the documented retry command
instead of treating the first response immediately after startup as a failure.
If the container never becomes healthy, inspect its logs.

### A pull is blocked by local Compose changes

Do not discard the changes without reviewing them. Run:

```sh
git diff -- compose.yml
```

Move the corresponding bind address, port, base URL, data path, or library path
into `.env`. Preserve a copy of the diff, restore only `compose.yml`, and then
retry the fast-forward pull.

## Security and content responsibility

- Keep FORGE GameSheets on localhost or a trusted private network unless an authenticated
  proxy or VPN protects it.
- Keep the source library read-only inside the container.
- Do not place credentials in the repository or `compose.yml`.
- Back up application data before every update.
- Keep Docker, the host operating system, and any proxy updated.
- Treat QR links as direct navigation to resources on the operator's server.
- Store and print only content the library operator is authorized to use.

For beta workflow testing, continue with [the beta testing guide](BETA_TESTING.md).

## Browser submission protection

FORGE GameSheets rejects state-changing requests unless their Origin matches the requested
scheme, hostname, and port. If Origin is absent, a matching Referer is required;
missing or invalid values receive 403. This protects browser submissions, not
access by untrusted clients, and does not replace authentication.

Reverse proxies must preserve the public Host and convey the external scheme
through the server's trusted-proxy configuration. Do not trust forwarded headers
from arbitrary clients. FORGE GameSheets does not use raw X-Forwarded-Host as an allowlist.
The QR base URL is not an alternate allowed origin. Use the same address to open
the form and submit it. Scripted mutations must supply their intended Origin.
Referrer information is retained for same-origin requests only and is not sent
to other origins. GET-based viewing and QR navigation remain available without
Origin headers; protections for expensive GET operations are a separate review.

Viewing and downloading an existing FORGE GameSheets Reprint never creates a missing
generated file. Generate or regenerate it from its FORGE GameSheets Reprint page first.
Original PDF view/download intentionally records Recent and History activity.
Preview requests may populate their bounded cache; both are expected product
behavior rather than administrative changes.

FORGE GameSheets accepts `localhost`, `127.0.0.1`, `::1`, and the hostname from
`FORGE_GAMESHEETS_BASE_URL` automatically. Add other exact LAN or proxy names as
a comma-separated `FORGE_GAMESHEETS_ALLOWED_HOSTS` value in `.env`, without
schemes, ports, paths, or wildcard characters. For example:

```dotenv
FORGE_GAMESHEETS_ALLOWED_HOSTS=forge.home.arpa,192.0.2.20
```

Requests using any other or malformed Host header are rejected. This is
defense-in-depth against unexpected hostnames; it is not authentication and
does not make direct Internet exposure appropriate.

## Request limits, proxy trust, and logs

Artwork still has a 25 MiB file limit. All mutating requests are capped at
26 MiB including multipart overhead, before form parsing, even without a
Content-Length header. Receiving a request has a 30-second timeout and four
concurrent submissions are admitted per application process. Oversized requests
receive 413, timed-out reception 408, and a busy server 503 with Retry-After.
These ingress limits are separate from the PDF budgets below.
Protected proxies should also impose suitable ingress limits and timeouts.

When using an HTTPS reverse proxy, set
`FORGE_GAMESHEETS_FORWARDED_ALLOW_IPS` to the actual proxy IP or trusted network
as seen by the container. The default `127.0.0.1` does not trust arbitrary LAN
clients. Do not set `*` for normal LAN deployment. The proxy must replace client
forwarded headers, preserve the public Host, and prevent direct access around
its authentication. This controls trusted scheme/client forwarding separately
from FORGE GameSheets’ allowed Host list. See [Uvicorn proxy settings](https://www.uvicorn.org/settings/).
End-to-end HTTPS/proxy verification remains deployment-specific.

Uvicorn access/error logs remain available through Docker. Compose uses rotating
local logs (10 MB per file, three files) to bound ordinary log growth. Access
logs can contain client addresses and requested URLs; protect log access and
avoid putting secrets in URLs. No new body, token, or form-value logging is
introduced. These operational logs are not a user-attributed security audit
trail. Account operations have a bounded, user-attributed security event list
when accounts are enabled; it is not a comprehensive content audit.

### PDF rendering and derived storage

One preview/reprint render runs at a time per process, with an additional
advisory file lock preventing concurrent renders by workers sharing the data
directory. Admission waits at most five seconds in-process; a busy worker lock
rejects immediately. `.pdf-processing.lock` is a persistent coordination file,
not a generated PDF; do not delete it while FORGE GameSheets is running. The supported
Mac/Linux filesystem must provide reliable advisory file locking.

New output writes are capped at 250 MiB per reprint and 1 MiB per preview. The
combined `generated/` and `previews/` budget is 5 GiB, including temporary and
older files. Before rendering, FORGE GameSheets conservatively requires room for the full
per-file maximum plus 100 MiB free disk headroom; old output stays in place
until a replacement passes validation. This means even a small reprint requires
350 MiB free disk and 250 MiB remaining cache budget to begin. Space is checked
again before publishing. No files are automatically evicted to meet these caps.

Limit or write failures remove the operation's partial output and preserve
original PDFs and previous reprints. The reprint page reports failure even when
an older copy is still available. Existing copies can still be viewed/downloaded.
These are application safeguards, not a filesystem quota: other applications,
uploads, and databases can consume space between checks. Use host quotas and
capacity monitoring for a hard deployment-wide guarantee. These checks do not
provide a killable native-parser timeout or a per-client rate limit.
