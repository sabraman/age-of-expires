# Self-hosting Age of Expires

This setup is for one trusted team. Everyone who knows the shared password can view and change the entire inventory. The app caches inventory and queued edits in the browser for offline use. Use trusted devices and separate browser profiles. Changing the password does not erase existing offline copies.

## Start locally

Follow the [first-run instructions](../README.md#run-locally-with-docker-compose). Keep the setup key private. The server requires at least 32 characters and accepts the key only until the first password is set. Changing the key afterward cannot reset a password. There is no email recovery.

Only Caddy publishes a port. It forwards Convex requests to the backend and other requests to the web server. The backend checks the session and stores inventory, account data and signing keys in the SQLite volume. Use `docker compose ps` to check the services and `docker compose logs --tail=80` for startup errors.

## Optional integrations

Leave credentials empty for standalone use. To enable server-side integrations, edit `.env` and run `docker compose up -d`.

| Variable | Purpose |
| --- | --- |
| `SABY_TOKEN`, `SABY_SID` | Server-side Saby catalog access. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Telegram bot and digest destination. |
| `NOTIFY_TZ_OFFSET` | Fixed UTC offset in hours for digest dates. Defaults to 3. |

The Docker build derives the frontend's `VITE_CONVEX_URL` from `PUBLIC_ORIGIN`. A separate `VITE_CONVEX_URL` in `.env` is for development outside Docker.

## HTTPS and phones

For remote access, serve the gateway over HTTPS. On the Docker host, point a DNS name to the server and configure an external reverse proxy that preserves the browser's Origin header and WebSocket upgrades. For example, with Caddy running directly on the host, use the following site block in its configuration, replacing the example name with your own.

```caddyfile
inventory.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

Set `PUBLIC_ORIGIN=https://inventory.example.org` in `.env` with your actual hostname and no trailing slash. Run `docker compose up -d --build` after any origin change. Connect from your phone using that HTTPS URL. Plain HTTP on a LAN address can expose credentials and prevent camera access. Restrict access to your team's network or VPN where possible.

### Pair a scanner

Open the HTTPS address on the computer and click «Подключить телефон» in «Сроки». Scan the QR code with the phone. Sign in on the phone with the shared password. The link identifies this tab and location. It expires after two minutes if unused. The QR code in the README is an example.

Each tab accepts one phone and one pending scan at a time. Both devices need a network connection. If either device stops responding for two minutes, pair again. Switching locations or leaving the inventory page ends the connection. To disconnect manually, click «Телефон подключён» and choose «Отключить телефон».

## Back up and restore

First let every device finish syncing. A server backup excludes unsynced edits on client devices. Stop the services before copying the entire database directory, including any SQLite journal files. Use a private backup directory outside the checkout.

```sh
umask 077
mkdir -p "$HOME/age-of-expires-backups"
backup="$HOME/age-of-expires-backups/inventory-$(date +%Y%m%d-%H%M%S).tar.gz"
docker compose stop
docker compose run --rm --no-deps -T backend tar -C /data -czf - . > "$backup"
docker compose up -d
tar -tzf "$backup"
```

Check that the archive includes `./db.sqlite`. Keep a separate protected copy of `.env` and record the application version. Encrypt backups before moving them off the host.

To test a restore, use a fresh checkout of that version on a separate host with an empty volume. Recreate `.env`, set the correct origin, and leave external integrations disabled during testing. Replace the sample archive path below.

```sh
docker compose build
docker compose run --rm --no-deps -T backend tar -C /data -xzf - < /path/to/inventory.tar.gz
docker compose up -d
```

Verify locations and batches from a fresh browser profile before reconnecting other devices. Old offline queues may replay changes after restoration.

## Update or stop

Back up first. Check out the desired release and run `docker compose up -d --build`. Use `docker compose down` to stop and remove the containers while keeping the database. Adding `--volumes` deletes the inventory volume.
