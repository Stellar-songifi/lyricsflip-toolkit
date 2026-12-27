import { ApiError } from '../lib/api';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type { GameSession, GuessOutcome, PublicLyric } from '../lib/api';
import { announceGuessResult, announceScoreUpdate } from '../lib/a11y';
import { hapticForOutcome } from '../lib/haptics';
import { isOnline } from '../lib/network';
import { useSession } from '../lib/session';
import { useNetworkStatus } from './useNetworkStatus';

function scoresChanged(a: Record<string, number>, b: Record<string, number>): boolean {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].some((id) => (a[id] ?? 0) !== (b[id] ?? 0));
}

/** Terminal statuses: nothing left to poll once the session is over. */
function isTerminal(status: GameSession['status'] | undefined): boolean {
  return status === 'finished' || status === 'cancelled';
}
/** The outcome of the last guess, tied to the round it was answered on. */
export interface LastAnswer {
  round: number;
  outcome: GuessOutcome;
  points: number;
  streak: number;
}

/**
 * Drives one game session over REST: loads the current lyric, submits
 * guesses (with haptics), and polls the session so shared rooms and
 * head-to-head scores stay current. The server keeps score; this only shows it.
 * While offline it keeps the last-known state and polls again on reconnect.
 */
export function usePlaySession(sessionId: string | undefined, pollMs = 2000) {
  const { api, user } = useSession();
  const { online } = useNetworkStatus();
  const [session, setSession] = useState<GameSession | null>(null);
  const [lyric, setLyric] = useState<PublicLyric | null>(null);
  const [outcome, setOutcome] = useState<GuessOutcome | null>(null);
  const [lastAnswer, setLastAnswer] = useState<LastAnswer | null>(null);
  const [streak, setStreak] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [answered, setAnswered] = useState(false);
  const lastRound = useRef<number | null>(null);
  const lastScores = useRef<Record<string, number> | null>(null);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [focused, setFocused] = useState(true);
  const terminal = isTerminal(session?.status);
  const shouldPoll = Boolean(sessionId) && online && appActive && focused && !terminal;
  const wasOnline = useRef(online);
  const requestSeq = useRef(0);
  const appliedSeq = useRef(0);

  // Session-scoped state must not leak across sessions: switching from A to B
  // would otherwise compare B's scores against A's and skip B's first lyric
  // because `lastRound` already equals 1.
  useEffect(() => {
    requestSeq.current += 1;
    appliedSeq.current = requestSeq.current;
    lastRound.current = null;
    lastScores.current = null;
    setSession(null);
    setLyric(null);
    setOutcome(null);
    setStreak(0);
    setError(null);
  }, [sessionId]);

  const refresh = useCallback(async () => {
    if (!sessionId || !isOnline()) return;
    const seq = ++requestSeq.current;
    try {
      const next = await api.game.get(sessionId);
      if (seq < appliedSeq.current) return;
      appliedSeq.current = seq;
      if (lastScores.current && scoresChanged(lastScores.current, next.scores)) {
        announceScoreUpdate(next.scores, user?.id);
      }
      lastScores.current = next.scores;
      setSession(next);
      setStreak(next.currentStreak?.[user?.id ?? ''] ?? 0);
      if (next.status === 'active' && next.currentRound !== lastRound.current) {
        const nextLyric = await api.game.lyric(sessionId);
        if (seq < appliedSeq.current) return;
        lastRound.current = next.currentRound;
        setOutcome(null); setLyric(nextLyric); setError(null);
        // A new round clears the lock; the server's flag covers a refresh
        // where the round has not advanced yet.
        setAnswered(next.answered === true);
      } else if (next.status === 'cancelled') {
        // Terminal: drop stale round state so nothing keeps rendering.
        lastRound.current = null;
        setLyric(null);
        setOutcome(null);
        setAnswered(false);
      } else if (next.status !== 'active') {
        setAnswered(false);
      } else {
        setAnswered(next.answered === true);
      }
    } catch (err) {
      if (seq < appliedSeq.current) return;
      setError((err as Error).message);
    }
  }, [api, sessionId, user?.id]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setAppActive(state === 'active'));
    return () => sub.remove();
  }, []);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  // One effect owns both the immediate refresh and the interval, so a
  // reconnect and a foreground/focus transition landing together coalesce
  // into a single request and a single interval.
  useEffect(() => {
    if (!shouldPoll) return;
    void refresh();
    const timer = setInterval(() => void refresh(), pollMs);
    return () => clearInterval(timer);
  }, [shouldPoll, refresh, pollMs]);

  const guess = useCallback(
    async (text: string) => {
      if (!sessionId) return;
      setError(null);
      try {
        const result = await api.game.guess(sessionId, text, session?.currentRound);
        const answeredRound = lastRound.current ?? 0;
        setLastAnswer({
          round: answeredRound,
          outcome: result.outcome,
          points: result.pointsAwarded,
          streak: result.streak,
        });
        setStreak(result.streak);
        hapticForOutcome(result.outcome);
        announceGuessResult(result.outcome, result.pointsAwarded, result.streak);
        if (result.nextLyric) {
          appliedSeq.current = ++requestSeq.current;
          lastRound.current = (lastRound.current ?? 0) + 1;
          setLyric(result.nextLyric);
          setAnswered(false);
        } else {
          setAnswered(true);
        }
        await refresh();
      } catch (err) {
        setError((err as Error).message);
        // A stale round (409) means the card on screen is out of date: reload
        // the current round so the player answers the right one (issue #294).
        if (err instanceof ApiError && err.status === 409) {
          lastRound.current = null;
          await refresh();
        }
      }
    },
    [api, sessionId, refresh, session?.currentRound],
  );

  return { session, lyric, outcome, lastAnswer, streak, error, guess, refresh, online, answered };
}
