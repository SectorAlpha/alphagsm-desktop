# Frontend dependency review

Checked on 2026-12-05 against the npm advisory registry. This review covers the
frontend and its build/test dependencies. Native Cargo dependencies are reviewed
separately.

## Verified update

| Package | Locked version | Purpose |
| --- | --- | --- |
| `react-router-dom` / `react-router` | 7.18.7 | Application routing |
| `vite` | 6.4.6 | Frontend build and development server |
| `vitest` | 4.1.12 | Unit and component tests |
| `cross-spawn` | 7.1.2 | Transitive development-tool process launching |

The update was first tested in an isolated source copy using Node 20.18.1:
392 frontend tests passed and the production build passed, without application
source changes. The adopted project dependencies pass all **443** current
frontend tests and the production build.
Vitest 4 uses `--maxWorkers=1`; the former `--minWorkers` option was removed from CI.

The routing update addresses the upstream
[untrusted navigation-path advisory](https://github.com/remix-run/react-router/security/advisories/GHSA-wrjc-x8rr-h8h6)
and subsequent fixes. The test-tool update removes the old Vitest/tinypool
critical entries. The compatible cross-spawn update addresses its
[Windows command-handling advisories](https://github.com/moxystudio/node-cross-spawn/security/advisories/GHSA-w3gc-668g-rf8f).

## Remaining advisory scope

`npm audit --omit=dev` reports **zero advisories**. The full dependency tree
reports **28 affected development-package entries: 20 high, 7 moderate and 1 low,
with zero critical entries**. Advisory counts can change as upstream reports
are published.

Remaining entries are in the WebdriverIO/browser-download and archive stack,
jsdom's networking dependencies, Babel/PostCSS, and associated matching and URL
parsers. They require continued maintenance and are not suppressed. The desktop
loads compiled frontend assets; Vite, Vitest and WebdriverIO run during
development and CI.

Reproduce the checks with:

```sh
npm ci
npm test -- --maxWorkers=1
npm run build
npm audit --omit=dev
npm audit
```

Passing frontend checks establishes neither native Cargo advisory status nor a
successful installed-app or game-client test on every operating system.

## Native dependencies

The native lockfile now uses `zip` 9.0.5, `quinn-proto` 0.11.15, `rustls`
0.23.46, `rustls-webpki` 0.103.17, `serde_with` 3.21.0 and `cookie` 0.18.3.
The current serial native suite passes 248 tests; the separately invoked real
private-runtime installer test also passes.

A known Linux renderer dependency remains: `glib` 0.18.5 through the
GTK/WebKitGTK stack is affected by
[RUSTSEC-2024-0429 / GHSA-wrw7-89jp-8q8g](https://github.com/advisories/GHSA-wrw7-89jp-8q8g).
Its string-variant iterator can cause undefined behavior and crashes. No direct
application use of `VariantStrIter` was found; transitive reachability has not
been established. The Windows dependency tree does not contain `glib`.
Addressing the Linux copy requires a compatible GTK/WebKitGTK/Tauri stack
update; adding a newer direct dependency would retain the affected transitive
copy. This advisory is not suppressed or counted as resolved.

## Desktop updater dependency alignment (2026-12-20)

The signed desktop updater uses `tauri-plugin-updater` 2.14.1 and locked native
Tauri 2.12.7. The frontend SDK is 2.12.5 and the build CLI is 2.12.6, keeping the
required Tauri minor versions aligned without disabling the build's version
check. The updater is called through narrow native commands rather than broad
webview permissions.

The updated frontend passes 553 tests and its production build. The native suite
passes 308 tests; its isolated mutation-blocking child probe runs through a
parent test. Production npm dependencies still report zero advisories. The full
development tree reports 33 entries (20 high, 12 moderate, 1 low); these remain
separate from the shipped frontend dependency set. This update does not claim
to resolve the existing Linux renderer advisory described above.
