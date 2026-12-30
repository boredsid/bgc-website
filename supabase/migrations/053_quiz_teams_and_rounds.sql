-- 053_quiz_teams_and_rounds.sql
--
-- Quizzes, phase 2: five more kinds of round, and a question for breaking ties.
-- Teams need nothing here. Everyone starts on their own and becomes a team when
-- somebody joins them, so there is no setting for it. That makes 051's play_as
-- column wrong as well as unused (every row still has its default), and it goes.
--
--   clue_board      Five subjects, five values. Squares are quiz_questions with
--                   data { col, row }; the round's config holds the subjects.
--   link            Four clues, one at a time: data { clues: [4] }.
--   sequence        Three clues, and what comes fourth: data { clues: [3] }.
--   missing_vowels  The answer with its vowels taken out: data { puzzle }.
--   nearest         Closest number wins: the answer is the number, data { unit }.

alter table public.quiz_rounds drop constraint if exists quiz_rounds_type_check;
alter table public.quiz_rounds add constraint quiz_rounds_type_check
  check (type in ('multiple_choice', 'open', 'clue_board', 'link', 'sequence', 'missing_vowels', 'nearest'));

-- { prompt, answer, unit }. Null uses the Worker's own question.
alter table public.quizzes add column if not exists tie_break jsonb
  check (tie_break is null or jsonb_typeof(tie_break) = 'object');

-- quiz_copy again, now with the tie-break question.
create or replace function public.quiz_copy(p_quiz_id uuid, p_name text, p_actor text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new uuid;
  v_round record;
  v_new_round uuid;
begin
  insert into public.quizzes (name, theme, look, question_on_phones, tie_break, created_by, updated_by)
  select p_name, theme, look, question_on_phones, tie_break, p_actor, p_actor
    from public.quizzes where id = p_quiz_id
  returning id into v_new;
  if v_new is null then raise exception 'quiz_not_found'; end if;

  for v_round in select * from public.quiz_rounds where quiz_id = p_quiz_id order by position loop
    insert into public.quiz_rounds (quiz_id, position, type, answer_mode, title, config)
    values (v_new, v_round.position, v_round.type, v_round.answer_mode, v_round.title, v_round.config)
    returning id into v_new_round;
    insert into public.quiz_questions (round_id, position, prompt, answer, accept, image_url, note, data)
    select v_new_round, position, prompt, answer, accept, image_url, note, data
      from public.quiz_questions where round_id = v_round.id;
  end loop;
  return v_new;
end;
$$;

alter table public.quizzes drop column if exists play_as;

-- create or replace keeps existing grants, but a fresh database needs them.
revoke all on function public.quiz_copy(uuid, text, text) from public, anon, authenticated;
grant execute on function public.quiz_copy(uuid, text, text) to service_role;
