import { useEffect, useState } from 'react';
import { Share } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Body, Button, ErrorText, Screen, Title } from '../../src/components/ui';
import { GuessForm } from '../../src/components/GuessForm';
import { LyricCard } from '../../src/components/LyricCard';
import { usePlaySession } from '../../src/hooks/usePlaySession';
import { useSession } from '../../src/lib/session';

/** Solo and room play. */
export default function Play() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { api, user, refreshUser } = useSession();
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const { session, lyric, outcome, streak, error, guess, refresh, answered, online } = usePlaySession(id);

  useEffect(() => {
    if (session?.status === 'finished') {
      void refreshUser();
      router.replace(`/results/${session.id}`);
    }
  }, [session?.status, session?.id, router, refreshUser]);

  const myScore = user && session ? (session.scores[user.id] ?? 0) : 0;

  async function start() {
    setStarting(true);
    setStartError(null);
    try {
      await api.game.start(id);
      await refresh();
    } catch (err) {
      setStartError((err as Error).message);
    } finally {
      setStarting(false);
    }
  }

  if (session?.status === 'cancelled') {
    return (
      <Screen>
        <Title>Room cancelled</Title>
        <Body muted>This room was cancelled. Head back to the rooms list to join another.</Body>
        <Button label="Back to rooms" onPress={() => router.replace('/rooms')} />
      </Screen>
    );
  }

  if (session?.mode === 'room' && session.status === 'waiting') {
    const isHost = session.playerIds[0] === user?.id;
    return (
      <Screen>
        <Title>Lobby</Title>
        <Body>
          {session.playerIds.length} / {session.maxPlayers} players
        </Body>
        {isHost ? (
          <Button label="Start game" onPress={start} busy={starting} />
        ) : (
          <Body muted>Waiting for the host to start…</Body>
        )}
        <Button label="Share room id" variant="secondary" onPress={() => void Share.share({ message: session.id })} />
        <ErrorText>{startError ?? error}</ErrorText>
      </Screen>
    );
  }

  return (
    <Screen>
      <Title>
        Round {session?.currentRound ?? '–'} / {session?.totalRounds ?? '–'}
      </Title>
      <Body muted>
        {myScore} points{streak > 1 ? ` · streak ${streak}` : ''}
        {session?.mode === 'room' ? ` · ${session.playerIds.length} players` : ''}
      </Body>
      {lyric ? <LyricCard lyric={lyric} outcome={outcome} /> : <Body muted>Loading…</Body>}
      <GuessForm online={online} sessionId={session?.id} round={session?.currentRound} onGuess={guess} disabled={session?.status !== 'active' || answered} />
      {answered ? <Body muted>Waiting for other players…</Body> : null}
      {session?.mode === 'room' ? (
        <Button label="Share room id" variant="secondary" onPress={() => void Share.share({ message: session.id })} />
      ) : null}
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}
