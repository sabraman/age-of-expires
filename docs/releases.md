# Testing and releases

Pull requests and pushes to `main` or `master` run lint, TypeScript, Concave checks and the Bun suite. GitHub Actions starts the Compose stack with a fresh database and a temporary setup key. Chromium initializes the app, creates a location, reloads it, signs out and tries both a wrong and a correct password.

## Run the browser test locally

Use an unused port 3000 and a disposable Compose project. The script sets a random password and writes test inventory. The following commands run in a fresh checkout with no local credentials. The last command removes only the test project's containers and volumes.

```sh
bun install --frozen-lockfile
bunx playwright install chromium
export APP_SETUP_KEY=$(openssl rand -hex 32)
export COMPOSE_PROJECT_NAME=age-of-expires-test-$(openssl rand -hex 6)
docker compose --env-file /dev/null up --build --wait
SMOKE_SETUP_KEY="$APP_SETUP_KEY" bun scripts/compose-smoke.ts
docker compose --env-file /dev/null down --volumes
unset APP_SETUP_KEY COMPOSE_PROJECT_NAME
```

## Cut a release

Review the changelog and tag the intended commit with a version such as `v0.1.0`. Pushing the tag runs the same checks and creates a draft GitHub Release with a source ZIP and SHA-256 checksum. Check the notes and archive before publishing. Restrict who can push version tags in repository settings.

The workflow has no production credentials. Deploy a reviewed tag using the [hosting guide](self-hosting.md). Back up the database before upgrading. For rollback, restore the matching database backup and previous tag together.
