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
    id: 'quiz', name: 'Side Quest', theme: 'Useless trivia', look: 'felt', play_as: 'solo', question_on_phones: true,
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
