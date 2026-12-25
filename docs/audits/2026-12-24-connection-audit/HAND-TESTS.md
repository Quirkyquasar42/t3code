# Hand tests

> Host names, users and addresses here are neutral examples (`mesh-host`, `devuser`, `10.88.99.x`). Substitute your own.

None of these has been run. The code was built and tested on Linux only.

Tests 1 to 5 cover the incident. Do those first, and stop there if short of time. The rest is grouped by what you need for it.

**Before you start**

- Tests 2 to 4 need T3² installed on the laptop, with the three SSH environments added. Follow the [build runbook](../../operations/t3sq-side-by-side-build.md). Test 5 checks the install itself, so do its steps 1 to 4 while you install.
- Quit the official app during tests 2 to 4, so only T3² uses the hosts.
- `10.88.99.2` is the first SSH host. "PowerShell" means PowerShell on the Windows laptop.
- Note the result next to each test: pass, fail, or what you saw instead.

## The incident scenario

### 1. T3 Code can recognise the mesh adapter

With the mesh connected, in PowerShell:

```powershell
warp-cli --version; warp-cli status; where.exe warp-cli
Get-NetAdapter -IncludeHidden | Where-Object InterfaceDescription -like '*Cloudflare*' | Format-List Name,InterfaceDescription,Status,MacAddress,ifIndex
Get-NetIPAddress -AddressFamily IPv4 | Sort-Object ifIndex | Format-Table ifIndex,InterfaceAlias,IPAddress,PrefixLength
Find-NetRoute -RemoteIPAddress 10.88.99.2 | Select-Object InterfaceAlias,IPAddress,NextHop,DestinationPrefix
node -e "for(const[n,a]of Object.entries(require('os').networkInterfaces()))for(const e of a)if(e.family==='IPv4')console.log(n,'|',e.address,'|',e.cidr,'|',e.mac)"
```

On a Linux host:

```sh
warp-cli --version; warp-cli status; ip -4 -o addr show CloudflareWARP; ip route get 10.88.99.9
node -e 'for(const[n,a]of Object.entries(require("os").networkInterfaces()))for(const e of a)if(e.family==="IPv4")console.log(n,"|",e.address,"|",e.cidr,"|",e.mac)'
```

**Expected:** the `node` line for the mesh address starts with `CloudflareWARP`, or ends with `00:00:00:00:00:00`. One of the two is enough. If neither is true, recognition fails on that machine. Compare the client version with Cloudflare's changelog: 2026.9.4083.0 was current on 2026-12-24, and older ones have the sleep bugs.

### 2. Sleep and wake

1. Connect all three environments in T3².
2. Sleep the laptop for an hour, then wake it. Do not click anything.
3. While the mesh is still reconnecting, open **Details** on one environment.

**Expected:** no password prompt. While the mesh is down, Details say "Cloudflare One Client on this device is not connected". Once the mesh is back, all three reconnect without a click, within about 35 s. If the mesh flaps, the waits grow (a quarter second, then 2 to 4 s, 4 to 8 s, 8 to 16 s), and a Windows clock correction does not reset them. While the laptop refuses the connection, waits stay at 30 s or less.

### 3. "Retry now" during a reconnect

1. In PowerShell: `warp-cli disconnect`
2. Press **Retry now** 20 times quickly on one SSH environment.
3. In PowerShell: `warp-cli connect`
4. As soon as an environment shows connecting again, press **Retry now** a few more times.

**Expected:** the desktop log shows one SSH setup per host at a time, and no run of queued launches after the mesh returns. The environment connects on the first setup that succeeds. The extra presses do not restart it.

### 4. The message when this laptop refuses the connection

1. In PowerShell, see what `ssh` itself says with the mesh off, then turn it back on:

   ```powershell
   warp-cli disconnect
   ssh -o BatchMode=yes -o ConnectTimeout=5 devuser@10.88.99.2 exit; "exit=$LASTEXITCODE"; warp-cli status
   warp-cli connect
   ```

2. With the environments connected in T3², run `warp-cli disconnect` again and wait about a minute. Open **Details** on each environment.
3. Run `warp-cli connect`.
4. After a long sleep, log both sides for two minutes:

   ```powershell
   1..60 | ForEach-Object { "{0:HH:mm:ss} {1} tcp22={2}" -f (Get-Date), ((warp-cli status) -join ' '), (Test-NetConnection 10.88.99.2 -Port 22 -WarningAction SilentlyContinue).TcpTestSucceeded; Start-Sleep 2 }
   ```

**Expected:**

