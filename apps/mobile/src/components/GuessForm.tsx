import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import { Body, Button, styles } from './ui';
import { clearGuessDraft, loadGuessDraft, saveGuessDraft } from '../lib/guess-draft';
import { colors, spacing } from '../lib/theme';

/**
 * A song title or artist guess. The draft is kept until the server
 * acknowledges it, so a failed or offline submit can be retried by hand.
 * Reconnecting never sends a guess on its own.
 */
export function GuessForm({
  onGuess,
  disabled,
  sessionId,
  round,
  online = true,
}: {
  onGuess: (guess: string) => Promise<void>;
  disabled?: boolean;
  /** Scopes the saved draft to one session and round (or card). */
  sessionId?: string;
  round?: number | string;
  online?: boolean;
}) {
  const [guess, setGuess] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const scope = sessionId !== undefined && round !== undefined ? `${sessionId}:${round}` : null;

  useEffect(() => {
    let active = true;
    setFailed(false);
    if (!scope) {
      setGuess('');
      return;
    }
    void loadGuessDraft().then((draft) => {
      if (!active) return;
      const matches = draft !== null && `${draft.sessionId}:${draft.round}` === scope;
      setGuess(matches ? draft.text : '');
      if (!matches) void clearGuessDraft();
    });
    return () => {
      active = false;
    };
  }, [scope]);

  function change(text: string) {
    setGuess(text);
    setFailed(false);
    if (sessionId !== undefined && round !== undefined) {
      void saveGuessDraft({ sessionId, round, text });
    }
  }

  async function submit() {
    const text = guess.trim();
    if (!text) return;
    setBusy(true);
    setFailed(false);
    try {
      await onGuess(text);
      setGuess('');
      setFailed(false);
      void clearGuessDraft();
    } catch {
      // Keep the draft for this card; the player retries by hand.
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: spacing.sm }}>
      <TextInput
        style={styles.input}
        placeholder="Song title or artist"
        placeholderTextColor={colors.muted}
        value={guess}
        onChangeText={change}
        onSubmitEditing={submit}
        editable={!disabled && !busy}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="send"
        accessibilityLabel="Your guess"
      />
      <Button label="Guess" onPress={submit} busy={busy} disabled={disabled || !guess.trim()} />
      {failed && guess.trim() ? (
        <>
          <Body muted>Your guess was not sent. It is saved for this round.</Body>
          <Button
            label="Retry guess"
            variant="secondary"
            onPress={submit}
            busy={busy}
            disabled={disabled || !online || !guess.trim()}
          />
        </>
      ) : null}
    </View>
  );
}
