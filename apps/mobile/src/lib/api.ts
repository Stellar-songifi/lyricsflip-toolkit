/** Typed client for apps/game-server. Every call but sign-in sends the JWT. */

export interface User {
  id: string;
  username: string;
  walletAddress: string | null;
  xp: number;
  level: string;
  correctGuesses: number;
  gamesPlayed: number;
  nextLevel?: { level: string; minXp: number } | null;
}

export interface PublicLyric {
  id: string;
  snippet: string;
  genre: string;
  decade: number;
  /** Unix timestamp (ms) when this round's deadline expires, per the server clock. */
  roundEndsAt?: number;
}

export type GuessOutcome = 'correct' | 'partial' | 'miss';

export interface GuessResult {
  outcome: GuessOutcome;
  pointsAwarded: number;
  streak: number;
  nextLyric: PublicLyric | null;
  sessionStatus: 'waiting' | 'active' | 'finished' | 'cancelled';
}

export interface GameSession {
  id: string;
  mode: 'solo' | 'room' | 'head_to_head';
  status: 'waiting' | 'active' | 'finished' | 'cancelled';
  playerIds: string[];
  /** Seats in a room; null otherwise. */
  maxPlayers?: number | null;
  currentRound: number;
  totalRounds: number;
  scores: Record<string, number>;
  /** True when this player has answered the current round and is waiting. */
  answered?: boolean;
  /** Per-player consecutive-correct count, keyed by userId. */
  currentStreak?: Record<string, number>;
  createdAt?: string;
  /** Unix timestamp (ms) when the current round's deadline expires, per the server clock. */
  roundEndsAt?: number | null;
}

/** Active lyric counts by genre and decade, plus the rounds a session needs. */
export interface LyricAvailability {
  byGenre: Record<string, number>;
  byDecade: Record<number, number>;
  requiredRounds: number;
}

export interface Challenge {
  code: string;
  status: 'pending' | 'accepted' | 'expired' | 'cancelled';
  hostUserId: string;
  stakeAmount: string | null;
  gameSessionId: string | null;
  wagerId: string | null;
  expiresAt: string;
}

export type WagerStatus =
  | 'pending'
  | 'awaiting_stakes'
  | 'staked'
  | 'settling'
  | 'won'
  | 'refunded'
  | 'cancelled'
  | 'failed';

export interface Wager {
  id: string;
  matchId: string;
  playerAId: string;
  playerBId: string;
  stakeAmount: string;
  status: WagerStatus;
  playerAStakedAt: string | null;
  playerBStakedAt: string | null;
  winnerId: string | null;
  settlementTxHash: string | null;
  expiresAt: string | null;
}

/** A room in its lobby with a free seat. */
export interface OpenRoom {
  id: string;
  hostUserId: string;
  hostUsername: string;
  playerCount: number;
  maxPlayers: number;
  createdAt: string;
}

/** One page of open rooms; `nextCursor` is null on the last page. */
export interface OpenRoomsPage {
  rooms: OpenRoom[];
  nextCursor: string | null;
}

export interface DailyView {
  date: string;
  totalPoints: number;
  complete: boolean;
  lyrics: Array<
    PublicLyric & { attempt: { outcome: GuessOutcome; points: number; title: string; artist: string } | null }
  >;
}

export interface Notification {
  id: string;
  type: string;
  message: string;
  read: boolean;
  data: Record<string, unknown> | null;
  createdAt: string;
}

/** GET /notifications is an array today; #108 will add cursor pagination. */
export type NotificationPage = Notification[] | { items: Notification[]; nextCursor: string | null };

/** GET /game/history/page: a keyset page of past matches. */
export interface MatchHistoryPage {
  items: GameSession[];
  nextCursor: string | null;
}

export interface LeaderboardEntry {
  id?: string;
  userId?: string;
  username: string;
  level?: string;
  xp?: number;
  points?: number;
  /** XP earned in the current UTC week (weekly board only). */
  xpThisWeek?: number;
}

/** The signed-in player's own placement, from GET /users/leaderboard/me. */
export interface PersonalRankEntry extends LeaderboardEntry {
  rank: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Machine-readable code from the server body, when it sends one. */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** The daily challenge rolled over to a new UTC day; the view must be refreshed. */
export function isDayChangedError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.code === 'DAY_CHANGED';
}

/** A non-idempotent request was blocked because the device has no connectivity. */
export function isOfflineError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 0;
}

export interface ApiHooks {
  /** Report every final ApiError (used for crash reporting). */
  reportError?: (error: ApiError) => void;
  /** Called on 401, before the error reaches the calling screen. */
  onUnauthorized?: () => void;
  /**
   * Renew the access token after a 401. Resolves true when a fresh token is
   * available and the request should be retried, false when renewal was
   * declined (the session is then cleared via onUnauthorized).
   */
  refreshToken?: () => Promise<boolean>;
  /** When false, writes are blocked rather than sent into a dead connection. */
  isOnline?: () => boolean;
}

