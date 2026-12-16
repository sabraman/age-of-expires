# Contributing to Age of Expires

Reports and pull requests in English or Russian are welcome. For sensitive reports, follow [SECURITY.md](SECURITY.md).

Start with the [local development setup](README.md#development). Use synthetic data for tests and screenshots. Keep credentials, invoices, database files and customer information out of commits and issue reports.

Run these checks before opening a pull request.

```sh
bun run lint
bun run typecheck
bun run backend:check
bun test
VITE_CONVEX_URL=http://127.0.0.1:3210 bun run build
```

After changing backend function signatures, run `bun run backend:codegen` and include the generated changes. For UI changes, describe how to reproduce the behavior on a phone or desktop and include a screenshot if useful.

The [release guide](docs/releases.md) covers the isolated browser test.

## Sample inventory

Run `bun scripts/demo.ts` to generate `data/Поступления.zip` with seven synthetic products. On an empty test instance create a location named `E2E Север`, open it and choose **Загрузить накладную**. Select the ZIP, enter expiry dates, and confirm the receipt. This writes inventory to the selected location.
