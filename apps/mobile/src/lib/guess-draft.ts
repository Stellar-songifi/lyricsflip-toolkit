import { secureStore } from './secure-store';

/** An unsent guess, scoped to the session and round it was typed for. */
export interface GuessDraft {
  sessionId: string;
  round: number | string;
  text: string;
}

const DRAFT_KEY = 'lyricsflip.guess-draft';

export async function loadGuessDraft(): Promise<GuessDraft | null> {
  try {
    const raw = await secureStore.get(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GuessDraft>;
    if (
      typeof parsed.sessionId !== 'string' ||
      (typeof parsed.round !== 'number' && typeof parsed.round !== 'string') ||
      typeof parsed.text !== 'string'
    ) {
      return null;
    }
    return { sessionId: parsed.sessionId, round: parsed.round, text: parsed.text };
  } catch {
    return null;
  }
}

export async function saveGuessDraft(draft: GuessDraft): Promise<void> {
  try {
    await secureStore.set(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // A draft is best-effort; losing it must never break play.
  }
}

export async function clearGuessDraft(): Promise<void> {
  try {
    await secureStore.delete(DRAFT_KEY);
  } catch {
    // Ignore: the draft is best-effort.
  }
}
