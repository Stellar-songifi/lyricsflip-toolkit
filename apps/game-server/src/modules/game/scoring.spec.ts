import { Difficulty } from '../lyrics/entities/lyric.entity';
import { classifyGuess, GuessOutcome, MAX_SPEED_BONUS, scoreGuess } from './scoring';

describe('classifyGuess', () => {
  it('matches an exact guess, case- and punctuation-insensitive', () => {
    expect(classifyGuess('Thrift Shop', 'thrift shop')).toBe(GuessOutcome.CORRECT);
    expect(classifyGuess("thrift-shop!", 'Thrift Shop')).toBe(GuessOutcome.CORRECT);
  });

  it('classifies a near-miss as partial', () => {
    expect(classifyGuess('Thrift Shp', 'Thrift Shop')).toBe(GuessOutcome.PARTIAL);
  });

  it('classifies an unrelated guess as a miss', () => {
    expect(classifyGuess('Bohemian Rhapsody', 'Thrift Shop')).toBe(GuessOutcome.MISS);
  });

  it('treats an empty guess as a miss', () => {
    expect(classifyGuess('', 'Thrift Shop')).toBe(GuessOutcome.MISS);
  });
});

describe('minimum partial-match length (issue #300)', () => {
  it('scores distinct one-letter answers as a miss', () => {
    expect(classifyGuess('a', 'b')).toBe(GuessOutcome.MISS);
    expect(classifyGuess('x', 'y')).toBe(GuessOutcome.MISS);
    expect(scoreGuess('a', 'b', Difficulty.EASY, 0).points).toBe(0);
  });

  it('keeps an exact short title correct', () => {
    expect(classifyGuess('Я', 'я')).toBe(GuessOutcome.CORRECT);
    expect(classifyGuess('夜', '夜')).toBe(GuessOutcome.CORRECT);
    expect(classifyGuess('Up', 'up')).toBe(GuessOutcome.CORRECT);
  });

  it('awards partial credit for a one-edit five-letter answer', () => {
    expect(classifyGuess('Thrif', 'Thrift')).toBe(GuessOutcome.PARTIAL);
    expect(classifyGuess('Гории', 'Горит')).toBe(GuessOutcome.PARTIAL);
    expect(classifyGuess('夜に駆けろ', '夜に駆ける')).toBe(GuessOutcome.PARTIAL);
    expect(classifyGuess('احبكم', 'احبكن')).toBe(GuessOutcome.PARTIAL);
  });

  it('refuses near-miss credit below the threshold, in any script', () => {
    // Four code points: one edit is 25% of the target, above the 20% ratio.
    expect(classifyGuess('Гори', 'Горь')).toBe(GuessOutcome.MISS);
    expect(classifyGuess('夜に駆', '夜に走')).toBe(GuessOutcome.MISS);
    expect(classifyGuess('حبك', 'حبى')).toBe(GuessOutcome.MISS);
    expect(classifyGuess('ab', 'ac')).toBe(GuessOutcome.MISS);
  });
});

describe('scoreGuess', () => {
  it('awards 100 points for a correct easy guess with no streak', () => {
    const result = scoreGuess('Thrift Shop', 'Thrift Shop', Difficulty.EASY, 0);
    expect(result.outcome).toBe(GuessOutcome.CORRECT);
    expect(result.points).toBe(100);
  });

  it('applies the streak bonus on top of a correct guess', () => {
    const result = scoreGuess('Thrift Shop', 'Thrift Shop', Difficulty.EASY, 3);
    expect(result.points).toBe(125);
  });

  it('applies the difficulty multiplier', () => {
    const result = scoreGuess('Thrift Shop', 'Thrift Shop', Difficulty.HARD, 0);
    expect(result.points).toBe(200);
  });

  it('awards 0 points for a miss', () => {
    const result = scoreGuess('nonsense', 'Thrift Shop', Difficulty.MEDIUM, 5);
    expect(result.outcome).toBe(GuessOutcome.MISS);
    expect(result.points).toBe(0);
  });
});

describe('aliases and featured artists (issue #92)', () => {
  it('scores a recorded alias the same as the canonical name', () => {
    const options = { aliases: ['Weeknd'], isArtist: true };
    expect(scoreGuess('weeknd', 'The Weeknd', Difficulty.EASY, 0, options)).toEqual(
      scoreGuess('The Weeknd', 'The Weeknd', Difficulty.EASY, 0, options),
    );
    expect(classifyGuess('Tupac', '2Pac', { aliases: ['Tupac'] })).toBe(GuessOutcome.CORRECT);
  });

  it('applies the distance tolerance to aliases', () => {
    expect(classifyGuess('Tupak', '2Pac', { aliases: ['Tupac'] })).toBe(GuessOutcome.PARTIAL);
  });

  it.each([
    'Travis Scott ft. Drake',
    'Travis Scott feat. Drake',
    'Travis Scott (featuring Drake)',
    'Travis Scott ft.Drake',
  ])('ignores the featured credit in "%s", on either side', (credited) => {
    expect(classifyGuess(credited, 'Travis Scott', { isArtist: true })).toBe(GuessOutcome.CORRECT);
    expect(classifyGuess('Travis Scott', credited, { isArtist: true })).toBe(GuessOutcome.CORRECT);
  });

  it('leaves names that merely contain "ft" alone', () => {
    expect(classifyGuess('Daft Punk', 'Daft Punk', { isArtist: true })).toBe(GuessOutcome.CORRECT);
    expect(classifyGuess('Little', 'Little Feat', { isArtist: true })).toBe(GuessOutcome.MISS);
  });
});

describe('speed bonus (issue #93)', () => {
  const score = (elapsedMs: number, guess = 'Thrift Shop') =>
    scoreGuess(guess, 'Thrift Shop', Difficulty.HARD, 0, {
      timing: { elapsedMs, windowMs: 20_000 },
    }).points;

  it('decays from the cap to nothing and never exceeds it', () => {
    expect(score(-500)).toBe(200 + MAX_SPEED_BONUS);
    expect(score(10_000)).toBe(200 + MAX_SPEED_BONUS / 2);
    expect(score(30_000)).toBe(200);
  });

  it('pays nothing extra for a partial guess', () => {
    expect(score(0, 'Thrift Shp')).toBe(100);
  });
});

describe('non-Latin titles and artists (issue #36)', () => {
  it.each([
    ['Cyrillic', 'Гори'],
    ['Japanese', '夜に駆ける'],
    ['Arabic', 'ديسباسيتو (ريمكس)'],
    ['emoji', '🔥🔥🔥'],
  ])('scores an exact %s guess as correct', (_script, title) => {
    expect(classifyGuess(title, title)).toBe(GuessOutcome.CORRECT);
  });

  it('is case-insensitive in Cyrillic and still folds Latin diacritics', () => {
    expect(classifyGuess('гори', 'ГОРИ')).toBe(GuessOutcome.CORRECT);
    expect(classifyGuess('beyonce', 'Beyoncé')).toBe(GuessOutcome.CORRECT);
  });

  it('measures typos in code points, not UTF-16 units', () => {
    expect(classifyGuess('夜に駆け', '夜に駆ける')).toBe(GuessOutcome.PARTIAL);
    expect(classifyGuess('Latin guess', 'Гори')).toBe(GuessOutcome.MISS);
  });
});
