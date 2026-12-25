# T3² side-by-side Windows build

T3² is a build of this repository that installs next to the official Windows app and shares no app data with it. Use it to run a fork branch while the official app stays installed as the way back.

`--flavor t3sq` (or `T3CODE_DESKTOP_FLAVOR=t3sq`) selects it. Without the flag, the build is the official one. The flavor supports Windows only.

|                    | Official app                          | T3²                                         |
| ------------------ | ------------------------------------- | ------------------------------------------- |
| Name in Windows    | T3 Code (Beta)                        | T3²                                         |
| App ID             | `com.t3tools.t3code`                  | `local.t3sq.desktop`                        |
| Install folder     | `%LOCALAPPDATA%\Programs\t3code`      | `%LOCALAPPDATA%\Programs\t3sq`              |
| Executable         | `T3 Code (Beta).exe`                  | `t3sq.exe`                                  |
| T3 home (database) | `%USERPROFILE%\.t3`                   | `%USERPROFILE%\.t3sq`                       |
| Browser profile    | `%APPDATA%\t3code-v2`                 | `%APPDATA%\t3sq`                            |
| CLI launcher       | `t3` (`%USERPROFILE%\.t3\bin\t3.cmd`) | `t3sq` (`%USERPROFILE%\.t3sq\bin\t3sq.cmd`) |
| Local server port  | first free from 3773                  | first free from 4773                        |
| Updates            | automatic                             | never                                       |
| `t3code://` links  | opens them                            | leaves them to the official app             |
| WSL server         | available                             | off                                         |

T3² ignores `T3CODE_HOME`, because that variable names the official app's home. Text inside the app still says "T3 Code" in many places. The blueprint icon and the window title tell the two apart.

## Prerequisites

