import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { Body, Button, ErrorText, Screen, Title } from '../src/components/ui';
import type { LyricAvailability } from '../src/lib/api';
import { useSession } from '../src/lib/session';

export default function Solo() {
  const { api } = useSession();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [availability, setAvailability] = useState<LyricAvailability | null>(null);
  const [genre, setGenre] = useState<string | null>(null);
  const [decade, setDecade] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.game
      .availability()
      .then((next) => {
        if (!cancelled) setAvailability(next);
      })
      .catch(() => {
        // Availability is a preview only; session creation still validates.
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const requiredRounds = availability?.requiredRounds ?? 0;
  const genreCount = genre ? (availability?.byGenre[genre] ?? 0) : null;
  const decadeCount = decade ? (availability?.byDecade[decade] ?? 0) : null;
  const available =
    genreCount !== null && decadeCount !== null
      ? Math.min(genreCount, decadeCount)
      : (genreCount ?? decadeCount ?? null);
  const unavailable = available !== null && available < requiredRounds;

  async function start() {
    setBusy(true);
    try {
      const session = await api.game.create('solo', {
        ...(genre ? { genre } : {}),
        ...(decade ? { decade } : {}),
      });
      router.replace(`/play/${session.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title>Solo</Title>
      <Body muted>Ten lyrics. Name the song or the artist. Streaks earn bonus points.</Body>
      {availability ? (
        <>
          <Body muted>Genres</Body>
          {Object.entries(availability.byGenre).map(([name, count]) => (
            <Button
              key={name}
              label={`${name} (${count})`}
              variant={genre === name ? 'primary' : 'secondary'}
              onPress={() => setGenre(genre === name ? null : name)}
            />
          ))}
          <Body muted>Decades</Body>
          {Object.entries(availability.byDecade).map(([value, count]) => {
            const year = Number(value);
            return (
              <Button
                key={value}
                label={`${year}s (${count})`}
                variant={decade === year ? 'primary' : 'secondary'}
                onPress={() => setDecade(decade === year ? null : year)}
              />
            );
          })}
          {unavailable ? (
            <Body muted>
              Only {available} lyrics match; a session needs {requiredRounds}.
            </Body>
          ) : null}
        </>
      ) : null}
      <Button label="Start" onPress={start} busy={busy} disabled={unavailable} />
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}
