# mobile

LyricsFlip for iOS and Android: Expo SDK 57, Expo Router and TypeScript. It talks to
[`apps/game-server`](../game-server).

```bash
npm install && npm run build   # from the repository root
cd apps/mobile
cp .env.example .env           # EXPO_PUBLIC_API_URL=http://<your LAN IP>:3001
npx expo start
```

Screens are in `app/`, and shared code in `src/`. The wallet is a testnet-only key on the device. Everything
else (features, push, deep links, React Native polyfills) is in [`docs/mobile.md`](../../docs/mobile.md).

The app has an in-app notifications inbox, a leaderboard, and match history. Crashes are reported to
Sentry when `EXPO_PUBLIC_SENTRY_DSN` is set, and offline state is shown with a banner.
Builds and releases are documented in [`docs/release.md`](../../docs/release.md).

## Independent escrow access

Reading pots directly from the Soroban escrow contract (without going through the game API) requires
**both** public variables in `.env`:

- `EXPO_PUBLIC_PVP_ESCROW_CONTRACT_ID` — the deployed escrow contract ID for your network.
- `EXPO_PUBLIC_SOROBAN_RPC_URL` — the Soroban RPC endpoint that serves that contract.

If either is missing, `getEscrowContext` falls back to the game API. See
[`docs/mobile.md`](../../docs/mobile.md) for how to pick the testnet deployment that matches your
`EXPO_PUBLIC_API_URL` and for the offline-server smoke test that verifies a pot read works with no game
API call.