- Git for Windows.
- Node 26.15.1 and pnpm 12.26.0.
- Rust, Python 3 and Visual Studio Build Tools, as listed in [Windows installer prerequisites](./00_development.md#windows-installer-prerequisites). In the Visual Studio installer, select **Desktop development with C++**, and under **Individual components** a Windows SDK and the **Spectre-mitigated libs** for x64.

Clone into a plain local folder. A folder that Google Drive or OneDrive syncs can lock files during the build, so pause syncing first if you must use one.

## Build

In PowerShell, replace `<owner>` with the account that holds the fork:

```powershell
git clone -c core.longpaths=true https://github.com/<owner>/t3code.git C:\src\t3code
cd C:\src\t3code
git switch claude/connection-audit

node --version    # v26.15.1
pnpm --version    # 12.26.0
rustup target add x86_64-pc-windows-msvc
pnpm install --frozen-lockfile
```

If you already have a clone, run `git fetch` and `git pull` on the branch instead of `git clone`.

Check that the version this branch reports is a published release. [SSH hosts](#ssh-hosts) download that release. The last command must print `200`:

```powershell
$version = (Get-Content apps/server/package.json -Raw | ConvertFrom-Json).version
$version
(Invoke-WebRequest -UseBasicParsing -Method Head "https://github.com/pingdotgg/t3code/releases/download/v$version/SHA256SUMS").StatusCode
```

Build the installer. `pnpm exec` puts the repository's `vp` tool on `PATH` for the build:

```powershell
pnpm exec node scripts/build-desktop-artifact.ts --platform win --target nsis --arch x64 --flavor t3sq --verbose
```

The result is `release\T3sq-<version>-x64.exe`, for example `release\T3sq-0.1.17-x64.exe`.

Do not pass `--skip-build` after building the official app from the same clone. The build stops if the existing bundle belongs to the other app.

## Install

1. Update the official app to the version that T3² reports, and connect it to each SSH host once. See [SSH hosts](#ssh-hosts) for the reason.
2. Run `release\T3sq-<version>-x64.exe`. It installs for your Windows account only, needs no administrator rights, and opens T3². The installer is not signed, so Windows SmartScreen may ask you to confirm.
3. Before you add anything, check **Settings → Environments** in T3². The list starts without your saved environments. If they are already there, quit T3² and stop: it is using the official app's data.

Both apps can run at the same time. To install a newer build of T3², run its installer over the old one. Its data stays in `%USERPROFILE%\.t3sq`.

## Bring environments across

**SSH environments.** Add each host again in T3². Hosts in `%USERPROFILE%\.ssh\config` are offered by name, and both apps use the same SSH keys. T3² pairs over SSH by itself, so there is no pairing link to copy. Threads on a host live on that host and appear once it is connected.

**Optional files.** With both apps closed, you can copy these from `%USERPROFILE%\.t3\userdata` to `%USERPROFILE%\.t3sq\userdata`:

- `keybindings.json`
- `client-settings.json`

**Pair again.** Environments added with a pairing link need a new link from that server. Phones and browsers paired with this laptop's official app stay paired with the official app only.

**T3 Connect.** Sign-in needs service keys that this repository does not contain, so a local build does not offer it. Even with those keys, browser sign-in cannot return to T3², because the `t3code://` link that ends it opens the official app. Keep using T3 Connect in the official app.

**Never copy or share:**

- The whole `.t3` folder, or a link from `.t3sq` to `.t3`. Two apps on one database can corrupt it, and T3² upgrades its database to a format that the official app refuses to open.
- `statev2.sqlite`. Even a copy keeps the paths of the official app's worktrees and its scheduled tasks, so T3² could clean up those worktrees or run the tasks a second time.
- `ssh-launcher-id`. It tells SSH hosts which app owns a running server. With a shared ID, T3² can stop and replace a server that the official app is using.
- `environment-id`, `secrets`, `clerk` and `connection-catalog.json`. These are this install's identity and sign-ins.

## SSH hosts

T3² reports the same version as the official release that the branch is based on. When it has to start a server on a host, it downloads that official release from `pingdotgg/t3code`, exactly as the official app does. No other server or hosting is needed.

What follows from that:

- **Fixes in this branch that run on the host are not active there.** Only the T3² app and its local server on the laptop come from the branch.
- **Both apps share one server per host.** The host keeps one server and one database in `~/.t3`. Whichever app connects first starts the server, and the other app joins it. T3² does not stop or replace a server that the official app started while that server is running.
- **Keep both apps on the same version.** A newer server upgrades the host's database, and an older server then refuses to start on it. If the official app updates first, rebuild T3² from a branch that includes that release. Until then, connect the official app first after a host restarts.
- **Do not build T3² with a nightly version** unless you accept a one-way upgrade. The nightlies of 2026-12-24 carry database migrations up to 182, and 0.1.17 stops at 164. A host that has run such a nightly cannot go back to 0.1.17.

If the version does not exist as a release, the host reports `Could not download t3 <version> from …` and the connection fails. A server already running on the host keeps running.

### Run this branch's server on the hosts

This is the alternative when you need host-side fixes. It needs your own release files, and the host's database upgrade cannot be undone.

1. Choose a version above the official one that no release uses, for example `0.1.18-t3sq.1`. A version such as `0.1.17-t3sq.1` sorts below 0.1.17, so hosts would keep the official server.
2. On Linux, build the server archive for that version with [`scripts/build-cli-archive.ts`](../../scripts/build-cli-archive.ts). The CLI jobs in `.github/workflows/release.yml` show the full sequence.
3. Publish `t3-<version>-linux-x64.tar.gz` and a `SHA256SUMS` file at `<base URL>/v<version>/`. A GitHub release in the fork has this layout under `https://github.com/<owner>/t3code/releases/download`.
4. Back up `~/.t3` on each host while its T3 server is stopped.
5. Build T3² with `--build-version <version>`.
6. Start T3² with `T3CODE_RELEASE_BASE_URL` set for that process only. Set for the whole account, it would redirect the official app too:

   ```powershell
   $env:T3CODE_RELEASE_BASE_URL = "https://github.com/<owner>/t3code/releases/download"
   & "$env:LOCALAPPDATA\Programs\t3sq\t3sq.exe"
   ```

## Limits while both are installed

- Do not run `t3sq service install`. Windows allows one T3 Code background service per account, so it would replace the official app's.
- In a terminal inside T3², `t3` still runs the official CLI. Use `t3sq`.
- Both apps ask Windows for the same global shortcuts. The app that starts second does not get them.
- If you turn on Tailscale Serve in both, give them different ports.
- Links that a browser hands back to the app, such as `t3code://` pairing links, open the official app. Paste a pairing link into T3² instead.

## Roll back

1. Quit T3².
2. Open **Windows Settings → Apps → Installed apps**, find **T3²** and uninstall it.
3. Open the official app. Its program, database, settings and pairings were not changed.

The uninstaller keeps T3²'s data. When you no longer need it, delete `%USERPROFILE%\.t3sq` and `%APPDATA%\t3sq`, and remove `%USERPROFILE%\.t3sq\bin` from your user `Path` variable. Check each path before you delete it: the official app's folders are `.t3` and `t3code-v2`.

SSH hosts need no change if you stayed on the official version. If T3² started the server that is running on a host, the official app joins it.

## Names and distribution

This build is for your own computers. "T3" and the icons are trademarks of T3 Tools, Inc., and the MIT license does not cover them. Before you give the installer to anyone else, read [TRADEMARK.md](../../TRADEMARK.md): a distributed fork needs its own name and icons and must say clearly that it is unofficial.
