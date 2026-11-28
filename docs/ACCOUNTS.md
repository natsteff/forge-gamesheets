# Accounts and QR access

Fresh full-application installations default to owner-account setup before
library browsing or editing. Account-free trusted access is an explicit
deployment choice. The first owner is an Admin; additional users are optional.
There is no hardcoded primary user, default password, or required terminal
activation command.

## Choose the deployment access mode

Set `FORGE_GAMESHEETS_ACCESS_MODE` in the container configuration:

| Value | Behavior |
| --- | --- |
| `owner` | Require first-owner setup if accounts are not enabled, then require sign-in. Setup/sign-in from another device requires HTTPS by default; see the explicit LAN HTTP option below. |
| `trusted` | Permit account-free browsing/editing over HTTP or HTTPS while accounts are not enabled. Anyone who can reach it can change shared content. |

Existing enabled accounts always take precedence: choosing `trusted` cannot
disable sign-in, erase users, bypass a recovery marker or change roles.
To enable accounts later from trusted mode, use the explicit Settings activation
flow over HTTPS (or explicitly opted-in LAN HTTP). This is a one-way activation from the deployment setting's
perspective; account recovery remains available.

The standalone deployment file defaults to `owner`. Root Compose passes an
omitted/empty setting through for compatibility: fresh data defaults to owner
setup; existing pre-setup-model open installations keep trusted access.
Keep an explicit selection in new deployments. Selecting `owner` deliberately
on an existing open installation locks normal access until setup completes.
Changing this setting does not replace the data directory or modify source PDFs.

## Optional account-protected LAN HTTP

HTTPS is the default for remote owner setup/sign-in. An administrator who accepts
unencrypted traffic on a trusted private network can explicitly set:

```yaml
services:
  app:
    environment:
      FORGE_GAMESHEETS_ACCESS_MODE: owner
      FORGE_GAMESHEETS_ALLOW_LAN_HTTP: "true"
      FORGE_GAMESHEETS_BASE_URL: "http://forge.nate"
      FORGE_GAMESHEETS_ALLOWED_HOSTS: "forge.nate"
```

Merge this fragment into the existing `compose.yml` (or your manager's project
configuration); keep its other environment entries, storage, user, ports and
security settings. `.env` is optional: if Compose forwards the variable, use
`FORGE_GAMESHEETS_ALLOW_LAN_HTTP=true` there instead. Recreate the container after
configuration changes; pulling an image or restarting alone does not apply new
environment values. This option requires a matching updated application image.

`owner` and transport are separate choices: HTTP opt-in never disables accounts
or creates an account-free installation. Keep `owner` for a fresh protected
installation. Existing enabled accounts retain their roles. Invalid values
other than `true`/`false` fail startup. Omitted values default to `false`.

**HTTP exposes passwords, session cookies, invitation/player tokens and content
to network interception/modification.** This switch does not enforce a private
IP range: firewall and LAN isolation remain the administrator's responsibility.
It is not appropriate for Internet exposure. Host validation, exact-origin CSRF,
password hashing, throttling, authorization and owner-claim protection remain.
Complete first-owner setup before sharing the address.

Configure Nginx to serve this endpoint over HTTP, with Force SSL and HSTS off;
do not pretend HTTP is HTTPS using forwarded headers. Keep only the actual
trusted proxy address/network in `FORWARDED_ALLOW_IPS`. A previously cached
HSTS rule or HTTPS bookmark can still send a browser to TLS; a separate HTTP
hostname may be needed. Set the actual allowed hostname and reachable HTTP base
URL; for direct NAS access include its port, for example
`http://192.168.1.7:8000`, and allow the IP. An HTTP upstream behind a genuine
HTTPS frontend does not need this opt-in.

Cookies remain HttpOnly/SameSite; HTTPS responses still use Secure cookies.
HTTPS-created sessions cannot be replayed over HTTP. Changing protocols may
require signing in again; prefer one canonical browser address. Setting the
option back to `false` prevents remote HTTP account sessions from authorizing
requests; configure valid HTTPS and sign in there. It does not erase accounts or
rotate all previously issued sessions, so revoke sessions separately if exposure
is suspected. No database migration is introduced by this option.

