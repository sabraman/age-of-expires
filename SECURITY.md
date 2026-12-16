# Security

Report vulnerabilities privately through the repository's Security tab if available. Otherwise, ask a maintainer for a private channel without disclosing details. Remove credentials, tokens, invoices and customer data from examples.

## Access

Each installation has one shared password. Anyone who signs in can read and modify all locations and use configured integrations. Device IDs in the journal identify devices, not individual employees.

[Convex Auth 2](https://docs.convex.dev/auth/convex-auth) handles passwords and sessions. [Concave](https://docs.concave.dev/build/auth/) lists this integration as alpha. The first setup requires a server-side key and an empty account table. There is no public registration. Clear the setup key after initialization.

The app shell and sign-in endpoints are public. Inventory queries, mutations and actions check the session on the server. Keep internal service ports private. Use HTTPS beyond loopback. Never put secrets into frontend build variables.

## Devices

Sign out through **Настройки → Выйти**. The browser keeps offline inventory and unsynced operations after sign-out. Use a separate browser profile on shared machines. Sync pending operations, sign out and clear site data before handing a device to someone else. A fresh page load needs a network connection to validate the session.

## Integrating with a CRM

Run the app on its own origin behind an HTTPS reverse proxy. Forward WebSocket upgrades and preserve Origin. Linking to a location does not grant access. A CRM session does not automatically sign the user into this app. Never put passwords, setup keys or tokens in links.
