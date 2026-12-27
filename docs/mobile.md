# Mobile app (`apps/mobile`)

LyricsFlip for iOS and Android, built with Expo SDK 57 (React Native 0.86), Expo Router and TypeScript.
It talks to `apps/game-server`.

## v1 scope

| Feature | Where |
|---|---|
| Sign-in (SEP-10 with the device wallet) | `app/sign-in.tsx`, `src/lib/session.tsx` |
| Home | `app/(tabs)/index.tsx` |
| Solo and rooms | `app/solo.tsx`, `app/rooms.tsx`, `app/play/[id].tsx` |
| Daily challenge | `app/(tabs)/daily.tsx` (server: `GET /daily`, `POST /daily/guess`) |
| Head-to-head: create, share, accept, stake, play | `app/head-to-head.tsx`, `app/challenge/[code].tsx`, `app/match/[id].tsx` |
| Results, including settlement status | `app/results/[id].tsx` |
| Profile and XP progress, username, free test tokens | `app/(tabs)/profile.tsx` |
| Push notifications for challenge invites, stake requests and results | `src/lib/push.ts` (server: `POST /push-tokens`, Expo push service) |
| Deep links: `lyricsflip://challenge/CODE`, `…/match/ID`, `…/results/ID` | `app.json` scheme, `src/lib/links.ts` |
| Haptics on correct guesses | `src/lib/haptics.ts` |
| Screen-reader announcements for guesses and score changes | `src/lib/a11y.ts` |
| Notifications inbox and deep-link navigation | `app/(tabs)/notifications.tsx` |
| All-time / today leaderboard with the current player highlighted | `app/(tabs)/leaderboard.tsx` |
| Match history, linking to results | `app/match-history.tsx` |
| Offline banner, read retries, blocked offline writes, reconnect resync | `src/lib/network.ts`, `src/hooks/useNetworkStatus.ts`, `src/components/OfflineBanner.tsx` |
| Root error boundary and Sentry reporting (JS + native) | `src/components/ErrorBoundary.tsx`, `src/lib/errors.ts` |

## Wallet

v1 uses a **testnet-only device key**: an ed25519 keypair created on first launch and kept in the device
keychain (`expo-secure-store`). It signs the SEP-10 login challenge and stake transactions.

- It works in Expo Go.
- It refuses to sign for any network but testnet (or a local network).
- It's funded with XLM by friendbot, and gets the stake token from the game server's testnet-only
  faucet (`GET/POST /faucet`) after adding a trustline.

Passkey smart wallets were evaluated in [`wallet-spike.md`](wallet-spike.md). They need an Expo
**development build** (native passkey module plus associated domains), contract-account support on the
server (auth-entry stakes via a relayer), and SEP-45 login. They're the planned next step, not part of v1.

## Stakes on mobile

v1 uses a **free testnet token** for head-to-head stakes. Real-value wagering is not planned for the
app until the contract is audited and app store policy on real-money games has been checked. In `mock`
settlement mode no token is needed: the stake screen submits without a signature.

## React Native setup

`src/lib/polyfills.ts` is the first import in `app/_layout.tsx`. It loads
`react-native-get-random-values` and `react-native-url-polyfill`, plus `fast-text-encoding` if
`TextDecoder` is missing. See [`packages/sdk/README.md`](../packages/sdk/README.md#react-native) for why.

## Running locally

```bash
npm install && npm run build          # from the repository root; the app imports packages/sdk
cd apps/mobile
cp .env.example .env                  # EXPO_PUBLIC_API_URL=http://<your LAN IP>:3001
npx expo start
```

| Variable | Default | Meaning |
|---|---|---|
| `EXPO_PUBLIC_API_URL` | `http://localhost:3001` | The game server |
| `EXPO_PUBLIC_STELLAR_NETWORK_PASSPHRASE` | testnet | Anything but a test network is refused |
| `EXPO_PUBLIC_FRIENDBOT_URL` | `https://friendbot.stellar.org` | Funds the device wallet |
| `EXPO_PUBLIC_PVP_ESCROW_CONTRACT_ID` | unset | PvP escrow contract ID on the same testnet as the RPC URL |
| `EXPO_PUBLIC_SOROBAN_RPC_URL` | unset | Soroban RPC endpoint used for direct escrow reads |
| `EXPO_PUBLIC_SENTRY_DSN` | unset | Sentry DSN; crash reporting is a no-op without it |

### Independent escrow access

`getEscrowContext` reads the PvP escrow contract directly over Soroban RPC when both
`EXPO_PUBLIC_PVP_ESCROW_CONTRACT_ID` and `EXPO_PUBLIC_SOROBAN_RPC_URL` are set. Pick the contract ID
and RPC URL from the **same testnet deployment** — the contract ID deployed by the game server's
network configuration and the RPC endpoint that serves that network (for example
`https://soroban-testnet.stellar.org` for Stellar testnet). A contract ID from one deployment paired
with another network's RPC will fail to load the contract.

With complete configuration, a pot read succeeds without calling the game API. If the contract ID is
missing (or the network settings are incomplete), `getEscrowContext` falls back to the game API and
logs setup guidance pointing at these two variables. The offline-server smoke test
(`npm test -w @lyricsflip-toolkit/mobile -- escrow`) exercises a pot read against a reachable RPC
fixture with no game server running.

Push notifications need a physical device and an EAS project id (`extra.eas.projectId`, added by
`eas init`). Without one, the app skips push registration and everything else works.

## Checks

```bash
npm run lint -w @lyricsflip-toolkit/mobile          # tsc
npm test -w @lyricsflip-toolkit/mobile              # jest-expo
npm run bundle:check -w @lyricsflip-toolkit/mobile  # Metro + Hermes Android bundle
```

CI runs all three. The `mobile` workflow also exports **both** platform bundles — Android and iOS —
using the built SDK and the shared lockfile. Each target uploads its own artifact and diagnostics
(bundle output and logs are kept separate per platform), so a failure in one target doesn't hide the
other. A platform-specific import that only breaks iOS (for example an iOS-only module path) fails
the iOS export check and reports the offending module path. The app has not been run on a physical
device or emulator in CI.

## End-to-end tests and builds

`apps/mobile/.maestro/` holds Maestro flows for sign-in, solo play, the daily challenge and a staked
head-to-head match. They are run manually from the `mobile` workflow (`workflow_dispatch`, with E2E
enabled) against a built app and a game server using mock settlement; they are intentionally not part
of every PR because they need a device/emulator and server credentials.

### Reproducible device smoke tests

A clean runner can go from a build artifact to installed flows in one dispatch:

1. **Validate inputs first.** The workflow checks the selected build artifact name, platform and
   revision inputs before any device or emulator is allocated, so a missing or malformed input fails
   immediately instead of after a runner is provisioned.
2. **Download and verify the artifact.** The selected build artifact is downloaded and its platform
   and revision are verified against the dispatch inputs. The run summary records which build was
   tested.
3. **Run the smoke flows.** The sign-in and solo flows run with fixture configuration (a game server
   in mock settlement mode and fixture accounts) against the installed app.
4. **Publish per-flow results.** Maestro results are uploaded per flow, so each flow's pass/fail is
   visible in the run artifacts.

`apps/mobile/eas.json` defines `development`, `preview` and `production` build profiles. The manual
`release` workflow builds (and optionally submits) with EAS; see [`release.md`](release.md).
