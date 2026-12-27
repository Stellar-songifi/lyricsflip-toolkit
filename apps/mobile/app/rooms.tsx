import { useCallback, useEffect, useState } from 'react';
import { ScrollView, TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { Body, Button, ErrorText, Screen, Title, styles } from '../src/components/ui';
import type { OpenRoom } from '../src/lib/api';
import { useSession } from '../src/lib/session';
import { colors, spacing } from '../src/lib/theme';

const REFRESH_MS = 3000;

export default function Rooms() {
  const { api } = useSession();
  const router = useRouter();
  const [rooms, setRooms] = useState<OpenRoom[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [roomId, setRoomId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const page = await api.game.rooms();
      setRooms(page.rooms);
      setNextCursor(page.nextCursor);
      setListError(null);
    } catch (err) {
      setListError((err as Error).message);
    }
  }, [api]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api.game.rooms(nextCursor);
      setRooms((current) => [...(current ?? []), ...page.rooms]);
      setNextCursor(page.nextCursor);
      setListError(null);
    } catch (err) {
      setListError((err as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  async function create() {
    setError(null);
    try {
      const session = await api.game.create('room');
      router.push(`/play/${session.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function join(id: string) {
    setError(null);
    try {
      const session = await api.game.join(id);
      router.push(`/play/${session.id}`);
    } catch (err) {
      setError((err as Error).message);
      // The room may have filled or started since it was listed.
      void refresh();
    }
  }

  return (
    <Screen>
      <Title>Rooms</Title>
      <Body muted>Everyone plays the same lyrics. Join an open room or create your own.</Body>
      <Button label="Create a room" onPress={create} />
      <ScrollView contentContainerStyle={{ gap: spacing.sm }}>
        {rooms === null ? (
          listError ? null : <Body muted>Looking for rooms…</Body>
        ) : rooms.length === 0 ? (
          <Body muted>No open rooms right now.</Body>
        ) : (
          rooms.map((room) => (
            <Button
              key={room.id}
              label={`Join ${room.hostUsername}'s room · ${room.playerCount}/${room.maxPlayers}`}
              variant="secondary"
              onPress={() => void join(room.id)}
            />
          ))
        )}
        {nextCursor ? (
          <Button
            label={loadingMore ? 'Loading more…' : 'Load more rooms'}
            variant="secondary"
            onPress={() => void loadMore()}
            disabled={loadingMore}
          />
        ) : null}
      </ScrollView>
      <ErrorText>{listError}</ErrorText>
      <TextInput
        style={styles.input}
        placeholder="Or enter a room id"
        placeholderTextColor={colors.muted}
        accessibilityLabel="Room id"
        value={roomId}
        onChangeText={setRoomId}
        autoCapitalize="none"
      />
      <Button label="Join by id" variant="secondary" onPress={() => void join(roomId.trim())} disabled={!roomId.trim()} />
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}