- Step 1: `exit=255`, with a timeout. `Permission denied` should appear only while the client is reconnecting. That is an assumption, so note the exact text.
- Step 2: "Cloudflare One Client on this device is not connected" with three steps, no password prompt, and no `[ssh_connect:...]` or `Error invoking remote method` text. The desktop log has `ssh.environment.connect.failed` with the right `kind` and `cloudflareOne`.
- Step 3: all three are back within about 35 s without a click.
- Step 4: the port fails only while the status is not Connected. If so, the fault is in the Cloudflare client.

### 5. T3² beside the official app

1. Update the official app to 0.1.17 and connect it once to each SSH host.
2. Build T3² with the runbook. Run `release\T3sq-0.1.17-x64.exe`.
3. Look at Installed apps and the taskbar with both apps open.
4. Before adding anything in T3², look at **Settings → Environments** and at `%USERPROFILE%\.t3sq\userdata`.
5. Open a `t3code://` link after T3² has run.
6. Open the update settings in T3².
7. Connect each SSH host in T3², then in the official app.
8. When you no longer need T3², uninstall it and open the official app.

**Expected:** the build finishes, and the `²` in the name does not break the installer. There are two entries and two taskbar groups. The new folder exists, and T3² starts with no saved environments. If your environments are already there, quit T3² and stop. The link opens the official app. Updates show as off. Every host works in both apps. After the uninstall the official app still works.

## Mesh and network changes

### 6. The network signal fires once

1. In T3², open the DevTools console and run:

   ```js
   window.desktopBridge.onNetworkChanged(() => console.log("net", new Date().toISOString()));
   ```

2. Run `warp-cli disconnect`, wait 15 s, run `warp-cli connect`. Check the address with `Get-NetIPAddress`.
3. Leave the app idle for 5 minutes.
4. Turn the mesh off and on 4 times in one minute.
5. Sleep for 10 minutes or more with the mesh connected, then wake.

**Expected:** step 2 prints one line within about 6 s of the address returning. No line means the adapter kept its address. Step 3 prints nothing. Step 4 prints at most one line per 30 s. For step 5, note whether a line follows the wake.

### 7. A long wait ends when the mesh returns

Run `warp-cli disconnect`, wait at least 5 minutes, then run `warp-cli connect`.

**Expected:** the SSH environments try again within about 6 s without a click. If the adapter kept its address (test 6), up to 30 s.

### 8. `warp-cli` from the desktop app

1. Run `warp-cli status` when connected, connecting, disconnected by hand, and with the service stopped.
2. Right after a wake, run `Measure-Command { warp-cli status }`.
3. If `where.exe warp-cli` finds nothing, check that `%ProgramFiles%\Cloudflare\Cloudflare WARP\warp-cli.exe` exists.

**Expected:** the line always starts with `Status update:`. It takes under 1.5 s; above that, T3 Code falls back to the general message. No console window flashes while T3² runs.

### 9. The jump host (`vm01` through 10.88.99.5)

1. With the mesh down, let `vm01` fail and read the desktop log.
2. Connect it, cut the connection to the jump host, and time how long `ssh` takes to exit.
3. Set `ConnectTimeout` and `ServerAliveInterval` for the jump host in `~/.ssh/config`, and repeat step 2.

**Expected:** the log line names 10.88.99.5. Without the settings, a dead session ends after about 45 s. Note whether the settings shorten it.

### 10. Pairing addresses

1. With Wi-Fi and the mesh up and network access on, open **Settings → Connections**.
2. Open the "VPN IP" link on another mesh device.
3. Run this branch's `t3 serve --lan` on Windows. T3² installs its command as `t3sq`.

**Expected:** "Local network" shows the Wi-Fi address and "VPN IP" shows `http://10.88.99.x:<port>`. The link opens on the other device. The command prints the Wi-Fi address.

### 11. Cloudflare client off on purpose

Turn the client off, then connect to an SSH host that is not on the mesh and is down.

**Expected with today's code:** Details blame the Cloudflare client, which is wrong for this host. This is decision 5 in [README.md](./README.md). Note how much it bothers you.

### 12. The commands in the mesh guide

Run every command in the Troubleshooting list and the firewall rule in [cloudflare-mesh.md](../../user/cloudflare-mesh.md) on Windows.

**Expected:** each one runs and answers as the page says. The firewall rule was written from knowledge and never run.

## SSH environments

### 13. "Retry now" on a busy, connected environment

Press **Retry now** while an environment is connected over the mesh and busy.

**Expected:** it stays connected.

### 14. Quit while connecting

Quit T3² while an environment is connecting. Look in Task Manager.

**Expected:** no `ssh.exe` with `-N -L` is left.

### 15. Remove and add again

Remove an SSH environment while it is connecting, then add it again.

**Expected:** it connects.

