# Quiz organiser

**Date:** 2026-12-30
**Status:** Approved 2026-12-30. Phase 1 is live since 2026-12-30 (migration 051, Worker, site and Admin). Phase 2 is live since the same day (migration 053). Phase 3 is built and tested locally on the `quiz-phase-3` branch, not deployed: migration 054, the Worker, the site and Admin still have to go out, in that order.
**Designs:** [BGC quiz organiser canvas](https://claude.ai/artifact/7i1fHJ2eeCcG1ifD9fdj33). Start with the first board, which you can click through.

## Goal

An admin writes a quiz made of themed rounds, attaches it to an event, and runs it live. Three surfaces change together: a big screen, each player's phone, and the host's controls. It works on a projector at a café and on a shared window on Google Meet.

The first real use could be **Side Quest: Quiz Night on Thursday 7 January 2027** (online, 16 seats, Google Meet). The build order below is arranged so that phase 1 covers it.

---

## 1. The idea everything hangs on

What a question looks like and **how people answer it** are two separate settings.

| How people answer | Phones | Host | Big screen |
|---|---|---|---|
| **Everyone, on phones** | Tap or type at the same time | Closes answers, then judges only the close calls | Who has answered, then everyone's answers |
| **First to buzz** | A buzzer. The answer is spoken | Taps right or wrong | Who buzzed first, and who is next in line |
| **Out loud, in turn** | Nothing to press. Shows whose turn it is | Taps right, wrong, or pass | Whose turn it is |

So "free text" can be typed by everyone or said out loud, with the same questions. The host can switch a round to "out loud" in the middle of a quiz, which is also the fallback when the wi-fi fails.

### Round types

| Round | From your list | Answers by | Starting points |
|---|---|---|---|
| Multiple choice | Multiple choice | Phones | 10 |
| Type the answer | Free text | Phones | 10 |
| Round the room | Free text, answered live | Out loud | 10, then it passes on |
| Buzzer | Buzzer | Buzz | 10, or lose 5. A hidden picture starts at 50 and drops |
| Clue board | Jeopardy style | Buzz | 10 to 50, lost if wrong |
| Find the link | Only Connect style | Phones, one guess | 50, 30, 20, 10 |
| What comes fourth? | Only Connect style | Phones, one guess | 50, 30, 20 |
| Connecting wall | Only Connect style | Phones, one wall per team | 10 a group, 10 a link, 20 for the lot |
| Missing vowels | Only Connect style | Buzz | 10, or lose 5 |
| **Pounce and bounce** | My suggestion | Phones, then out loud | Pounce 10 or lose 5, bounce 10 |
| **Nearest number** | My suggestion, also settles ties | Phones | 10 to the closest |

- "Only Connect style" is four different games, so it is four round types.
- The names on screen are our own. *Jeopardy!* and *Only Connect* are TV brands, so they stay out of the product.
- Clue values are 10 to 50 rather than 100 to 500, so one round can't outweigh the night. The builder shows the points up for grabs per team in each round, and warns when one round would decide the night.
- Any question can carry a picture or a sound. A buzzer picture can uncover bit by bit.
- "Round the room" is "Type the answer" with phones down. Switching a round between them never means retyping questions.

### Rules that apply everywhere

- **Locking in:** a team counts as "in" once it locks its answer. Until then any teammate can change it. If time runs out first, whatever is picked or typed is sent.
- **Wrong buzz:** the next team in line gets a go. If nobody else had buzzed, the buzzers open again for teams that haven't tried.
- **Clue board:** the picking team says the clue out loud and the host taps it. Whoever gets one right picks next. If nobody does, the same team picks again.

---

## 2. Decisions I've made (say if any are wrong)

| # | Decision | Answer |
|---|---|---|
| D1 | Teams or individuals? | Both, in the same quiz, with nothing to set (changed 2026-12-30). Everyone starts on their own. When somebody joins them, they're a team. Everyone on a team can use a phone, but the team sends one answer |
| D2 | How do people join? | A four-letter code or a QR code, then a name. No login, no phone number |
| D3 | Are players matched to bookings? | No. It's faster, and it lets in plus-ones and walk-ins |
| D4 | Theme | A name, a look (four to start with) and an optional cover picture |
| D5 | Can a quiz exist without an event? | Yes, as a draft. Deleting a draft event frees its quiz rather than deleting it |
| D6 | Where does the question show? | In person: screen and phones for typed and tapped rounds, screen only for buzzers. Online: always on the phone too |
| D7 | Who can run one? | Full admins, like tournaments (see question 2) |
| D8 | Public results | Off by default. A quiz can go on the leaderboard once a team has chosen its own name. Only those names show; everyone else is "Solo player" or "Team of 3" |

### Answered on 2026-12-30

1. 7 January is the target.
2. The quizmaster is always an admin.
3. Pounce and bounce stays, in phase 3.

---

## 3. How the live part works

Each running quiz gets one **room**: a Cloudflare Durable Object inside the existing `bgc-api` Worker. Every phone, screen and host keeps a connection to it. The room holds the only true copy of the quiz, handles one message at a time, and tells everyone what changed.

**Why this and not Supabase Realtime:** a buzzer needs one referee deciding who was first. A room does that by design. It also means live play doesn't touch the database, and answers never leave the server early.

**Cost:** nothing extra is expected. Cloudflare's free plan allows 100,000 room requests a day (20 phone messages count as one) and 13,000 GB-seconds. I estimate a two-hour quiz with 60 phones at under 2,000 requests and 1,000 GB-seconds.

### Fair buzzers

- When a phone joins, it works out its clock difference from the room and repeats that every minute.
- A buzz carries the moment it was pressed. The room waits 0.3 seconds after the first buzz, then orders them by press time.
- A phone can't claim a press earlier than its connection speed allows, so changing the phone's clock gains nothing.
- Online, the question appears on phones from the room and not from the video call, which runs behind.

### Keeping answers secret

- The room sends each surface its own version. Phones and the big screen get no answer, no "also accept" list and no host note until the reveal.
- The big-screen link is a long random key, kept only in the room. It needs no sign-in, so it opens on a venue's laptop, and it can't control anything.
- The host connects with a one-use ticket that Admin issues after the usual sign-in check.

### When things go wrong

| Problem | What happens |
|---|---|
| Phone locks, or the browser closes | It reconnects by itself to the same team, with the same answer |
| Host's phone dies | Open host controls on any other signed-in device. Two can be open at once |
| Two people press Next together | The second press is ignored, because it belongs to a step that has passed |
| Wrong mark | Undo reverses the last mark. Fix scores changes any total, and is logged |
| Venue wi-fi fails | Switch the round to out loud. Only the host and the screen need a connection |
| Worker deployed mid-quiz | The room saves after every step and picks up where it was. We still avoid deploying during a quiz |

### Marking typed answers

1. Ignore capitals, accents, punctuation and a leading "the".
2. Exact match with the answer or "also accept": right.
3. Close to it, such as "Frnace": goes to the host. Never guessed.
4. Anything else: marked wrong, but shown to the host with a Change button.
5. Numbers are never treated as close.

---

## 4. Data (migration `051_quizzes.sql`)

`048` and `049` are reserved and `050` is live, so this is `051`.

| Table | Holds |
|---|---|
| `quizzes` | Name, event (optional, set to null if the event is deleted), theme name, look, cover, status, `is_public` |
| `quiz_rounds` | Order, type, how people answer, points and timing (JSONB, checked per type) |
| `quiz_questions` | Order, question, answer, also accept, picture or sound, host note, and type-specific parts (options, clues, wall groups, board square) in JSONB |
| `quiz_sessions` | One row per real run: join code, round names, how many played, started, ended |
| `quiz_results` | Final points per team per round, and the final order |

- All five are Worker-only: RLS on with no policies, `grant all` to `authenticated, service_role`, `revoke all` from `anon`.
- Players' names and answers stay in the room, which is wiped 7 days after the quiz. In a solo quiz the player's name is also the name on the result, so it is kept. `privacy.astro` gets a line about this.
- Practice runs never write to the database.
- Pictures and sounds go in a `quiz-media` storage bucket under random names.
- Reordering and saving a round go through database functions, so a half-saved round can't happen.

---

## 5. Changes by area

### Worker

| File | Change |
|---|---|
| `quiz/engine.ts` (new) | The rules: current state + action → next state. No network or database, so every rule can be tested directly |
| `quiz/rounds/*.ts` (new) | One small file per round type, like the tournament formats |
| `quiz/marking.ts`, `quiz/buzz.ts`, `quiz/views.ts` (new) | Marking, buzz order, and what each surface may see |
| `quiz/room.ts` (new) | The Durable Object: connections, timers, saving |
| `admin/quizzes.ts` (new) | Create, edit, copy, reorder, upload, start, practise, results |
| `index.ts` | New admin routes. The live connection is handled **before** the shared response wrapper, which rebuilds every response and would drop it |
| `wrangler.toml` | The Durable Object binding and its first migration |
| `admin/events.ts` | Tell the event page about its quiz |

### Public site

| File | Change |
|---|---|
| `pages/play.astro` + `components/quiz/Player.tsx` (new) | Join and play. The QR code opens `/play?c=KLMT` |
| `pages/screen.astro` + `components/quiz/Screen.tsx` (new) | The big screen, 16:9, scales to any projector |
| `lib/quiz-protocol.ts` (new) | Message types, copied from the Worker, with a test that keeps the copies the same |
| `Layout.astro`, `astro.config.mjs` | No menu, sale strip or footer on these two pages, and neither goes in the sitemap |

### Admin

| Screen | Change |
|---|---|
| Events → Quizzes (new) | List, builder, round editors, paste a list, theme, results |
| Host controls (new) | One layout for phones, one for laptops with keyboard shortcuts |
| Event page | A quiz card: write, practise, run |
| Sidebar and search | Quizzes, next to Tournaments |

---

## 6. Build order

**Phase 1: enough for 7 January (live)**
Room, join, reconnect, big screen, host controls (phone and laptop), solo play. Rounds: Multiple choice, Type the answer, Buzzer, Round the room. Builder, paste a list, pictures, practice run, scores, winners, Undo and Fix scores. All four looks came along too, because each is only a set of colours.

**Phase 2: in person (live)**
Teams and pieces, the score track, Clue board, Find the link, What comes fourth?, Missing vowels, Nearest number and ties. Settled while building:

- Nobody chooses solo or teams. After typing a name you're in, on your own. "Join a friend" on the phone puts you with someone, and the two of you are "Team Priya", with a playing piece, until one of you renames it. A team that comes down to one person before the start goes back to being that person.
- Sides are fixed once the quiz starts. The host can still move anyone, and late arrivals can still find their friends until they've scored. Points never move with a person.
- After eight teams, the same pieces come back in other colours.
- With more than 24 sides, the scores show as a list instead of on the track.
- The team that's behind picks first on a clue board. If several are level, one is picked at random, and the host can change it.
- A secret wager can be anything from 1 to the team's score, or to the biggest square if that's more. Only that team answers.
- Clues move on by themselves when the time is up, or when the host says so. Once every team is in, the round stops there.
- If two guesses are equally close, both get the points.
- A tie-break settles places without giving points. The quiz can have its own question, and three spare ones are built in.

**Phase 3: the rest (built)**
Connecting wall, Pounce and bounce, uncovering pictures, sound, cover pictures, results page, leaderboard, Ask AI views (with no player names). Settled while building:

- A wall lasts 150 seconds. Wrong guesses are free until two groups are left, and then there are three tries. Finding three groups gives you the fourth.
- Then everybody has 45 seconds to name what links each group, including groups they didn't find. A team that finishes the wall early can start on this straight away.
- Pounces are open for 20 seconds, to everyone except the side the question goes to first. Whoever pounced is left out of the bounce. A miss on the bounce costs nothing.
- A hidden picture has 24 tiles and loses one every 3 seconds. It drops from 50 to the round's normal points in fives. A buzz freezes it.
- Sound plays on the big screen only. On a call, the host has to share that window with its sound on.
- Points can be changed after the quiz, and the places are worked out again.
- "For next time" on the results page lists what nobody got and what everybody got.

Every round type also works with the other ways of answering, except Nearest number and Connecting wall, which need phones, and Pounce and bounce, which has its own way.

**Release order for each phase:** migration → Worker → site and Admin → a practice run → a rehearsal on real phones → the event.

**Before 7 January:** a rehearsal on Google Meet with at least four people on different networks. If anything is shaky, the host runs that round out loud.

---

## 7. Checks

- **Rules:** each round type is tested for right, wrong, late, no answer, Undo and changed marks.
- **Secrecy:** for every step of every round type, a test searches what phones and the screen receive for the answer. It must not be there before the reveal.
- **Buzzers:** simulated phones with 20 to 800 ms delays are ordered by press time. A false clock doesn't win.
- **Reconnect:** drop phones, host and screen at every step. Each comes back to the right place, and no answer is counted twice.
- **Load:** 60 simulated phones answering within one second.
- **Real devices:** iPhone Safari and Android Chrome, including locking the phone mid-question.
- **Readability:** the screen shared on Meet and viewed on a laptop, and on a projector from the back of a room.
- **Reading by shape:** team pieces differ in shape as well as colour. Buzzers work from a keyboard.
- **Nothing else changes:** all existing Worker, Admin and site tests pass.

## 8. Not included

- Writing questions with AI.
- A shared question bank. Copying an old quiz covers most of it.
- Quizzes people play on their own time.
- Player profiles or season tables across quizzes.
- Playing without a host.
- Prizes or store credit for winners.

## Sources

- [Durable Objects pricing and free limits](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Live connections that survive sleep](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Where rooms are placed](https://developers.cloudflare.com/durable-objects/reference/data-location/)