const MAX_READ_RETRIES = 2;
const MAX_AUTH_RETRIES = 1;
const RETRY_BASE_MS = 250;

export function createApi(
  baseUrl: string,
  getToken: () => string | null,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = 30_000,
  hooks: ApiHooks = {},
) {
  /** Server clock minus device clock, in ms; null until a response carries a `Date` header. */
  let clockOffsetMs: number | null = null;

  async function request<T>(method: string, path: string, body?: unknown, customTimeoutMs?: number): Promise<T> {
    if (method !== 'GET' && hooks.isOnline && !hooks.isOnline()) {
      throw new ApiError(0, 'You are offline. This action was not sent; try again when you are back online.');
    }

    let authRetries = 0;
    for (let attempt = 0; ; attempt += 1) {
      const controller = new AbortController();
      const effectiveTimeout = customTimeoutMs ?? timeoutMs;
      const timer = setTimeout(() => controller.abort(), effectiveTimeout);
      let retry = false;
      let renew = false;

      try {
        const token = getToken();
        const res = await fetchImpl(`${baseUrl}${path}`, {
          method,
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        });
        const serverDate = res.headers?.get?.('date');
        if (serverDate) {
          const serverMs = Date.parse(serverDate);
          if (!Number.isNaN(serverMs)) clockOffsetMs = serverMs - Date.now();
        }
        const text = await res.text();
        const json = text ? JSON.parse(text) : null;
        if (!res.ok) {
          const message = Array.isArray(json?.message) ? json.message.join(', ') : json?.message;
          throw new ApiError(res.status, message ?? `Request failed (${res.status})`, json?.code);
        }
        return json as T;
      } catch (err: unknown) {
        const failure =
          err instanceof ApiError
            ? err
            : err instanceof Error && (err.name === 'AbortError' || controller.signal.aborted)
              ? new ApiError(408, 'Request timed out')
              : err;
        if (failure instanceof ApiError && failure.status === 401) {
          if (hooks.refreshToken && authRetries < MAX_AUTH_RETRIES) {
            authRetries += 1;
            renew = true;
          } else {
            hooks.onUnauthorized?.();
          }
        }
        // Only idempotent reads are retried; timeouts and 4xx failures are not.
        const retryable =
          failure instanceof ApiError ? failure.status >= 500 : failure instanceof Error;
        if (renew) {
          // Renewal is shared across concurrent 401s; retry once with the new token.
        } else if (method === 'GET' && attempt < MAX_READ_RETRIES && retryable) {
          retry = true;
        } else {
          if (failure instanceof ApiError) hooks.reportError?.(failure);
          throw failure;
        }
      } finally {
        clearTimeout(timer);
      }

      if (renew) {
        const renewed = await hooks.refreshToken!();
        if (!renewed) {
          hooks.onUnauthorized?.();
          throw new ApiError(401, 'Session expired');
        }
        continue;
      }
      if (retry) await new Promise((resolve) => setTimeout(resolve, RETRY_BASE_MS * 2 ** attempt));
    }
  }

  return {
    /** Server clock minus device clock in ms, or 0 before any response has been seen. */
    clockOffsetMs: () => clockOffsetMs ?? 0,
    auth: {
      challenge: (walletAddress: string) =>
        request<{ transactionXdr: string; networkPassphrase: string }>('POST', '/auth/stellar/challenge', {
          walletAddress,
        }),
      verify: (walletAddress: string, signedTransactionXdr: string) =>
        request<{ accessToken: string; refreshToken: string; user: User }>('POST', '/auth/stellar/verify', {
          walletAddress,
          signedTransactionXdr,
        }),
      refresh: (refreshToken: string) =>
        request<{ accessToken: string; refreshToken: string; user: User }>('POST', '/auth/stellar/refresh', {
          refreshToken,
        }),
      logout: (refreshToken: string) =>
        request<{ success: boolean }>('POST', '/auth/stellar/logout', { refreshToken }),
    },
    users: {
      me: () => request<User>('GET', '/users/me'),
      rename: (username: string) => request<User>('PATCH', '/users/me', { username }),
      leaderboard: () => request<LeaderboardEntry[]>('GET', '/users/leaderboard'),
      /** Weekly board: XP earned since Monday 00:00 UTC. */
      weeklyLeaderboard: () => request<LeaderboardEntry[]>('GET', '/users/leaderboard/weekly'),
      myRank: () => request<PersonalRankEntry>('GET', '/users/leaderboard/me'),
    },
    game: {
      create: (mode: 'solo' | 'room', filters?: { genre?: string; decade?: number }) =>
        request<GameSession>('POST', '/game/sessions', { mode, ...filters }),
      /** Active lyric counts by genre and decade for the setup UI. */
      availability: () => request<LyricAvailability>('GET', '/game/lyrics/availability'),
      join: (id: string) => request<GameSession>('POST', `/game/sessions/${id}/join`),
      /** Rooms in their lobby with a free seat, one cursor-paged page at a time. */
      rooms: (cursor?: string) =>
        request<OpenRoomsPage>(
          'GET',
          cursor ? `/game/rooms?cursor=${encodeURIComponent(cursor)}` : '/game/rooms',
        ),
      /** Host only: closes the lobby and starts play. */
      start: (id: string) => request<GameSession>('POST', `/game/sessions/${id}/start`),
      get: (id: string) => request<GameSession>('GET', `/game/sessions/${id}`),
      lyric: (id: string) => request<PublicLyric>('GET', `/game/sessions/${id}/lyric`),
      guess: (sessionId: string, guess: string, round?: number) =>
        request<GuessResult>('POST', '/game/guess', { sessionId, guess, ...(round ? { round } : {}) }),
      /**
       * Keyset page of match history. Pass the previous page's `nextCursor` to
       * continue; the cursor keeps paging stable while new matches finish.
       */
      history: (params?: { cursor?: string; limit?: number }) => {
        const query = new URLSearchParams();
        if (params?.cursor) query.set('cursor', params.cursor);
        if (params?.limit) query.set('limit', String(params.limit));
        const suffix = query.toString();
        return request<MatchHistoryPage>('GET', `/game/history/page${suffix ? `?${suffix}` : ''}`);
      },
    },
    daily: {
      today: () => request<DailyView>('GET', '/daily'),
      guess: (lyricId: string, guess: string, date: string) =>
        request<{ outcome: GuessOutcome; points: number; title: string; artist: string }>('POST', '/daily/guess', {
          lyricId,
          guess,
          date,
        }),
      /** Today's board until the weekly endpoint (#104) lands. */
      leaderboard: () => request<LeaderboardEntry[]>('GET', '/daily/leaderboard'),
    },
    challenges: {
      create: (stakeAmount?: string, opponentUsername?: string) =>
        request<Challenge>('POST', '/challenges', {
          ...(stakeAmount ? { stakeAmount } : {}),
          ...(opponentUsername ? { opponentUsername } : {}),
        }),
      /** The host's live outgoing invitations (pending, or accepted with a match). */
      outgoing: () => request<Challenge[]>('GET', '/challenges'),
      get: (code: string) => request<Challenge>('GET', `/challenges/${encodeURIComponent(code)}`),
      cancel: (code: string) =>
        request<Challenge>('POST', `/challenges/${encodeURIComponent(code)}/cancel`),
      accept: (code: string) =>
        request<{ gameSessionId: string; wagerId: string | null }>(
          'POST',
          `/challenges/${encodeURIComponent(code)}/accept`,
        ),
      /** Challenges a finished match's opponent again, or returns their rematch. */
      rematch: (sessionId: string) => request<Challenge>('POST', '/challenges/rematch', { sessionId }),
    },
    wagers: {
      /** The wager for one match, or `null`. */
      forMatch: async (matchId: string) => {
        const page = await request<{ items: Wager[] }>('GET', `/wagers?matchId=${encodeURIComponent(matchId)}`);
        return page.items[0] ?? null;
      },
      get: (id: string) => request<Wager>('GET', `/wagers/${id}`),
      stakeTransaction: (id: string) =>
        request<{ transaction: { transactionXdr: string; networkPassphrase: string } | null }>(
          'POST',
          `/wagers/${id}/stake-transaction`,
        ),
      stake: (id: string, signedTransactionXdr?: string) =>
        request<Wager>('POST', `/wagers/${id}/stake`, signedTransactionXdr ? { signedTransactionXdr } : {}),
      cancel: (id: string) => request<Wager>('POST', `/wagers/${id}/cancel`),
    },
    faucet: {
      info: () =>
        request<{ enabled: boolean; asset: string | null; amount: string | null; rpcUrl: string | null; networkPassphrase: string | null }>(
          'GET',
          '/faucet',
          undefined,
          10_000,
        ),
      claim: () => request<{ txHash: string; amount: string }>('POST', '/faucet', undefined, 10_000),
    },
    notifications: {
      /** Query params are ignored by today's server; #108 can page/filter them. */
      list: (params?: { cursor?: string; unreadOnly?: boolean }) => {
        const query = new URLSearchParams();
        if (params?.cursor) query.set('cursor', params.cursor);
        if (params?.unreadOnly) query.set('unread', 'true');
        const suffix = query.toString();
        return request<NotificationPage>('GET', `/notifications${suffix ? `?${suffix}` : ''}`);
      },
      markRead: (id: string) => request<{ id: string; read: boolean }>('POST', `/notifications/${id}/read`),
    },
    push: {
      register: (token: string, platform: 'ios' | 'android') =>
        request<{ token: string }>('POST', '/push-tokens', { token, platform }),
      unregister: (token: string) =>
        request<void>('DELETE', `/push-tokens/${encodeURIComponent(token)}`),
    },
  };
}

export type Api = ReturnType<typeof createApi>;
