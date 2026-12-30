import { describe, expect, it } from 'vitest';
import { questionProblem } from './quizProtocol';
import { canPaste, forNextTime, lopsidedRound, parsePasted, pointsPerPlayer, questionName, resultsCsv, whatsLeft, type QuizListItem } from './quizzes';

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

describe('pasting the newer rounds', () => {
  it('reads clues, then the answer', () => {
    const [q, short] = parsePasted('1. Qwirkle | Hanabi | Dominion | Kingdomino | Award winners / Spiel des Jahres\nOnly\tTwo', 'link');
    expect(q).toMatchObject({ answer: 'Award winners', accept: ['Spiel des Jahres'], data: { clues: ['Qwirkle', 'Hanabi', 'Dominion', 'Kingdomino'] } });
    expect(questionProblem('link', q)).toBeNull();
    expect(questionProblem('link', short)).toBe('Add 2 more clues');
    expect(parsePasted('Rat\tOx\tTiger\tRabbit', 'sequence')[0]).toMatchObject({ answer: 'Rabbit', data: { clues: ['Rat', 'Ox', 'Tiger'] } });
  });
  it('reads answers for missing vowels, with or without what kind of thing they are', () => {
    expect(parsePasted('Board games: Ticket to Ride\nCarcassonne\nRivers | Brahmaputra', 'missing_vowels').map((q) => [q.prompt, q.answer])).toEqual([['Board games', 'Ticket to Ride'], ['', 'Carcassonne'], ['Rivers', 'Brahmaputra']]);
  });
  it('reads numbers', () => {
    expect(parsePasted('How tall is it, in metres? - 828\nHow many?\nA: 1,200', 'nearest').map((q) => [q.prompt, q.answer])).toEqual([['How tall is it, in metres?', '828'], ['How many?', '1,200']]);
  });
  it('reads four lines as a wall, and starts another after that', () => {
    const lines = ['Catan resources: Brick, Ore, Wool, Grain', '2. Cluedo weapons: Rope, Dagger, Spanner, Candlestick', 'Monopoly tokens\tIron\tBoot\tThimble\tTop hat', 'Roads | Brigade | Residency | Richmond | Cunningham', 'Rivers: Ganga'];
    const [wall, next, ...rest] = parsePasted(lines.join('\n'), 'wall');
    expect(wall.data.groups!.map((g) => [g.link, g.words[3]])).toEqual([['Catan resources', 'Grain'], ['Cluedo weapons', 'Candlestick'], ['Monopoly tokens', 'Top hat'], ['Roads', 'Cunningham']]);
    expect([questionProblem('wall', wall), rest]).toEqual([null, []]);
    expect(next.data.groups![0]).toEqual({ link: 'Rivers', accept: [], words: ['Ganga', '', '', ''] });
    expect(questionProblem('wall', next)).not.toBeNull();
  });
  it('reads questions to pounce on like any other', () => {
    expect(parsePasted('Who wrote Gitanjali? - Tagore\nFirst metro?\nA: Kolkata / Calcutta', 'pounce').map((q) => [q.prompt, q.answer, q.accept])).toEqual([['Who wrote Gitanjali?', 'Tagore', []], ['First metro?', 'Kolkata', ['Calcutta']]]);
  });
  it('leaves clue boards to the board', () => { expect([canPaste('clue_board'), canPaste('link')]).toEqual([false, true]); });
  it('names a question by what identifies it', () => {
    const [q] = parsePasted('Board games: Azul Summer', 'missing_vowels');
    expect([questionName(q, 'missing_vowels'), questionName({ ...q, answer: '', prompt: '' }, 'open')]).toEqual(['Azul Summer', 'New question']);
  });
  it('says which round needs a subject name', () => {
    expect(whatsLeft({ rounds: 2, needs_round: { number: 2, questions: 5, unfinished: 0, problem: 'Name subject 4' } } as unknown as QuizListItem)).toBe('Round 2 has a subject with no name');
  });
});

describe('how the points spread', () => {
  const round = (answer_mode: 'phones' | 'buzz', points_right: number, n: number) => ({
    answer_mode, config: { points_right, points_wrong: 0, seconds: 30, speed_bonus: false }, questions: Array(n).fill({ data: {} }),
  }) as never;
  it('shares out buzzer points between everyone', () => {
    expect(pointsPerPlayer(round('phones', 10, 8), 8)).toBe(80);
    expect(pointsPerPlayer(round('buzz', 10, 8), 8)).toBe(10);
  });
  it('counts a clue board by its squares, and clues by the first one', () => {
    const base = { points_right: 10, points_wrong: 0, seconds: 20, speed_bonus: false };
    const square = (row: number) => ({ data: { col: 0, row } });
    expect(pointsPerPlayer({ type: 'clue_board', answer_mode: 'buzz', config: { ...base, values: [10, 20, 30, 40, 50] }, questions: [square(0), square(4)] } as never, 2)).toBe(30);
    expect(pointsPerPlayer({ type: 'link', answer_mode: 'phones', config: { ...base, ladder: [50, 30, 20, 10] }, questions: [{ data: {} }, { data: {} }] } as never, 8)).toBe(100);
    // Only the closest scores, even though everyone answers.
    expect(pointsPerPlayer({ type: 'nearest', answer_mode: 'phones', config: base, questions: Array(8).fill({ data: {} }) } as never, 8)).toBe(10);
  });
  it('spots a round that would decide the night', () => {
    expect(lopsidedRound([80, 940, 200, 100])).toBe(1);
    expect(lopsidedRound([100, 100, 120])).toBe(-1);
    expect(lopsidedRound([100])).toBe(-1);
    expect(lopsidedRound([100, 0])).toBe(-1);
  });
});

describe('after the quiz', () => {
  const stat = (round: number, number: number, right: number, of: number, mode: 'phones' | 'buzz' | 'aloud' = 'phones') => ({ round, number, right, of, mode });
  it('says what was too hard and what was too easy', () => {
    expect(forNextTime([stat(0, 1, 0, 5), stat(0, 2, 3, 5), stat(0, 3, 0, 5), stat(0, 4, 0, 5), stat(1, 1, 5, 5), stat(1, 2, 1, 1), stat(2, 1, 1, 1, 'buzz'), stat(2, 2, 0, 5, 'buzz'), stat(2, 3, 0, 0)]))
      .toEqual({ nobody: ['Round 1, questions 1, 3 and 4', 'Round 3, question 2'], everybody: ['Round 2, question 1'] });
  });
  it('downloads the scores, with nothing a spreadsheet would run', () => {
    const row = { position: 1, place: 1, total: 15, round_points: [20, -5], piece: null, colour: 0, members: 1, public_name: null };
    const csv = resultsCsv(['Warm-up', 'Rivers, lakes'], [{ ...row, name: '=HYPERLINK("http://x")' }, { ...row, name: 'Zoë', round_points: [20] }]);
    expect(csv.slice(1).split('\r\n')).toEqual(['Place,Name,People,Warm-up,"Rivers, lakes",Total', `1,"'=HYPERLINK(""http://x"")",1,20,-5,15`, '1,Zoë,1,20,0,15', '']);
  });
});
