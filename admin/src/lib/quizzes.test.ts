import { describe, expect, it } from 'vitest';
import { lopsidedRound, parsePasted, pointsPerPlayer } from './quizzes';

const open = (text: string) => parsePasted(text, 'open').map((q) => [q.prompt, q.answer, q.accept]);

describe('parsePasted', () => {
  it('reads the ways people write questions', () => {
    expect(open('What is the currency of Japan? - Yen')).toEqual([['What is the currency of Japan?', 'Yen', []]]);
    expect(open('What is the currency of Japan?\tYen\tsome other column')).toEqual([['What is the currency of Japan?', 'Yen', []]]);
    expect(open('What is the currency of Japan? Yen')).toEqual([['What is the currency of Japan?', 'Yen', []]]);
    expect(open('1. Which river runs through Budapest? | Danube / The Danube')).toEqual([['Which river runs through Budapest?', 'Danube', ['The Danube']]]);
    expect(open('The Eternal City - Rome')).toEqual([['The Eternal City', 'Rome', []]]);
    expect(open('A well-known Spider-Man foe – Doctor Octopus')).toEqual([['A well-known Spider-Man foe', 'Doctor Octopus', []]]);
    expect(open('Capital of Peru\tLima')).toEqual([['Capital of Peru', 'Lima', []]]);
    expect(open('Q: Who wrote Gitanjali?\nA: Tagore; Rabindranath Tagore')).toEqual([['Who wrote Gitanjali?', 'Tagore', ['Rabindranath Tagore']]]);
  });
  it('keeps a question it found no answer for, so it can be fixed', () => {
    expect(open('Which Indian city got the first metro?\n\n   \nBest city?  Bengaluru')).toEqual([['Which Indian city got the first metro?', '', []], ['Best city?', 'Bengaluru', []]]);
  });
  it("isn't fooled by a year at the start", () => {
    expect(open('1983 was the year India won what? - The World Cup')).toEqual([['1983 was the year India won what?', 'The World Cup', []]]);
  });
  it('reads options, with a star on the right one', () => {
    expect(parsePasted('How many train cars? | 40 | *45 | 50\nWhich first?\tAzul*\tCascadia\nNo star? | a | b', 'multiple_choice').map((q) => [q.prompt, q.data]))
      .toEqual([
        ['How many train cars?', { options: ['40', '45', '50'], correct: 1 }],
        ['Which first?', { options: ['Azul', 'Cascadia'], correct: 0 }],
        ['No star?', { options: ['a', 'b'], correct: null }],
      ]);
  });
});

describe('how the points spread', () => {
  const round = (answer_mode: 'phones' | 'buzz', points_right: number, n: number) => ({
    answer_mode, config: { points_right, points_wrong: 0, seconds: 30, speed_bonus: false }, questions: Array(n).fill(null),
  }) as never;
  it('shares out buzzer points between everyone', () => {
    expect(pointsPerPlayer(round('phones', 10, 8), 8)).toBe(80);
    expect(pointsPerPlayer(round('buzz', 10, 8), 8)).toBe(10);
  });
  it('spots a round that would decide the night', () => {
    expect(lopsidedRound([80, 940, 200, 100])).toBe(1);
    expect(lopsidedRound([100, 100, 120])).toBe(-1);
    expect(lopsidedRound([100])).toBe(-1);
    expect(lopsidedRound([100, 0])).toBe(-1);
  });
});
