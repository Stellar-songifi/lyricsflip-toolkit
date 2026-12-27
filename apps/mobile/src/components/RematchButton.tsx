import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { fromStroops } from '@lyricsflip-toolkit/sdk';
import type { Challenge } from '../lib/api';
import { useSession } from '../lib/session';
import { Body, Button, ErrorText } from './ui';

const POLL_MS = 1500;

/**
 * One tap to play the same opponent again at the same stake. The first player
 * to tap creates the challenge and waits; the second one's tap accepts it.
 *
 * `stakeAmount` is what the button shows (null: no stake; undefined: not known
 * yet). A staked challenge is only accepted from here when it matches what was
 * shown; otherwise the challenge screen asks first.
 */
export function RematchButton({
  sessionId,
  stakeAmount,
}: {
  sessionId: string;
  stakeAmount: string | null | undefined;
}) {
  const { api, user } = useSession();
  const router = useRouter();
  const [waiting, setWaiting] = useState<Challenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Wait for the opponent to accept, then go to the match.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(async () => {
      const latest = await api.challenges.get(waiting.code).catch(() => null);
      if (latest?.status === 'accepted' && latest.gameSessionId) {
        clearInterval(timer);
        router.replace(`/match/${latest.gameSessionId}`);
      } else if (latest?.status === 'expired') {
        setWaiting(null);
        setError('Your rematch invite expired.');
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, api, router]);

  async function rematch() {
    setBusy(true);
    setError(null);
    try {
      const challenge = await api.challenges.rematch(sessionId);
      if (challenge.status === 'accepted' && challenge.gameSessionId) {
        router.replace(`/match/${challenge.gameSessionId}`);
      } else if (challenge.status === 'accepted' || challenge.hostUserId === user?.id) {
        setWaiting(challenge);
      } else if (challenge.stakeAmount === stakeAmount) {
        const { gameSessionId } = await api.challenges.accept(challenge.code);
        router.replace(`/match/${gameSessionId}`);
      } else {
        router.push(`/challenge/${challenge.code}`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {waiting ? (
        <Body muted>Rematch code {waiting.code}. Waiting for your opponent…</Body>
      ) : (
        <Button
          label={stakeAmount ? `Rematch for ${fromStroops(stakeAmount)} test tokens each` : 'Rematch'}
          onPress={() => void rematch()}
          busy={busy}
          disabled={stakeAmount === undefined}
        />
      )}
      <ErrorText>{error}</ErrorText>
    </>
  );
}
