# Age of Expires

[Русский](README.ru.md) · [Self-hosting](docs/self-hosting.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

Use your phone as a barcode scanner and record expiry dates on your computer. Age of Expires runs in a browser and stores each batch on your own server. The interface is in Russian.

![A phone scanned a milk carton. The desktop form shows the product and category from the catalog](docs/screenshots/phone-scanner.png)

## Connect a phone

Use an [HTTPS address both devices can reach](docs/self-hosting.md#https-and-phones). Select a store or warehouse on the computer.

1. Under «Сроки», click [«Подключить телефон»](docs/screenshots/connect-phone.png). The QR code is valid for two minutes.
2. Scan the QR code with your phone, open the link, sign in with the shared password and allow camera access.
3. Scan a barcode or Data Matrix code. Check the expiry date on the computer and click «Добавить» to save. Tap «Следующий товар» on the phone to scan again.

If the desktop form already contains a draft, the incoming code waits. Click «Пропустить код» to discard that scan. Keep the inventory tab open while scanning.

To work without a computer, open «Сканер» on your phone and enter dates and quantities there.

## Working with stock

- **Receiving.** Scan barcodes and Data Matrix codes, or import a Saby invoice. Split stock into batches when expiry dates differ.
- **Shelf checks.** Review expired batches and those due within a week. Write off one item or the whole batch from a phone.
- **Transfers.** Move goods between locations, confirm quantities on arrival and review discrepancies in the journal.
- **Offline use.** Work with cached inventory and sync queued edits after reconnecting.

Excel export and optional Telegram summaries are available. The screenshots use fictional inventory.

<details>
<summary>Mobile screenshots</summary>

| Locations | Shelf check | Movement journal |
|:---:|:---:|:---:|
| ![Locations and stock counts](docs/screenshots/locations.png) | ![Expiring batches and write-off actions](docs/screenshots/shelf-check.png) | ![Receipts, transfers and write-offs](docs/screenshots/journal.png) |

</details>

## Run locally with Docker Compose

In a fresh checkout, generate a one-time setup key and start the services.

```sh
umask 077
cp .env.example .env
openssl rand -hex 32
```

Paste the generated value into `APP_SETUP_KEY` in `.env`. Run `docker compose up -d --build --wait` and open <http://localhost:3000>. Enter the key and choose a shared password of at least 12 characters. Clear the key in `.env` and run `docker compose up -d` again. Subsequent visits require only the password.

[First run](docs/screenshots/setup.png) · [Sign in](docs/screenshots/sign-in.png) · [Mobile sign-in](docs/screenshots/sign-in-mobile.png) · [Inventory on mobile](docs/screenshots/inventory-mobile.png)

Create a location under **Точки**, then open **Сроки** to add stock. You can [generate a sample invoice](CONTRIBUTING.md#sample-inventory).

Everyone with the password can edit the entire inventory. The default installation listens on loopback. Read the [hosting guide](docs/self-hosting.md) before connecting other devices.

## Development

The frontend uses TanStack Start and React. The Convex client connects to [Concave](https://concave.dev) with Node.js, SQLite and [Convex Auth 2](https://docs.concave.dev/build/auth/).

With Node.js 22.13+ and Bun installed, start the backend in a fresh checkout. Use the same setup key procedure as above.

```sh
bun install --frozen-lockfile
bun run backend:dev
```

In another terminal, run `VITE_CONVEX_URL=http://127.0.0.1:3210 bun run dev` and open <https://localhost:3001>. Vite uses a self-signed certificate. Keep development data separate from production.

See [testing and releases](docs/releases.md) for the browser test and release workflow.

## License

Age of Expires application code is available under the [MIT License](LICENSE). Dependencies retain their own licenses. In particular, Concave uses [Concave Functional Source Terms 1.1](https://docs.concave.dev/reference/license/) with restrictions on competing hosted backend services. The backend image includes the license in `node_modules/@concavejs/runtime-node/LICENSE`.

> Concave
> Copyright 2026 Aaron O'Mullan
> Licensed under the Concave Functional Source Terms, Version 1.1
> (Apache 2.0 Change License)
