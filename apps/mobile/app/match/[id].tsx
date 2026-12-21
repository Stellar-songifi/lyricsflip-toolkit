import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { fromStroops } from '@lyricsflip-toolkit/sdk';
import { Body, Button, ErrorText, Screen, Title } from '../../src/components/ui';
import { GuessForm } from '../../src/components/GuessForm';
import { LyricCard } from '../../src/components/LyricCard';
import { usePlaySession } from '../../src/hooks/usePlaySession';
import type { Wager } from '../../src/lib/api';
import { useSession } from '../../src/lib/session';
import { signEnvelope } from '../../src/lib/wallet';
import {
  claimRefund,
  getPotSnapshot,
  getStakeTokenBalance,
  hasEnoughStake,
  walletPotView,
  type PotSnapshot,
} from '../../src/lib/escrow';
import { getTestTokens } from '../../src/lib/test-tokens';

/** Returns a human-readable countdown string from now until `deadline`, or null once expired. */
function useCountdown(deadline: string | null | undefined): string | null {
  const [remaining, setRemaining] = useState<string | null>(null);

  useEffect(() => {
    if (!deadline) {
      setRemaining(null);
      return;
    }
    const target = new Date(deadline).getTime();

    function tick() {
      const diff = target - Date.now();
      if (diff <= 0) {
        setRemaining('Expired');
        return;
      }
      const totalSecs = Math.floor(diff / 1000);
      const mins = Math.floor(totalSecs / 60);
      const secs = totalSecs % 60;
      setRemaining(`${mins}:${String(secs).padStart(2, '0')}`);
    }

    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [deadline]);

  return remaining;
}

/**
 * Wager lookup state (issue #338). `absent` is only ever reached from a
 * successful empty lookup; a failed lookup is `unavailable` and keeps the last
 * confirmed wager details so a staked pot never disappears on a refresh error.
 */
type WagerState =
  | { status: 'loading'; wager: Wager | null }
  | { status: 'absent'; wager: null }
  | { status: 'loaded'; wager: Wager }
  | { status: 'unavailable'; wager: Wager | null; error: string };

/**
 * A head-to-head match. If it's staked, each player stakes first (signing
 * with the device wallet); play starts once the server confirms both stakes.
 * The server decides the winner and settles; this screen only shows it.
 */
export default function Match() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { api, user, wallet } = useSession();
  const { session, lyric, outcome, error, guess, answered, online } = usePlaySession(id, 1500);
  const [wagerState, setWagerState] = useState<WagerState>({ status: 'loading', wager: null });
  const wager = wagerState.wager;
  const [staking, setStaking] = useState(false);
  const [stakeError, setStakeError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const cancelledRef = useRef(false);
  // Escrow escape-hatch state (issues #118, #119).
  // Refund eligibility comes only from the observed ledger snapshot (issue #339),
  // never from the wall-clock invitation countdown.
  const [potSnapshot, setPotSnapshot] = useState<PotSnapshot | null>(null);
  const pastDeadline = potSnapshot?.pastDeadline ?? false;
  const [stakeBalance, setStakeBalance] = useState<bigint | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [toppingUp, setToppingUp] = useState(false);

  const countdown = useCountdown(wager?.expiresAt);

  const loadWager = useCallback(async () => {
    setWagerState((prev) => ({ status: 'loading', wager: prev.wager }));
    try {
      const next = await api.wagers.forMatch(id);
      setWagerState(next ? { status: 'loaded', wager: next } : { status: 'absent', wager: null });
    } catch (err) {
      setWagerState((prev) => ({
        status: 'unavailable',
        wager: prev.wager,
        error: (err as Error).message || 'Could not load the wager.',
      }));
    }
  }, [api, id]);

  useEffect(() => {
    void loadWager();
    if (session?.status !== 'waiting') return;
    const timer = setInterval(() => void loadWager(), 1500);
    return () => clearInterval(timer);
  }, [loadWager, session?.status]);

  // Read the on-chain pot + stake-token balance straight from Soroban RPC so
  // the reclaim/insufficient states work even if the game server is down.
  const refreshPot = useCallback(async () => {
    if (!wager || !wallet || !user) return;
    try {
      setPotSnapshot(await getPotSnapshot(api, wager.id));
    } catch {
      // Escrow not configured or RPC unreachable: leave reclaim UI hidden.
    }
    try {
      setStakeBalance(await getStakeTokenBalance(api, wallet.publicKey()));
    } catch {
      // Balance is best-effort; the stake path still surfaces on-chain errors.
    }
  }, [api, wager, wallet, user]);

  useEffect(() => {
    if (!wager || !wallet || !user) return;
    if (session?.status !== 'waiting' && session?.status !== 'cancelled') return;
    void refreshPot();
  }, [refreshPot, wager, wallet, user, session?.status]);

  // Issue #339: re-read the pot when the app returns to the foreground so a
  // deadline that passed while backgrounded is picked up without a restart.
  useEffect(() => {
    if (!wager || !wallet || !user) return;
    if (session?.status !== 'waiting' && session?.status !== 'cancelled') return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refreshPot();
    });
    return () => sub.remove();
  }, [refreshPot, wager, wallet, user, session?.status]);

  // Issue #339: the wall-clock countdown is only an invitation deadline; when it
  // elapses, re-read the ledger so eligibility reflects the observed chain state.
  useEffect(() => {
    if (!wager?.expiresAt) return;
    const target = new Date(wager.expiresAt).getTime();
    if (Number.isNaN(target)) return;
    const delay = target - Date.now();
    if (delay <= 0) return;
    const timer = setTimeout(() => void refreshPot(), delay + 1000);
    return () => clearTimeout(timer);
  }, [wager?.expiresAt, refreshPot]);

  useEffect(() => {
    if (session?.status === 'finished') router.replace(`/results/${id}`);
  }, [session?.status, id, router]);

  const iAmA = wager && user ? wager.playerAId === user.id : false;
  const iStaked = wager ? Boolean(iAmA ? wager.playerAStakedAt : wager.playerBStakedAt) : false;
  const myPotView = wallet ? walletPotView(potSnapshot, wallet.publicKey()) : null;
  const otherPotView =
    potSnapshot?.view && wallet
      ? potSnapshot.view.playerA.player === wallet.publicKey()
        ? potSnapshot.view.playerB
        : potSnapshot.view.playerA
      : null;
  const fullyRefunded = potSnapshot?.view?.fullyRefunded ?? false;
  const stakeAmount = wager ? BigInt(wager.stakeAmount) : null;
  const insufficient =
    !iStaked &&
    stakeBalance !== null &&
    stakeAmount !== null &&
    !hasEnoughStake(stakeBalance, stakeAmount);

  async function stake() {
    if (!wager || !wallet) return;
    setStaking(true);
    setStakeError(null);
    try {
      const { transaction } = await api.wagers.stakeTransaction(wager.id);
      const signed = transaction
        ? signEnvelope(wallet, transaction.transactionXdr, transaction.networkPassphrase)
        : undefined;
      setWagerState({ status: 'loaded', wager: await api.wagers.stake(wager.id, signed) });
    } catch (err) {
      setStakeError((err as Error).message);
    } finally {
      setStaking(false);
    }
  }

  // Issue #118: reclaim a staked pot past its deadline, directly via Soroban RPC.
  async function reclaim() {
    if (!wager || !wallet) return;
    setClaiming(true);
    setClaimError(null);
    try {
      const result = await claimRefund(api, wallet, wager.id);
      if (result.status === 'failed') {
        setClaimError(result.error ?? 'Reclaim failed. Please try again.');
      } else {
        await loadWager();
      }
    } catch (err) {
      setClaimError((err as Error).message);
    } finally {
      setClaiming(false);
    }
  }

  // Issue #119: top up via the testnet faucet when the stake balance is short.
  async function topUp() {
    if (!wallet) return;
    setToppingUp(true);
    setStakeError(null);
    try {
      await getTestTokens(api, wallet);
      setStakeBalance(await getStakeTokenBalance(api, wallet.publicKey()));
    } catch (err) {
      setStakeError((err as Error).message);
    } finally {
      setToppingUp(false);
    }
  }

  function confirmCancel() {
    if (!wager || cancelledRef.current) return;
    Alert.alert(
      'Cancel wager?',
      'Your stake (if placed) will be refunded. This cannot be undone.',
      [
        { text: 'Keep waiting', style: 'cancel' },
        {
          text: 'Cancel wager',
          style: 'destructive',
          onPress: async () => {
            if (cancelledRef.current) return;
            cancelledRef.current = true;
            setCancelling(true);
            try {
              await api.wagers.cancel(wager.id);
              router.back();
            } catch (err) {
              setStakeError((err as Error).message);
              cancelledRef.current = false;
            } finally {
              setCancelling(false);
            }
          },
        },
      ],
    );
  }

  if (session?.status === 'waiting' || session?.status === 'cancelled') {
    return (
      <Screen>
        <Title>Stakes</Title>
        {wager ? (
          <Body>
            {fromStroops(wager.stakeAmount)} test tokens each · {wager.status.replace('_', ' ')}
          </Body>
        ) : wagerState.status === 'loading' ? (
          <Body muted>Checking for a wager…</Body>
        ) : wagerState.status === 'absent' ? (
          <Body muted>No wager on this match — free play.</Body>
        ) : null}
        {countdown ? (
          <Body muted>
            {countdown === 'Expired'
              ? 'Invitation expired — refund eligibility is checked against the ledger below.'
              : `Invitation expires in ${countdown}`}
          </Body>
        ) : null}
        {potSnapshot ? (
          <Body muted>
            {potSnapshot.pot && potSnapshot.latestLedger !== null
              ? `Refund eligibility: pot deadline ledger ${potSnapshot.pot.deadlineLedger} · observed ledger ${potSnapshot.latestLedger}`
              : 'Refund eligibility: ledger state unavailable.'}
          </Body>
        ) : null}
        {wagerState.status === 'unavailable' ? (
          <>
            <Body muted>
              {wager
                ? 'Showing the last confirmed wager. Could not refresh it.'
                : 'Could not load the wager for this match.'}
            </Body>
            <ErrorText>{wagerState.error}</ErrorText>
            <Button label="Retry" onPress={() => void loadWager()} variant="secondary" />
          </>
        ) : null}
        {session.status === 'cancelled' ? (
          <Body muted>The match was cancelled. Any stake was returned.</Body>
        ) : fullyRefunded || myPotView?.depositState === 'refunded' ? (
          <>
            <Body muted>This pot is fully refunded. Both deposits were returned.</Body>
            {wager ? (
              <Button
                label="Cancel wager"
                onPress={confirmCancel}
                busy={cancelling}
                disabled={cancelling}
              />
            ) : null}
          </>
        ) : myPotView?.depositState === 'returned' ? (
          <>
            <Body muted>
              Your stake was returned. The remaining deposit{otherPotView ? ` (${fromStroops(otherPotView.heldAmount)})` : ''} is still held for your opponent.
            </Body>
            {wager ? (
              <Button
                label="Cancel wager"
                onPress={confirmCancel}
                busy={cancelling}
                disabled={cancelling}
              />
            ) : null}
          </>
        ) : iStaked || myPotView?.depositState === 'held' ? (
          <>
            <Body muted>
              {otherPotView?.depositState === 'returned'
                ? 'Your opponent reclaimed their stake. Your deposit is still held.'
                : "You're in. Waiting for your opponent's stake…"}
            </Body>
            {pastDeadline && myPotView?.claimable !== false ? (
              <>
                <Body muted>
                  The ledger is past the pot's deadline. You can reclaim your stake now.
                </Body>
                <Button
                  label="Reclaim my stake"
                  onPress={reclaim}
                  busy={claiming}
                  disabled={claiming}
                />
              </>
            ) : null}
            {wager ? (
              <Button
                label="Cancel wager"
                onPress={confirmCancel}
                busy={cancelling}
                disabled={cancelling}
              />
            ) : null}
          </>
        ) : (
          <>
            {insufficient && stakeAmount !== null ? (
              <Body muted>
                You need {fromStroops((stakeAmount - (stakeBalance ?? 0n)).toString())} more test
                tokens to stake.
              </Body>
            ) : null}
            {insufficient ? (
              <Button label="Get test tokens" onPress={topUp} busy={toppingUp} disabled={toppingUp} />
            ) : null}
            <Button
              label="Stake and ready up"
              onPress={stake}
              busy={staking}
              disabled={!wager || insufficient}
            />
            {wager ? (
              <Button
                label="Cancel wager"
                onPress={confirmCancel}
                busy={cancelling}
                disabled={cancelling || staking}
              />
            ) : null}
          </>
        )}
        <ErrorText>{claimError ?? stakeError}</ErrorText>
      </Screen>
    );
  }

  const [a, b] = session?.playerIds ?? [];
  return (
    <Screen>
      <Title>Round {session?.currentRound ?? '–'} / {session?.totalRounds ?? '–'}</Title>
      <Body muted>
        You {session && user ? (session.scores[user.id] ?? 0) : 0} · Opponent{' '}
        {session && user ? (session.scores[user.id === a ? b : a] ?? 0) : 0}
      </Body>
      {lyric ? <LyricCard lyric={lyric} outcome={outcome} /> : <Body muted>Loading…</Body>}
      <GuessForm online={online} sessionId={session?.id} round={session?.currentRound} onGuess={guess} disabled={session?.status !== 'active' || answered} />
      {answered ? <Body muted>Waiting for opponent…</Body> : null}
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}
