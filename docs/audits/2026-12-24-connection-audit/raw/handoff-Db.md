# Handoff from Db (nothing here blocks the Db changes)

1. Docs owner, `docs/user/t3-connect-troubleshooting.md` (not edited, not in Db's list): a failed lookup of Cloudflare's tunnel servers now has cause `dns_failed`, which links to "The T3 Connect address does not resolve or answer". That section speaks only of the host's own address. Suggested extra step: "If the host cannot look up Cloudflare's tunnel servers, check its DNS settings and any VPN that handles DNS (Cloudflare One/WARP, Tailscale)."
2. Not done, needs an owner decision (D-5, second half): a host that stays awake but offline for hours still reaches a 30 min wait before a stuck cloudflared is restarted. Only a sleep resets the wait.
