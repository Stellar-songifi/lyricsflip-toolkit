import { headToHeadResult } from './match-result';

describe('headToHeadResult', () => {
  it('picks the higher score', () => {
    expect(headToHeadResult(['a', 'b'], { a: 30, b: 10 })).toEqual({ winnerId: 'a' });
    expect(headToHeadResult(['a', 'b'], { a: 5, b: 12 })).toEqual({ winnerId: 'b' });
  });

  it('calls equal scores a draw', () => {
    expect(headToHeadResult(['a', 'b'], { a: 7, b: 7 })).toEqual({ draw: true });
    expect(headToHeadResult(['a', 'b'], {})).toEqual({ draw: true });
  });

  it('treats a missing score as zero', () => {
    expect(headToHeadResult(['a', 'b'], { b: 1 })).toEqual({ winnerId: 'b' });
  });

  it('ignores scores of anyone outside the match', () => {
    expect(headToHeadResult(['a', 'b'], { a: 1, b: 2, mallory: 99 })).toEqual({ winnerId: 'b' });
  });

  it('needs exactly two players', () => {
    expect(() => headToHeadResult(['a'], { a: 1 })).toThrow(/two players/);
    expect(() => headToHeadResult(['a', 'b', 'c'], {})).toThrow(/two players/);
  });

  it('rejects duplicate participant ids', () => {
    expect(() => headToHeadResult(['a', 'a'], { a: 1 })).toThrow(/distinct players/);
    expect(() => headToHeadResult(['a', 'a'], {})).toThrow(/distinct players/);
  });

  it('rejects non-finite or invalid recorded scores', () => {
    expect(() => headToHeadResult(['a', 'b'], { a: Number.NaN, b: 1 })).toThrow(/Invalid recorded score/);
    expect(() => headToHeadResult(['a', 'b'], { a: 1, b: Number.POSITIVE_INFINITY })).toThrow(
      /Invalid recorded score/,
    );
    expect(() => headToHeadResult(['a', 'b'], { a: -1, b: 0 })).toThrow(/Invalid recorded score/);
    expect(() =>
      headToHeadResult(['a', 'b'], { a: '3' as unknown as number, b: 1 }),
    ).toThrow(/Invalid recorded score/);
  });

  it('ignores extra keys, including invalid ones, outside the match', () => {
    expect(() =>
      headToHeadResult(['a', 'b'], { a: 1, b: 2, mallory: Number.NaN, extra: -5 }),
    ).not.toThrow();
    expect(headToHeadResult(['a', 'b'], { a: 1, b: 2, mallory: Number.NaN })).toEqual({
      winnerId: 'b',
    });
  });
});