LiveSheets uses forms and page refreshes, not WebSockets. Guests do not need
FORGE accounts, but do need a reachable invitation URL. Its generated invitation
and QR address follow the host's browser-facing request address, so create the
game through the address guests should use. QR scanning uses the phone camera,
not a FORGE camera API. HTTP copy-link falls back to selecting the link for
manual copying. Designer document IDs support HTTP without changing server
security-token generation. Home-screen icon metadata is present; FORGE has no
service-worker/offline mode. Actual phone/proxy acceptance remains part of
operator installation testing.

## First-owner setup

With owner mode selected, start the container and open its configured address.
An installation without accounts redirects to **Create owner account**.
Choose a username and a 15–128-character passphrase, confirm it, then sign in. Add optional accounts under
**Admin → User Accounts**. Reader, Contributor and Admin roles are unchanged.

The first person to successfully complete setup becomes the owner. Complete
setup before sharing access to the installation; an unclaimed installation
does not establish who owns the NAS or Docker host. Setup cannot be repeated
after activation. Concurrent submissions can create only one owner.

For another device, configure the HTTPS reverse proxy and test its final address
before opening setup. Follow the
[Nginx Proxy Manager example](deployment.md#https-with-nginx-proxy-manager).
By default, remote HTTP does not present or accept the password form. Localhost HTTP remains supported for development or a localhost tunnel.
A private-CA certificate works when the browser trusts its CA. Do not weaken
Host validation or trust arbitrary forwarded headers to bypass HTTPS.

The DSM/container service account controls filesystem access, not browser
identity. Its UID/GID and library permissions do not create a FORGE login.

## Existing installations

An existing protected installation keeps its users, roles, sessions and access
policy. With the access-mode setting omitted in an older configuration, upgrading
an existing open installation does not silently enable authentication. It continues trusted-operator access: anyone who can reach it
can edit shared application content.

To deliberately activate an existing open installation, configure HTTPS or
explicitly opt in to LAN HTTP first,
then open **Settings → Access control → Create owner account and require
sign-in**. Confirm the activation checkbox, choose the owner credentials and
submit. Successful activation immediately requires sign-in without moving PDFs
or assigning the shared library to one user. Anyone able to reach an open,
unclaimed installation may attempt owner setup, so limit access until the
operator completes activation.

QR addresses remain resource-only and public by default after setup; Admins
can require sign-in per resource. Before first-owner setup completes, an owner-mode
installation exposes no library or QR resources until setup succeeds. Accounts alone do not make
direct public-Internet exposure appropriate; protect the backend port and use
the established trusted proxy/VPN deployment boundary.

The existing local command remains an optional compatibility path, not the
normal installation requirement:

```sh
docker compose exec app python -m app.accounts create-admin
```

It prompts privately for credentials. Recovery remains operator-only as
described below. Designer-only mode is separate and retains its existing
deployment/access model; this full-application setup does not add accounts to
FGS Studio or the standalone Designer.

## Permissions

| Access | Allowed |
| --- | --- |
| Admin | All library actions, settings, accounts, and per-resource QR policy |
| Contributor | Browse/print, edit existing metadata/artwork/BGG associations, rescan, shared favorites/pins |
| Reader | Browse, view/download PDFs and previews, generate/regenerate ordinary reprints |
| QR guest | Only the QR code's original and already-generated reprint; no library browsing or generation |

Favorites, pins, recent items, and history remain shared, not personal collections.
PDF uploads, new-game uploads, public registration, email recovery, MFA, and SSO
are not included. Account disabling, role updates, and password changes invalidate
that account's sessions. The last enabled Admin cannot be disabled or demoted.
Sensitive account controls require the acting user's current passphrase.

## QR behavior

Every FORGE GameSheets Reprint uses its stable numeric `/r/123` address. That address is
public by default, but exposes only its one resource, original PDF, and existing
generated copy. Guests cannot enumerate the library or trigger rendering. An
Admin can require Reader-or-higher sign-in for an individual resource. The
policy is checked on every landing-page and PDF request, so the same printed QR
code responds immediately when the setting changes.

The QR address resolves to the current resource at that entry, not a frozen
snapshot. Changing its source file can change what guests receive. Review its
access setting before replacing content. Source or base-URL changes can require
reprint regeneration; changing only the access setting does not.

The migration from the earlier test-only secure-link design retires `/s/…`
addresses and removes their tokens. After upgrading that test installation, run
**Admin → FORGE GameSheets Reprints → Create or refresh all reprints** once so every printed
copy uses its stable `/r/{resource-id}` address.

The original PDF is the option without a FORGE GameSheets QR code. Notices stay on the web page, not the
printed footer. Treat public QR PDFs/URLs as shareable links: anyone receiving
them can pass them on. Downloaded copies cannot be recalled, and links do not
make a private server reachable from outside its network.

## Recovery and data

From the same local Compose directory, the operator can recover an Admin:

```sh
docker compose exec app python -m app.accounts recover-admin
```

This creates or restores the named Admin and invalidates all sessions without
turning protection off. It does not reset library content or QR restrictions.
There is no web reset or disable-authentication switch.

Back up the complete application data directory, including SQLite and the hidden
`.authentication-required` and `.first-owner-installation` markers, alongside the
source library. A retained authentication marker with missing/reset account
state fails closed and requires local recovery.
Replacing the entire data directory loses this protection and represents a new
installation: do not restore only selected files or downgrade to a pre-account
release on a protected deployment. A missing database also loses per-resource QR
restrictions. Follow the existing backup guidance rather than deleting data to
solve login problems.

## Security limits and review

Navigation groups Games, Quick access, Admin, and Account into desktop dropdowns,
with Sheet Designer and History as separate top-level links. Sheet Designer is
available to Admins and Contributors. The mobile Menu shows
the same permitted groups with directly visible links. Admins can open FORGE GameSheets
Reprints, Metadata portability, Settings, and User Accounts from Admin and can
open the Sheet Designer.
Account contains personal account actions. Readers and Contributors do not see
the Admin menu; Readers also do not see Sheet Designer.

Sheet Designer drafts are system-wide shared content, comparable to the shared
PDF library rather than private account documents. Admins and Contributors can
open, change, export, duplicate, and delete every saved draft. Export important
`.fgs` source periodically and before significant shared changes or deletion.

Passphrases use Argon2id; sessions are random opaque cookies with server-side
digests. By default, standard sessions have a 12-hour inactivity limit and a
7-day maximum; a person may opt into a 30-day remembered session on a trusted
device, with no inactivity limit. Admins can change these limits under Settings,
disable the remembered option, or explicitly select Never. Shorter policies
apply to existing sessions on their next request. A browser or operating system
may still discard a cookie before a server-side Never limit. HTTPS cookies
are Secure; all session cookies are HttpOnly and SameSite Strict. Public login
attempts have 15-minute limits (10 per username, 30 per client address, 100
installation-wide). Signed-in password confirmations have a separate budget of
10 attempts per authenticated account per 15 minutes, isolated from public login
traffic and other accounts. Both budgets count successful attempts. A busy
administrator may need to wait; this is throttling, not an Internet-scale abuse
defense. Trusted proxy configuration affects client address attribution.

New and changed passwords are screened offline against Django's bundled 19,640-entry
common-password list, repeated common passwords, and single-character repetition.
Passwords never leave this installation for screening. Existing passwords continue
to work. This is not a comprehensive breached-password check or ASVS certification.
Application access logs omit query strings, including encoded QR redirect targets;
operators must apply equivalent protection to reverse-proxy logs.

Account/sharing events retain at most 1,000 entries and show the latest 30 to
Admins, displaying readable actions, current actor usernames, and target account
names or game/resource titles alongside IDs. Missing targets retain their IDs;
local setup/recovery is labeled Local operator; browser owner setup identifies
the newly created account. Names reflect current records,
not historical snapshots. This is not comprehensive content auditing. App access logs redact
sharing tokens; operators must also redact proxy logs and protect backups.
These security events remain separate from the general Activity History page,
which points administrators to User Accounts for authentication and account
changes.
Authentication-related responses disable browser caching, but downloaded copies
are outside server control. Perform the planned ASVS-focused, maintainer-led
security review before a major release; this feature is not ASVS certification.
