# Cloudflare Mesh

T3 Code works over a [Cloudflare Mesh](https://developers.cloudflare.com/mesh/) private network. Use a machine's Mesh IPv4 address wherever you would use a LAN or Tailscale address. Both machines need Cloudflare One Client (formerly WARP) connected to the same mesh.

## Connect

- **SSH (desktop app)**: Open **Settings → Environments → Add environment → SSH** and enter `user@<mesh-ip>`, or an alias from `~/.ssh/config` that points at the Mesh IP. SSH is all the host has to offer, so this also works on virtual machines without opening anything else.
- **Direct**: On the host, run `t3 up --lan`, then `t3 pair`. On the other device, open **Settings → Environments** and add the environment, or choose **Add route** if you already have it. Enter `http://<mesh-ip>:<port>` as the host (without `http://`, T3 Code tries HTTPS) and the token from `t3 pair` as the pairing code. `t3 pair` prints the host's LAN address when it has one, so replace that address with the Mesh IP and keep the port.
- **T3 Connect**: With T3 Connect on, your signed-in desktop and mobile apps find the host's Mesh address by themselves when they are on the mesh too. [Linux virtual machines](#linux-and-cloud-virtual-machines) are the exception.

T3 Code labels these routes **VPN**. The host recognizes its own Mesh address, so a custom device IP subnet needs no setting. If a `10.x` Mesh address shows as **LAN**, update T3 Code on the host and on this device.

A device paired over a **VPN** route does not send that sign-in to the host's plain-HTTP LAN addresses. To use the LAN as well, pair once over the LAN or use T3 Connect.

## Linux and cloud virtual machines

T3 Connect does not open T3 Code on the Cloudflare adapter of a Linux virtual machine, whether it runs in a cloud or at home. It opens only Tailscale there, and everything else goes through T3 Connect. SSH environments are not affected.

If you want a direct Mesh route to a virtual machine, turn it on yourself in one of these ways:

- **Every private network**: Run `t3 up --lan`. T3 Code then answers on all of the machine's private addresses, including the Mesh one, and refuses public ones. On a cloud VM that includes the provider's private network, which other customers may share, so limit T3 Code's port to the `CloudflareWARP` interface in the VM's firewall. To undo this, run `t3 up --no-lan`.
- **Only the mesh**: Add `T3CODE_HOST=<mesh-ip>` to [`service.env`](./background-service.md#configure-the-service-environment) and run `t3 service restart`. T3 Code then answers on that address only. T3 Connect's tunnel can't reach it any more, and T3 Code can't start until Cloudflare One Client is connected. To undo this, remove the line and restart.

Then run `t3 pair` on the VM and add the Mesh address as a **Direct** route, as above. After `t3 up --lan`, a cloud VM does not announce its Mesh address to your devices, so enter it by hand there.

These connections use plain HTTP inside the mesh. Anyone your Cloudflare policies let reach the port can try to pair, so treat pairing codes as passwords.

## Hosting on Windows

Windows Firewall blocks inbound connections from the Mesh range until you allow them. In PowerShell as administrator, with your own Mesh range and port:

```powershell
New-NetFirewallRule -DisplayName "T3 Code over Cloudflare Mesh" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3773 -RemoteAddress 100.96.0.0/12
```

## When the mesh drops

Cloudflare One Client can take a while to reconnect, for example after a long sleep. If the environment's **Details** say that Cloudflare One Client on this device is not connected, or that this device blocked the connection, nothing needs fixing on the host. T3 Code keeps trying and reconnects when the client is back.

If it does not come back, see [Troubleshooting](#troubleshooting).

## Running T3 Connect on the same machine

T3 Connect and Cloudflare Mesh are separate connections, and both can be on. T3 Connect's tunnel (`cloudflared`) needs `region1.v2.argotunnel.com` and `region2.v2.argotunnel.com` on TCP and UDP port 7844. If `t3 connect status` says that port is blocked or can't be reached while Cloudflare One Client is on, exclude those two hosts in your device profile's [Split Tunnels](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/configure/route-traffic/split-tunnels/).

The tunnel's log may repeat this warning every few minutes while Cloudflare One Client is on:

```text
Failed to refresh DNS local resolver ... lookup region1.v2.argotunnel.com: i/o timeout
```

It is harmless by itself. T3 Connect does not depend on that lookup once the tunnel is up. If `t3 connect status` says other devices can reach this machine, ignore it.

## With Tailscale or another VPN

Cloudflare [advises against](https://developers.cloudflare.com/mesh/best-practices/) running a second VPN client on the same machine. If you do, give the mesh a device IP subnet outside `100.64.0.0/10`, because Tailscale uses that whole range and Mesh's default addresses are inside it.

## Troubleshooting

Work through these on the device that can't connect. Replace `10.88.99.2` with the host's Mesh IP.

1. **Is the client connected?** This should print `Status update: Connected`:

   ```sh
   warp-cli status
   ```

   If it stays on Connecting, run `warp-cli disconnect`, then `warp-cli connect`.

2. **Is the client current?** Recent versions fix reconnect problems after sleep on Windows. Compare with [Cloudflare's changelog](https://developers.cloudflare.com/changelog/product/cloudflare-one-client/):

   ```sh
   warp-cli --version
   ```

3. **Does traffic to the host use the mesh?** The answer should name the `CloudflareWARP` adapter. If it names Wi-Fi or Ethernet, your device profile's Split Tunnels leave the Mesh range out.

   ```powershell
   # Windows
   Find-NetRoute -RemoteIPAddress 10.88.99.2 | Select-Object InterfaceAlias,IPAddress,NextHop,DestinationPrefix
   ```

   ```sh
   # Linux
   ip route get 10.88.99.2
   ```

4. **Does SSH reach the host?** Run this for an SSH environment:

   ```sh
   ssh -o BatchMode=yes -o ConnectTimeout=5 user@10.88.99.2 exit
   ```

   - `connect to host ... Permission denied`: this device refused the connection before it left, usually while Cloudflare One Client is reconnecting. Your SSH key is not the problem.
   - `Permission denied (publickey)`: the host answered and refused your SSH key or sign-in.
   - `Connection timed out`: the mesh is off on one side, or the host is asleep.
   - `Connection refused`: the host is up, but its SSH server is not running.

5. **Does the connection come and go?** On Windows, watch both sides for two minutes. If the port fails whenever the status is not Connected, the problem is in Cloudflare One Client, not in T3 Code:

   ```powershell
   1..60 | ForEach-Object { "{0:HH:mm:ss} {1} tcp22={2}" -f (Get-Date), ((warp-cli status) -join ' '), (Test-NetConnection 10.88.99.2 -Port 22 -WarningAction SilentlyContinue).TcpTestSucceeded; Start-Sleep 2 }
   ```

6. **Does T3 Code see the adapter?** Run this on the host if its Mesh route shows as **LAN** or is missing. It lists the addresses T3 Code can offer. The Mesh IP should be on `CloudflareWARP`, or on a `utun` adapter on macOS:

   ```sh
   node -e 'for(const[n,a]of Object.entries(require("os").networkInterfaces()))for(const e of a)if(e.family==="IPv4")console.log(n,e.address,e.mac)'
   ```

   On Windows PowerShell, swap the quotes: use `"` around the script and `'` inside it.

If the mesh itself is at fault, continue with [Cloudflare's Mesh troubleshooting](https://developers.cloudflare.com/mesh/troubleshooting/).
