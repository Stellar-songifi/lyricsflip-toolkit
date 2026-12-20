import { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Body, Button, ErrorText, Screen, Title } from '../../src/components/ui';
import { GuessForm } from '../../src/components/GuessForm';
import { LyricCard } from '../../src/components/LyricCard';
import { ApiError, isDayChangedError, type DailyView } from '../../src/lib/api';
import { announceGuessResult } from '../../src/lib/a11y';
import { hapticForOutcome } from '../../src/lib/haptics';
import { useSession } from '../../src/lib/session';
import { spacing } from '../../src/lib/theme';
import { useNetworkStatus } from '../../src/hooks/useNetworkStatus';

export default function Daily() {
  const { api, refreshUser } = useSession();
  const { online } = useNetworkStatus();
  const [daily, setDaily] = useState<DailyView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDaily(await api.daily.today());
      setError(null);
      setUnavailable(false);
    } catch (err) {
      // 503 means the catalog can't fill a day yet; offer a retry instead of
      // a dead end, and keep whatever we already showed.
      setUnavailable(err instanceof ApiError && err.status === 503);
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const next = daily?.lyrics.find((l) => !l.attempt);

  async function onGuess(guess: string) {
    if (!next || !daily) return;
    try {
      const result = await api.daily.guess(next.id, guess, daily.date);
      hapticForOutcome(result.outcome);
      announceGuessResult(result.outcome, result.points);
      await Promise.all([load(), refreshUser()]);
    } catch (err) {
      if (isDayChangedError(err)) {
        // The day rolled over mid-guess: drop the stale view and load the new day.
        setError(null);
        await load();
        return;
      }
      setError((err as Error).message);
    }
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ gap: spacing.md }}>
        <Title>Daily challenge</Title>
        <Body muted>
          {daily ? `${daily.date} · ${daily.totalPoints} points` : 'Loading…'} · Five lyrics, one guess each.
        </Body>
        {next ? (
          <>
            <LyricCard lyric={next} />
            <GuessForm onGuess={onGuess} sessionId={daily?.date} round={next.id} online={online} />
          </>
        ) : daily?.complete ? (
          <Body>Done for today. Come back tomorrow.</Body>
        ) : null}
        {unavailable ? (
          <>
            <Body muted>Today&apos;s challenge isn&apos;t ready yet. Try again in a moment.</Body>
            <Button label="Retry" variant="secondary" busy={loading} onPress={() => void load()} />
          </>
        ) : (
          <ErrorText>{error}</ErrorText>
        )}
        {daily?.lyrics
          .filter((l) => l.attempt)
          .map((l) => (
            <View key={l.id}>
              <LyricCard lyric={l} outcome={l.attempt!.outcome} />
              <Body muted>
                {l.attempt!.title} — {l.attempt!.artist} · +{l.attempt!.points}
              </Body>
            </View>
          ))}
      </ScrollView>
    </Screen>
  );
}
