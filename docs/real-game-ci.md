# Optional real TF2 validation

The desktop validation workflow has a manual `real_tf2` input, disabled by
default. Enable it under **Actions → Desktop Validation and Release → Run
workflow** to run `npm run test:desktop:tf2` on the standard Linux x64 runner.
Keep `publish_draft` disabled for validation-only runs.

The test uses the built Debian application and its real bundled runtime. It
downloads the dedicated server anonymously through Valve's SteamCMD, then checks
the GUI installation, declared settings, runtime/query response, lifecycle and
reopening behavior. A passing evidence file is written only after terminal
shutdown and Steam SDK preservation have been verified. Actual player joining
and LAN/public reachability are separate checks.

The final cleanup allows 75 seconds for one Stop request, covering TF2's
existing six 10-second core polls before its forced fallback. The journey's
earlier GUI Stop/restart checks retain their 30-second limits. A cleanup timeout
still fails the run even if a backup command later retires the server. The
`shutdownStopEvidence` report records command timing and the exact core
`Killing Server` marker as `forceFallbackUsed`; verified shutdown alone does
not imply a graceful game exit.

The optional test has a 45-minute step budget, including the harness's
30-minute download budget. It is limited to `linux-x86_64`; enabling it does not
add a Windows TF2 route or change the existing platform validation gates.

## Storage preparation

The harness requires more than **40 GiB free** for its disposable runtime,
download cache and game installation. This is an acceptance-test reserve, not a
publisher size declaration. GitHub guarantees only 14 GB of storage for standard
public-repository Linux runners, so the optional check cannot assume 40 GiB is
available. See [GitHub's hosted runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners).

For this explicit manual run only, `scripts/prepare-tf2-ci.sh` checks that it is
on a GitHub-hosted Ubuntu 24.04 x64 runner before removing these unused
preinstalled toolchains:

- Android at `/usr/local/lib/android`
- .NET at `/usr/share/dotnet`
- Haskell at `/opt/ghc` and `/usr/local/.ghcup`
- CodeQL at `/opt/hostedtoolcache/CodeQL`

It does not remove home directories, workspace files or OS libraries. It adds
Ubuntu's `lib32gcc-s1` and `lib32stdc++6` compatibility libraries; AlphaGSM obtains
SteamCMD from Valve's own installer endpoint. No Steam account is configured.

Free space is measured again immediately before the real game test. If the
runner cannot meet the unchanged reserve after the permitted cleanup, the step
fails before starting the game download. The workflow does not select paid
runners or silently reduce that reserve. Actual image contents determine whether
the standard runner has enough space.

## Evidence

Only `tf2-real-game.json`, screenshots with that filename prefix, and
`tf2-ci-storage.json` are uploaded. The Valve download, game installation,
disposable configuration and server files stay under the runner's temporary
directory and are excluded from artifacts and native build caches. The runner
is discarded after the job. A self-hosted runner or ordinary developer machine
is refused by the preparation script.