### 16. The add form with the mesh off

Add an environment over SSH with the mesh off.

**Expected:** the form shows `ssh`'s own sentence, without markers in square brackets.

### 17. A host that uses a password

1. Connect with a wrong key, then enter the right password.
2. Cancel a prompt. Separately, let one expire (3 minutes).
3. Press **Retry now** once.
4. Turn the mesh off and on.

**Expected:** step 1 gives one prompt, then connects. In step 2 no prompt reopens by itself while the network is steady. Step 3 opens one. For step 4, note whether the prompt comes back: today's code allows it (decision 4 in the README).

### 18. A 0.1.17 host that is still starting

Restart the T3 server on a 0.1.17 host and connect while it starts.

**Expected:** T3² waits and connects, with no "runs on USAGE" message.

### 19. SSH config: `GatewayPorts yes`

Put `GatewayPorts yes` under the host's alias, connect, and run `netstat -ano`.

**Expected:** the tunnel port listens on `127.0.0.1` or `[::1]`, not `0.0.0.0`.

### 20. SSH config: `LocalForward` on a busy port

Put a `LocalForward` with a port already in use under the alias, and connect.

**Expected with today's code:** the tunnel exits with a forwarding error on every retry. This is B8, still open.

### 21. Update a remote server

Update one remote server from Settings, and run "Update everything".

**Expected:** one reconnect per restart, and no extra connection right after the server returns.

### 22. Does elapsed time include sleep?

After a sleep, read `connection.connected_ms` on the `EnvironmentSupervisor.connectionLost` trace.

**Expected:** not known. Note whether the number includes the time asleep.

## Messages

### 23. A message with a lost reply

Send a message, cut the mesh within a second, and restore it after a minute.

**Expected:** the message stays in the thread, the composer stays empty, and exactly one run starts.

## Needs this branch's server on a host

Hosts used by T3² run the official 0.1.17 server, so these need the host-side build described in the runbook. **That upgrades the host's database and cannot be undone.** Back up `~/.t3` first.

### 24. The host reports its mesh address

Run `t3 serve --host 0.0.0.0` on the first Linux host and read `directEndpoints` in the server config. The source files give no command for reading it.

**Expected:** the mesh address is listed with `"vpn": true`. In Settings, on desktop, web and mobile, the route reads VPN.

### 25. Mixed versions

1. Connect the official 0.1.17 app to that host.
2. Open a build of this branch, then go back to the official app.

**Expected:** the mesh route works in 0.1.17 and shows as LAN. The saved environments are all still there. T3² keeps its own profile, so step 2 only tests something with a build made without `--flavor`.

## Needs T3 Connect

T3 Connect is not available in T3², because local builds have no service keys. These need a build of this branch that has them. The source files do not say how to make one.

### 26. Wrong clock on the host

1. With T3 Connect linked, turn off automatic time, set the clock 5 minutes ahead, and restart T3 Code.
2. Run `t3 connect status`.
3. Set the clock back.

**Expected:** the server log says "T3 Connect refused a request because this machine's clock disagrees with the relay's". The status does not say revoked. It recovers within about 5 minutes without a restart. If the log line never comes and the link shows as revoked, the relay sends no `Date` header.

### 27. Wrong clock on the client

With a T3 Connect environment, set the clock 10 minutes off, wait for "Reconnecting" with the clock hint, then correct it.

**Expected:** it reconnects without "Retry now".

### 28. Long sleep with a slow network

Sleep for more than 10 minutes with T3 Connect on, and let the network return slowly.

**Expected:** `cloudflared` is not restarted in the first 2 minutes if it reconnects by itself. **Settings → Sharing & access** is right within about 40 s. If the log shows `Unauthorized: Tunnel not found`, "T3 Connect managed tunnel recovered" follows shortly, not 2 to 5 minutes later.

### 29. The harmless DNS warning

With the Cloudflare client on, watch `relay-client.ndjson` for 10 minutes.

**Expected:** every 5 minutes, "Relay client background lookup failed; this does not affect the tunnel" at Info. No restart follows.

### 30. A link that really is revoked

Unlink the environment from the app, then restart the host with a correct clock.

**Expected:** the host reports the link as revoked at once.

## Needs a build with updates on

Updates are always off in T3².

### 31. Update check after a wake without network

Sleep the laptop, and wake it with the network off for about 5 minutes.

**Expected:** a check succeeds at the first retry after the network returns, at about 2, 6, 14 or 30 minutes after the wake.

### 32. Update download cut by sleep

On a machine that is always on and not on a metered network, interrupt a background update download with sleep or a network change.

**Expected:** a later check or wake downloads it again. The download starts from zero.
