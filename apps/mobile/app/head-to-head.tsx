import { useEffect, useState } from 'react';
import { Share, TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import { toStroops } from '@lyricsflip-toolkit/sdk';
import { Body, Button, ErrorText, Screen, Title, styles } from '../src/components/ui';
import type { Challenge } from '../src/lib/api';
import { useSession } from '../src/lib/session';
import { colors } from '../src/lib/theme';

export default function HeadToHead() {
  const { api } = useSession();
  const router = useRouter();
  const [stake, setStake] = useState('');
  const [opponent, setOpponent] = useState('');
  const [code, setCode] = useState('');
  const [mine, setMine] = useState<Challenge | null>(null);
  const [outgoing, setOutgoing] = useState<Challenge[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Host: wait for the opponent to accept, then go to the match.
  useEffect(() => {
    if (!mine) return;
    const timer = setInterval(async () => {
      const latest = await api.challenges.get(mine.code).catch(() => null);
      if (latest?.status === 'accepted' && latest.gameSessionId) {
        clearInterval(timer);
        router.replace(`/match/${latest.gameSessionId}`);
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [mine, api, router]);

  // Host: load live outgoing invitations so a pending one can be resumed after
  // reopening the app, and an accepted one leads straight to the match.
  useEffect(() => {
    let active = true;
    api.challenges
      .outgoing()
      .then((list) => {
        if (active) setOutgoing(list);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  async function cancelInvite(code: string) {
    setError(null);
    try {
      await api.challenges.cancel(code);
      setOutgoing((list) => list.filter((item) => item.code !== code));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function create() {
    setError(null);
    try {
      const stakeAmount = stake.trim() ? toStroops(stake.trim()) : undefined;
      setMine(await api.challenges.create(stakeAmount, opponent.trim() || undefined));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (mine) {
    const link = Linking.createURL(`challenge/${mine.code}`);
    return (
      <Screen>
        <Title>Code {mine.code}</Title>
        <Body muted>Waiting for your opponent to accept…</Body>
        <Button label="Share invite" onPress={() => void Share.share({ message: `Play me on LyricsFlip: ${link}` })} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Title>Head-to-head</Title>
      <Body muted>Stakes use a free testnet token. Leave the stake empty for a friendly match.</Body>
      <TextInput
        style={styles.input}
        placeholder="Stake (test tokens), optional"
        placeholderTextColor={colors.muted}
        accessibilityLabel="Stake in test tokens"
        keyboardType="decimal-pad"
        value={stake}
        onChangeText={setStake}
      />
      <TextInput
        style={styles.input}
        placeholder="Opponent username, optional"
        placeholderTextColor={colors.muted}
        accessibilityLabel="Opponent username"
        autoCapitalize="none"
        value={opponent}
        onChangeText={setOpponent}
      />
      <Button label="Create challenge" onPress={create} />
      {outgoing.length > 0 && (
        <>
          <Body muted>Your open invitations</Body>
          {outgoing.map((invite) => (
            <Body key={invite.code}>
              {invite.code}
              {invite.status === 'accepted' && invite.gameSessionId
                ? ' · accepted'
                : ` · expires ${new Date(invite.expiresAt).toLocaleTimeString()}`}
            </Body>
          ))}
          {outgoing.map((invite) =>
            invite.status === 'accepted' && invite.gameSessionId ? (
              <Button
                key={`resume-${invite.code}`}
                label={`Go to match (${invite.code})`}
                onPress={() => router.push(`/match/${invite.gameSessionId}`)}
              />
            ) : (
              <Button
                key={`resume-${invite.code}`}
                label={`Resume ${invite.code}`}
                variant="secondary"
                onPress={() => setMine(invite)}
              />
            ),
          )}
          {outgoing
            .filter((invite) => invite.status === 'pending')
            .map((invite) => (
              <Button
                key={`cancel-${invite.code}`}
                label={`Cancel ${invite.code}`}
                variant="secondary"
                onPress={() => void cancelInvite(invite.code)}
              />
            ))}
        </>
      )}
      <TextInput
        style={styles.input}
        placeholder="Have a code?"
        placeholderTextColor={colors.muted}
        accessibilityLabel="Challenge code"
        autoCapitalize="characters"
        value={code}
        onChangeText={setCode}
      />
      <Button
        label="Open challenge"
        variant="secondary"
        disabled={!code.trim()}
        onPress={() => router.push(`/challenge/${code.trim().toUpperCase()}`)}
      />
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}
