// Tests only: a small quiz with every way of answering.
import type { QuizContent, QuizQuestion, QuizRound } from './protocol';

let n = 0;
const q = (o: Partial<QuizQuestion>): QuizQuestion => ({ id: `q${++n}`, prompt: 'A question?', answer: '', accept: [], image_url: null, note: null, data: {}, ...o });

export function testContent(): QuizContent {
  n = 0;
  const round = (o: Partial<QuizRound>): QuizRound => ({
    id: `r${n}`, type: 'open', answer_mode: 'phones', title: null, questions: [],
    config: { points_right: 10, points_wrong: 0, seconds: 30, speed_bonus: false }, ...o,
  });
  return {
    id: 'quiz', name: 'Side Quest', theme: 'Useless trivia', look: 'felt', play_as: 'solo', question_on_phones: true, tie_break: null,
    rounds: [
      round({ type: 'multiple_choice', config: { points_right: 10, points_wrong: 0, seconds: 20, speed_bonus: false }, questions: [
        q({ prompt: 'How many train cars?', answer: 'Forty-five', data: { options: ['Forty', 'Forty-five', 'Fifty'], correct: 1 }, note: 'SECRET-NOTE-1' }),
        q({ prompt: 'Which came first?', answer: 'Azul', data: { options: ['Azul', 'Cascadia'], correct: 0 } }),
      ] }),
      round({ questions: [
        q({ prompt: 'Most time zones?', answer: 'France', accept: ['SECRET-ACCEPT'], note: 'SECRET-NOTE-2' }),
        q({ prompt: 'Which garden?', answer: 'Lalbagh' }),
      ] }),
      round({ answer_mode: 'buzz', config: { points_right: 10, points_wrong: 5, seconds: 30, speed_bonus: false }, questions: [
        q({ prompt: 'Where is Carcassonne?', answer: 'Occitanie', note: 'SECRET-NOTE-3' }),
        q({ prompt: 'Which river?', answer: 'Danube' }),
      ] }),
      round({ answer_mode: 'aloud', questions: [
        q({ prompt: 'Who wrote it?', answer: 'Tagore', note: 'SECRET-NOTE-4' }),
        q({ prompt: 'Currency of Japan?', answer: 'Yen' }),
        q({ prompt: 'Capital of Peru?', answer: 'Lima' }),
      ] }),
    ],
  };
}

/** A team quiz with every round type from phase 2. */
export function teamContent(): QuizContent {
  n = 100;
  const base = { points_right: 10, points_wrong: 0, seconds: 20, speed_bonus: false };
  const round = (o: Partial<QuizRound>): QuizRound => ({ id: `r${n}`, type: 'open', answer_mode: 'phones', title: null, questions: [], config: base, ...o });
  return {
    id: 'team-quiz', name: 'BGC Quiz Night', theme: null, look: 'felt', play_as: 'teams', question_on_phones: true,
    tie_break: { prompt: 'How many tiles in Azul?', answer: '100', unit: 'tiles' },
    rounds: [
      round({
        type: 'clue_board', answer_mode: 'buzz',
        config: { ...base, points_wrong: 0, categories: ['Rivers', 'Bengaluru', '', '', ''], values: [10, 20, 30, 40, 50], lose_value: true },
        questions: [
          q({ prompt: 'CLUE-A', answer: 'Danube', note: 'SECRET-NOTE-A', data: { col: 0, row: 0 } }),
          q({ prompt: 'CLUE-B', answer: 'Zambezi', accept: ['SECRET-ACCEPT'], data: { col: 0, row: 2 } }),
          q({ prompt: 'CLUE-C', answer: 'Lalbagh', data: { col: 1, row: 4, wager: true } }),
        ],
      }),
      round({ type: 'link', config: { ...base, ladder: [50, 30, 20, 10] }, questions: [
        q({ prompt: '', answer: 'Spiel des Jahres winners', note: 'SECRET-NOTE-B', data: { clues: ['Qwirkle', 'Hanabi', 'Dominion', 'Kingdomino'] } }),
      ] }),
      round({ type: 'sequence', config: { ...base, ladder: [50, 30, 20] }, questions: [
        q({ prompt: '', answer: 'Rabbit', data: { clues: ['Rat', 'Ox', 'Tiger'] } }),
      ] }),
      round({ type: 'missing_vowels', answer_mode: 'buzz', config: { ...base, points_wrong: 5 }, questions: [
        q({ prompt: 'Board games', answer: 'Ticket to Ride', data: { puzzle: 'TCK TT RD' } }),
        q({ prompt: 'Board games', answer: 'Carcassonne' }),
      ] }),
      round({ type: 'nearest', questions: [q({ prompt: 'How tall is the Burj Khalifa?', answer: '828', note: 'SECRET-NOTE-C', data: { unit: 'metres' } })] }),
    ],
  };
}
