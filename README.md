# Friday

Voice assistant on **Gemini 3.8 Live** (TypeScript / Node) built as a small core that hosts modules.

```
browser portal (Vue)   ── WebSocket PCM ──┐
                                          ├─► core ── Gemini Live (PCM 16k in / 24k out)
ESP32 / Voice PE       ── WebSocket PCM ──┘    │
ESP32 / Voice PE       ◄─ /ws/device (ring) ───┤   alerts: timers and alarms that ring
portal Chat page       ── /api/chat (SSE) ────►├── Gemini text model (chat turns, streamed, with tools)
                                               ├─► modules/builtin   time, end_conversation
                                               ├─► modules/media     Jellyfin + Apple TV
                                               ├─► modules/brain     long-term memory (pages, profile)
                                               ├─► modules/travel    driving time with traffic (TomTom)
                                               ├─► modules/spotify   Spotify search and playlists (OAuth)
                                               ├─► modules/calendar  iCloud calendar (CalDAV), Work calendar (intake)
                                               ├─► modules/sonos     Sonos speakers via Home Assistant
                                               ├─► modules/semaphore SemaphoreUI tasks (start, status, output)
                                               ├─► modules/dependency-track  CVE impact and triage (Dependency-Track 5)
                                               ├─► MCP servers       configured in the portal (HTTP)
                                               └─◄ remote modules    dial in over /ws/modules (e.g. remote/simracing)
```

The repo is a pnpm workspace:

| Package | Path | What |
|---|---|---|
| `@friday/sdk` | `packages/sdk` | The module contract (`defineModule`, `ModuleContext`, `ToolRegistry`) and a test host |
| `@friday/core` | `packages/core` | HTTP server, `/ws/audio`, `/ws/device`, `GeminiSession`, alerts and the timer and alarm tools, the chat engine (`/api/chat`), agents (`/api/agents`, `run_agent`), module host, MCP servers, serves the portal |
| `@friday/portal` | `packages/portal` | Vue 3 + Vite + Tailwind shell: Talk, Chat, Conversations, Agents, Modules, and module pages |
| `@friday/portal-ui` | `packages/portal-ui` | Design tokens, base components, `defineModuleUi` |
| `@friday/module-builtin` | `modules/builtin` | `get_current_time`, `end_conversation` |
| `@friday/module-media` | `modules/media` | Jellyfin library and Apple TV (Infuse) playback via Home Assistant |
| `@friday/module-brain` | `modules/brain` | Long-term memory: `brain_remember`, `brain_recall`, `brain_recall_conversations`, prompt context and the `/m/brain` page (see [Memory](#memory)) |
| `@friday/module-travel` | `modules/travel` | `get_travel_time`: driving time with live or predicted traffic via TomTom (see [Travel time](#travel-time-tomtom)) |
| `@friday/module-spotify` | `modules/spotify` | `search_spotify` and `list_spotify_playlists` through the Spotify connection (see [Spotify](#spotify)) |
| `@friday/module-calendar` | `modules/calendar` | The iCloud calendar over CalDAV (list, create, and confirmed edits/deletes with undo) plus a read-only Work calendar from the intake, today's agenda in the prompt, and the `/m/calendar` page (see [Calendar](#calendar-icloud-and-work)) |
| `@friday/module-sonos` | `modules/sonos` | Spotify playback, multi-room grouping and volume on the Sonos speakers via Home Assistant (see [Sonos](#sonos-via-home-assistant)) |
| `@friday/module-semaphore` | `modules/semaphore` | Start SemaphoreUI tasks after a confirmed preview, and read their status and output (see [SemaphoreUI](#semaphoreui)) |
| `@friday/module-dependency-track` | `modules/dependency-track` | "Are we vulnerable to this CVE, and where?", component search, project findings and confirmed triage on a Dependency-Track 5 server (see [Dependency-Track](#dependency-track)) |
| `@friday/remote-simracing` | `remote/simracing` | Remote module for the gaming PC (mock telemetry for now); not part of the image |

## Run

```sh
cp .env.example .env      # add GEMINI_API_KEY
pnpm install
pnpm dev                  # core on :8080 (tsx watch) + Vite dev server on http://localhost:5173 with hot reload
```

`pnpm dev` builds the workspace first, then runs core and the portal's Vite server side by side. Vite proxies `/api`, `/auth`, `/health` and `/ws` to core, so open http://localhost:5173. Without `FRIDAY_AUTH_ISSUER` there is no login: requests from this machine are the dev user `Dev` (an admin), and anything else on the network gets 401 (see [Users and login](#users-and-login)). For a production-like run, `pnpm build && pnpm start` serves the built portal from core on :8080.

`pnpm test` builds everything and runs every package's tests. Every in-process module loads unless an admin turned it off under System > Modules (see [Turning modules on and off](#turning-modules-on-and-off)); `GET /api/modules` shows each module's status and tools, starting with a `core` entry for the tools built into core itself (the timer and alarm tools).

Browsers only allow the microphone on `localhost` or HTTPS.

### Ending a conversation

The session closes itself in two ways:

- Friday calls the `end_conversation` tool once a request is fully handled and it has no follow-up question, or when you say "goodbye", "thanks", "that's all", etc. The session closes after its final words. If those words end with a question (`?`, `？`, `؟` or Greek `;`, also when followed by `!`, `.` or `…`), the session ignores the request and keeps listening so you can answer. If you don't answer, the idle timeout below closes it with `ended: no follow-up (end after question)`.
- If you stay silent for `FRIDAY_IDLE_TIMEOUT_MS` (default 8000) after Friday finishes a turn, the session closes. Set to `0` to disable. The timer is paused while a tool is still running. A session Friday opened to announce an alert (a timer or alarm going off) can't be ended by the model before you've said something: silence closes it with `ended: no answer`, after 8 seconds even when the timeout is disabled, and the alert rings again.

Clients receive `{"type":"closed","data":"ended: ..."}` and should stop capturing but finish playing queued audio.

### Barge-in and echo

Gemini interrupts itself when it detects the user speaking. On speaker devices a little of Friday's own voice leaks back into the microphone before echo cancellation converges, which Gemini can mistake for speech. `FRIDAY_VAD_START_SENSITIVITY` (default `LOW`) and `FRIDAY_VAD_PREFIX_MS` (default 200) tune how eagerly Gemini treats sound as the user talking; raise sensitivity to `HIGH` or lower the padding if barge-in feels sluggish on headphones or the browser.

## Testing

```bash
pnpm test                                    # build, then every package's tests (what CI runs)
pnpm --filter @friday/core test              # one package (build the workspace first)
pnpm test:coverage                           # the same tests with a per-file coverage table per package
pnpm --filter @friday/core test:coverage     # coverage for one package
esphome/test/run.sh                          # the firmware's C++ host tests (needs a C++17 compiler)
```

Tests use `node:test` through `tsx` and live in each package's `test/` folder. Tests that mount `.vue` components use vitest with `@vue/test-utils` and happy-dom instead, because `node:test` can't load `.vue` files: all of `portal-ui`'s, and the portal's in `test/components/`, with `api()` faked. The portal's `pnpm test` runs both. Keep logic in `src/lib/*.ts` with `node:test` tests where you can, and use a component test for what a page does with it: what it sends, and what it shows on an error.

**Coverage** comes from c8. It lists every `.ts` file under a package's `src`, and a file no test loads shows at 0%: core's `server.ts`, for example, only runs in the real server. A file of types only, such as travel's `types.ts`, always reads 0%. c8 doesn't count `.vue` files; the portal prints a second table for its component tests from vitest, which does. c8's options live in the root `.c8rc.json`. There is no threshold, and coverage doesn't gate CI: the table is for finding gaps, not for a number. Import source files in tests; don't `require` them, or the file is loaded twice and its coverage misreported.

**Against the real model.** These need `GEMINI_API_KEY`, cost a little, and stay out of `pnpm test`, where the live tests are skipped:

```bash
pnpm --filter @friday/core test:live      # core's live Gemini tests; fails without the key or if none ran
pnpm --filter @friday/module-brain eval   # the brain's nightly-pass fixtures (see Memory)
```

CI never runs them. Run both by hand when the model may have changed: the default `gemini-flash-latest` alias moves to newer models without a commit here.

**Before an image is pushed**, CI starts it and checks that it serves and loads every module (`scripts/smoke.sh`, see `infra/README.md`). To run that check locally: `docker build -t friday:smoke . && scripts/smoke.sh friday:smoke`.

## Add a module

A module is a workspace package that depends only on `@friday/sdk` and exports a `defineModule`. Core never imports a module's internals; the module gets everything through `ctx`.

```ts
// modules/weather/src/index.ts
import { defineModule, Type } from "@friday/sdk";

export default defineModule({
  manifest: {
    id: "weather",
    label: "Weather",
    config: [{ key: "WEATHER_API_KEY", required: true }],
  },
  init(ctx) {
    ctx.defineTool<{ city: string }>({
      name: "get_weather",
      description: "Weather for a city",
      parameters: { type: Type.OBJECT, properties: { city: { type: Type.STRING } }, required: ["city"] },
      handler: async ({ city }) => ({ temp_c: 18, sky: "cloudy", key: ctx.config.require("WEATHER_API_KEY") }),
    });
  },
});
```

Then add the package to `packages/core/package.json` and to the list in `packages/core/src/modules.ts`. Test it without a server:

```ts
import { createTestHost } from "@friday/sdk/test";
const h = await createTestHost(weather, { env: { WEATHER_API_KEY: "x" } });
await h.call("get_weather", { city: "Utrecht" });   // -> { result, scheduling }
```

`scheduling` controls how Gemini surfaces the result: `INTERRUPT` (default), `WHEN_IDLE`, or `SILENT`; a handler can override it per call by returning a `scheduling` key. Returning an `endConversation: "<reason>"` key asks the session to close after the model's turn (this is how `end_conversation` works). Both keys are stripped before the result reaches Gemini. Calls run in the background so audio keeps flowing during slow tools. A tool is offered in voice and in chat unless it sets `channels` (`["voice"]` or `["chat"]`); `end_conversation` and the timer and alarm tools are voice-only, because a chat turn has no microphone to close and no device to ring. Modules whose `required` config is missing fail to load with a clear error while the rest of Friday starts; see `packages/sdk/README.md` for the full contract.

A module that keeps relational data declares `migrations` and uses `ctx.db`, a synchronous handle on its own tables in `friday.db`. It can also add what it knows to Friday's system prompts with `ctx.prompt.addContext`:

```ts
// modules/pantry/src/index.ts
import { defineModule, Type } from "@friday/sdk";

export default defineModule({
  manifest: { id: "pantry", label: "Pantry" },
  // Pending migrations run before init, each in its own transaction. Tables must be named pantry__*.
  migrations: [{ version: 1, name: "items", up: "CREATE TABLE pantry__items (name TEXT PRIMARY KEY, qty INTEGER NOT NULL)" }],
  init(ctx) {
    const upsert = ctx.db.prepare("INSERT INTO pantry__items (name, qty) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET qty = qty + excluded.qty");
    const low = ctx.db.prepare("SELECT name FROM pantry__items WHERE qty <= 1 ORDER BY name");
    ctx.defineTool<{ items: { name: string; qty: number }[] }>({
      name: "stock_pantry",
      description: "Adds items to the pantry",
      parameters: {
        type: Type.OBJECT,
        properties: { items: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { name: { type: Type.STRING }, qty: { type: Type.INTEGER } }, required: ["name", "qty"] } } },
        required: ["items"],
      },
      // All items or none: a transaction body is synchronous, so nothing else can interleave.
      handler: ({ items }) => ctx.db.transaction(() => {
        for (const i of items) upsert.run(i.name, i.qty);
        return { stocked: items.length };
      }),
    });
    // Called when a voice session opens and when a chat turn starts; keep it synchronous and cheap.
    ctx.prompt.addContext(() => {
      const names = low.all().map((r) => r.name);
      return names.length ? `## Pantry\nRunning low on: ${names.join(", ")}.` : undefined;
    });
  },
});
```

A statement that touches anything outside the module's `pantry__` prefix (core's tables, other modules' tables), runs a pragma or attaches a database is refused. A failing migration fails only that module. In tests, `createTestHost` runs the migrations on an in-memory database and offers `host.db` and `host.promptContext("voice")`. Remote modules have neither `ctx.db` nor `ctx.prompt`.

## Portal

The browser UI is a Vue single-page app served by core at `/` with an SPA fallback. It has a `Talk` page (the voice client), a `Chat` page (typed threads, see [Chat](#chat)), a `Conversations` page (the transcript history), an `Agents` page (see [Agents](#agents)), and one page per module that ships a UI. The `Modules` page sits under System, with the other admin pages, at `/settings/modules` (`/modules` redirects there). It lists everything `/api/modules` reports, with status and tools (core's own tools are the *Core* row, kind *core*), and has a switch per in-process module (see [Turning modules on and off](#turning-modules-on-and-off)). Design tokens and base components live in `@friday/portal-ui`. Pages are loaded on first use. A tab left open across a deploy reloads itself, once, when it next opens a page whose code the deploy replaced (`src/lib/stale-chunks.ts`).

On a phone (below 768 px) the sidebar becomes a top bar with a menu button, which slides the navigation in over the page. The Chat page then fills the screen above the on-screen keyboard, and its thread list slides in the same way. On touch screens, form fields use 16 px text so iOS doesn't zoom in when one is focused. The desktop layout doesn't change. Module pages built from `@friday/portal-ui`'s components follow along; use `max-md:` classes for anything phone-specific, so the desktop stays as it is.

### Install as an app

Friday can be installed as an app, opening without a browser bar. It needs the portal on HTTPS, as the deployed one is (or `localhost`).

- **Android (Chrome):** open Friday and choose *Install app* (Chrome may offer it by itself).
- **iPhone and iPad (Safari):** Share, then *Add to Home Screen*. The app keeps its own login, separate from Safari, so you log in once inside it.
- **Desktop (Chrome, Edge):** the install icon in the address bar.

When the server can't be reached, the app shows a *Friday can't be reached* page with *Retry* instead of the browser's error. A small service worker (`packages/portal/public/sw.js`, registered in production builds only) does that and nothing else: it never caches the portal's code or the API, so deploys are picked up as before. The manifest is `public/manifest.webmanifest`. The icons are drawn by `node packages/portal/scripts/gen-icons.mjs`; run it again after changing the mark, and commit what it writes. To retire the worker, ship a `sw.js` that calls `self.registration.unregister()` when it activates. Deleting the file isn't enough, because an installed worker that gets a 404 on its update check stays in place.

### Add a module UI

1. In the module's `package.json`, add `"friday": { "ui": "./src/ui/index.ts" }`, an export `"./ui": "./src/ui/index.ts"`, and `vue` as an optional peer dependency. Exclude `src/ui` from the module's own `tsconfig.json`; the portal's `vue-tsc` type-checks it.
2. Export a `defineModuleUi({ id, nav: { label, icon, order }, routes })` from that file. `icon` is a `portal-ui` icon name such as `play`, `grid` or `server` (or short text). Routes are Vue Router records relative to `/m/<id>`; `""` is the index page. Use `PageLayout` with `eyebrow="Modules"`, `DataTable` and `Drawer` from `@friday/portal-ui` so the page matches the shell; see `packages/portal-ui/README.md`.
3. Set `ui: true` in the module manifest and add the module package to `packages/portal/package.json` dependencies.
4. Need a backend? Register routes in `init` with `ctx.http.route("GET", "search", handler)`; they are served at `/api/modules/<id>/search`. `createTestHost(...).request()` exercises them in tests.

The portal's build step scans the workspace for `friday.ui` declarations and generates the import list, so no shell code changes are needed. Nav items for modules that are disabled or failed are hidden, and their pages show a notice. See `modules/media/src/ui` for the first example.

## Conversations

Friday keeps a text record of every conversation in `friday.db`, for the portal's history and for background work that reads what was said.

- **What is stored.** Transcript text only, never audio. A conversation has a channel (`voice` or `chat`), the voice device's id when it came from one (the portal shows the device's label), its start and last-activity times, and how it ended (`ended: done`, `ended: no follow-up`, `ended: no follow-up (end after question)`, `client closed`). Its entries are the user's turns, marked `speech` (Gemini's transcription, noisy) or `text` (typed, exact); Friday's answers, marked interrupted on a barge-in; and each tool call with its arguments and result, cut at 4000 characters. A session in which nothing was said, such as a false wake, leaves nothing behind. Whoever speaks near a Voice PE ends up in the record.
- **Quiet.** A voice conversation goes quiet when its session closes; any conversation goes quiet after `FRIDAY_CONVERSATION_QUIET_MINUTES` (default 30) without activity. In-process modules read conversations and hear when one goes quiet through `ctx.conversations` (see `packages/sdk/README.md`).
- **Search.** A full-text index covers what was said: user and assistant text, and each tool call's name and the values in its arguments (not their keys), never its result. It is kept in step with the record, including deletes and retention, and was built for older conversations on upgrade. Friday searches it with `brain_recall_conversations` (see [Memory](#memory)), and modules with `ctx.conversations.forUser(id).search`, each only within one user's conversations.
- **Private.** Every conversation belongs to one user: the chat or Talk page user, the household owner for a voice device, the creator for an agent run. Everyone, admins too, lists, reads, searches and deletes only their own; another user's conversation answers 404 like an unknown one. Modules read one user's conversations at a time (`ctx.conversations.forUser`). See [Users and login](#users-and-login).
- **Retention.** A nightly core job at 04:00 deletes conversations whose last activity is older than `FRIDAY_CONVERSATION_RETENTION_DAYS` (default 90). `0` keeps them forever.
- **Browsing and deleting.** The portal's `Conversations` page (under Assistant) lists them, shows the transcript and tool activity in a side panel, and deletes a conversation after confirmation. Chat threads there have `Open in Chat`. Over HTTP:

```sh
curl -s 'localhost:8080/api/conversations?limit=20'        # {"conversations":[...],"next":...}; pass next as ?before= for the next page
curl -s 'localhost:8080/api/conversations?channel=chat'    # only chat threads (or voice); the filter holds across pages
curl -s 'localhost:8080/api/conversations/<id>'            # one conversation with all its entries
curl -s -X DELETE 'localhost:8080/api/conversations/<id>'  # 204; 409 while its session or chat turn is still running; 404 when unknown or someone else's
```

## Memory

The `brain` module (`modules/brain`) is Friday's long-term memory, one brain per user. It holds small markdown pages about the people, places, projects, hobbies, belongings and pets in your life. Facts live on pages, and one of them is **your page** (the subject page, named after you in a new brain; the brain from before users calls it `Me` until you rename it in the portal): what Friday knows about you yourself, such as your routine, your preferences and how you like Friday to behave. The **profile** is not a page you write. It has two parts:

- **Instructions:** your standing instructions for Friday ("Call me Ray. In voice, keep answers short."), up to 2000 characters, written only by you in the portal. No tool, conversation or nightly pass ever changes them.
- **Summary:** a short overview Friday always has at hand, generated from the pages by the nightly pass: who you are, your household and close relations, home, work, hobbies, belongings and pets by name, each with a `[[link]]` to its page. Every line is backed by a page, so nothing lives only in the summary.

Every user has a brain of their own, created the first time they use Friday, with a page about them named after them. Pages, names, forgotten names, the profile and the nightly runs are per user: two users can each have an `Anouk`, and nothing in one brain shows in another, not even to an admin. A chat turn, the Talk page and an agent use the brain of their user (an agent's is its creator's); a voice device uses the household owner's, since Friday can't tell voices apart yet. The brain from before users became the owner's.

- **What Friday sees.** Every voice session and chat turn starts with your instructions (as instructions to follow), then the memory as background: the summary, an index of the 50 most recently updated pages (name, type, aliases and a one-line hint) and short instructions on using it. For anything in the index, or anything that might have been noted before, Friday calls `brain_recall`. That tool finds pages by exact name or alias plus a word search over names, aliases and text, your page included. The search ignores case and accents, and English and Dutch filler words.
- **Earlier conversations.** For what was said rather than what Friday knows ("what was that film we talked about last week?", "what did we watch on Tuesday?"), Friday calls `brain_recall_conversations`. It searches your own past voice and chat conversations (never another user's) by words and by whole days in `FRIDAY_TIMEZONE` (Friday resolves "last week" with `get_current_time`), and returns up to 5 conversations with short snippets around each match. It searches user and assistant text and each tool call's name and argument values. Tool results are never searched or returned. A question whose words are all too short or filler words ("TV") gets an error asking for other words. The conversation the question is asked in is left out. It only reaches back as far as `FRIDAY_CONVERSATION_RETENTION_DAYS` keeps conversations.
- **How it learns.** When you ask Friday to remember something, or share a lasting fact, it calls `brain_remember`. The tool appends a dated note (`- 2026-09-29: Birthday is 3 November`) under `## Notes` on the right page, creating the page if needed. A fact goes on the page of whoever or whatever it is about, also when you say it in the first person ("my wife Lisa teaches at…" goes on `Lisa`, with the relation in the fact; "my Honda needs new tyres" on the Honda). `entity: "me"` (or `"profile"`) is for facts about you yourself and goes on your page, also "from now on, call me Ray": spoken requests become facts, never instructions. Facts about the household as a whole go on the household's home page (`Home`). Nothing writes to the profile. Friday never rewrites or deletes what is there; a correction is a newer note, and when two notes contradict, the newer one holds. The nightly pass (below) folds the notes into tidy page text. Notes are dated in `FRIDAY_TIMEZONE`.
- **Links.** When Friday writes text itself (a remembered note, the nightly pass's pages and the summary), it links the first mention of every other page: a whole word with the same capitals as the page's name or alias, at least 3 characters, so "at Home" becomes `at [[Home]]` and "from home" stays text. Headings, URLs, markdown links and code are left alone, and so is a name followed by another capitalized word ("Home Assistant"). A remembered note is linked on its own, never the text already on the page. What you type in the portal is stored as typed.
- **Profile budget.** `BRAIN_PROFILE_TOKEN_BUDGET` (default 800, estimated as characters / 4) bounds the generated summary; the instructions don't count. The prompt context stays under 10000 characters by shortening the index first, and cutting the summary only as a last resort. The instructions are never cut.
- **Curating.** `Brain` under Modules (`/m/brain`) lists the pages, with the profile pinned on top, your page second (with a reminder to give it your name while it is still `Me`) and a search box. The profile shows your instructions, with `Edit instructions`, and the summary, read-only with clickable links and the time the nightly pass last wrote it; `Run nightly now` starts the pass for your brain. Its history shows how the instructions and the summary changed, and `Restore these instructions` brings back older instructions without touching the summary. Your page can't be deleted and stays a person. A page shows its rendered text (raw HTML is shown as text, never run) with clickable `[[links]]` and its backlinks. Dangling links offer to create the page. `Edit` warns when the page changed since you opened it, for example because Friday just remembered something, and offers to discard your edits or overwrite. `History` has every revision with a line diff and `Restore this version`. Renaming keeps the old name as an alias so links keep working.
- **Forgetting.** `Delete` moves a page to "Recently deleted", from where it can be restored. `Delete forever` needs the page's name typed to confirm. It removes the page and its history, turns links to it on other pages into plain text, and tombstones its names, so Friday won't recreate the page on its own; you can still create it again yourself. Conversation transcripts and older revisions of other pages may still mention it. Memory is stored in plaintext in `friday.db`, next to the conversations.

### The nightly pass

The job `brain/nightly` (Jobs page; `BRAIN_NIGHTLY_CRON`, default `0 3 * * *` in `FRIDAY_TIMEZONE`, `off` disables it and needs a module reload) keeps the brain accurate without you doing it. It handles every active user in turn, over that user's own conversations and brain, with their own watermarks; one user's failure is recorded in their brain and doesn't stop the others. The job's summary on the Jobs page holds counts only (`2 users: 5 conversations (2 trivial), 4 notes; 3 pages rewritten, 1 merge; 2 summaries generated`), starting with `partial: 1 of 2 users failed;` when one did. For each user it has three steps:

1. **Extract.** It reads the conversations that finished since the last run, oldest first and at most `BRAIN_NIGHTLY_MAX_CONVERSATIONS` (default 30) per run, and asks the text model for lasting facts. A resumed conversation is read again, but only its new entries count. Conversations with almost no user text are skipped without a model call. The first run works through the retained backlog over several nights.
   - **What it reads:** what you said or typed, Friday's answers, and which tools were called with which arguments. **Never tool results:** they are data fetched from elsewhere (a web page, an API) and may try to steer the model.
   - **What it notes:** only facts you stated or confirmed, still true in a month, about your household's world. "No notes" is the normal answer. It skips what is true only inside the conversation, what can be looked up live, moods, what only Friday said, what a page already holds, and forgotten names. A device name (`kitchen`) is never a person. Facts about the speaker go on your page, facts about the household as a whole on its home page; facts about a named other person, place, project, organisation, hobby, belonging or pet go on that entity's page, also when said in the first person ("my sister Anouk…", "my Honda…"). Relations are written with your page's name ("Raymond's sister"), or as "the user" while it is still called `Me`.
   - **How:** exactly like `brain_remember`, as dated notes on the right page (created if needed), marked `extraction` with the conversation as source. A note is dated with the conversation's day, so a fact you already had Friday remember that day isn't added twice. Extraction never changes existing text.
2. **Consolidate.** When pages changed since the last tidy-up, one model call proposes a plan over all pages except the profile: rewrite a page (fold its notes into the text, dedupe, keep the newer fact), create a page, or merge two pages about the same thing (the absorbed page is deleted and its names become aliases). Every person, place, project, organisation, hobby, belonging and pet the brain names gets its own page, also a one-line page for a brother known only by name. Hobbies get a hub page (`Motorcycles`, `RC racing`); an item gets a page of its own once there is more to say about it than what it is (the Honda's restoration), linked from the hub. Detail about an entity moves (or is copied) from your page to the entity's page, and your page keeps a short line with a `[[link]]`. Every line a plan removes on purpose, like a superseded fact, must be declared with a reason. The plan is applied in one transaction, all or nothing, and refused when it targets a page that changed meanwhile, empties a page, touches the profile, renames, retypes or merges away your page, uses a forgotten or taken name, or **loses a line it didn't declare** (checked mechanically: a removed line counts as kept when the result, or a page the line names that the plan leaves alone, still states it). A refused plan is sent back once with the reasons; otherwise nothing changes that night.
   - **When the guidance changes.** Consolidation remembers the version of its guidance it last applied. After an upgrade that changes it, the next run reconsiders your page once, even when no page changed (an empty brain just records the new version). The upgrade to the summary profile is such a change: your old profile becomes your page `Me`, and the next run splits it into entity pages. Click `Run it now` in the `Nightly` tab to do it right away for your brain instead of waiting for 03:00, then review the result there.
3. **Summarize.** When any page changed since the last summary (the run's own rewrites included), or the guidance changed, one model call writes the profile's summary from the pages: your page and `Home` in full first, then the pages your page links to and the most recently updated ones. Before it is written it is checked: within `BRAIN_PROFILE_TOKEN_BUDGET`, every `[[link]]` to a page that exists, and every line backed by your page or the pages it names, so the summary can leave things out but never make them up. Mentions of pages are linked when it is written. A refused summary is sent back once with the reasons; otherwise the old summary stays and the next run tries again. Your instructions are never touched. A fact remembered during the day is on its page (and in `brain_recall`) right away, and in the summary after the next run.

Changes apply directly, with no approval queue; everything is reviewable and revertible afterwards. The **`Nightly` tab** on `/m/brain` lists your recent runs with their summary (`5 conversations (2 trivial), 4 notes; 3 pages rewritten, 1 merge, 2 lines dropped; summary generated`). A run shows each page it changed with a diff from before to after (the profile too, when it wrote a summary), the dropped lines with their reasons, and its source conversations (marked gone once retention deleted them). `Revert` undoes a page as a new revision; reverting a merge also brings the absorbed page back, reverting the profile restores the previous summary and keeps your instructions, and a page edited after the run is left alone (open it and restore from its history). `Run it now` on the tab runs the pass for your brain only, also while the schedule is off; any user may, one pass per user at a time. `Run now` on the Jobs page (admins) runs it for everyone.

**Cost and model.** At most 30 extraction calls, 1 or 2 consolidation calls and 1 or 2 summary calls a night, on the `standard` tier (`FRIDAY_TEXT_MODEL`, default `gemini-flash-latest`), sharing `FRIDAY_LLM_CONCURRENCY` with everything else and logged without content. A stronger `FRIDAY_TEXT_MODEL` gives better merges and fewer refused plans when memory quality matters. Conversation content goes to the text model, as it does for chat.

**Measuring the prompts.** `modules/brain/test/fixtures/nightly/` holds synthetic conversations with facts that must be noted and content that must not be (a birthday said in passing, a correction, an injected tool result, a device-named voice session, a Dutch conversation, …) plus consolidation cases (your old profile split into entity pages) and summary cases (checked for the budget, backing and links). `pnpm test` runs them against a fake model; to check the real one:

```sh
pnpm --filter @friday/module-brain eval             # every fixture against FRIDAY_TEXT_MODEL (reads GEMINI_API_KEY from .env)
pnpm --filter @friday/module-brain eval dutch       # one fixture
```

It prints `PASS` or `FAIL` per expectation and is never part of CI.

Over HTTP (the portal's API; see `modules/brain/src/routes.ts` and `src/nightly/review.ts`):

```sh
curl -s localhost:8080/api/modules/brain/pages               # {"profile":{"id","usedTokens","budgetTokens","overBudget","instructions","subjectId"},"pages":[...],"deleted":[...]}
curl -s -X PUT localhost:8080/api/modules/brain/pages/profile -H 'content-type: application/json' -d '{"instructions":"Call me Ray.","baseRevision":<revisionId>}'   # only the instructions are editable
curl -s 'localhost:8080/api/modules/brain/runs?limit=14'     # nightly runs, newest first
curl -s localhost:8080/api/modules/brain/runs/<id>           # the pages a run changed, with before/after, dropped lines and sources
curl -s -X POST localhost:8080/api/modules/brain/runs/now    # 202: a pass for your brain only; 409 while one runs
curl -s localhost:8080/api/modules/brain/pages/profile       # your profile (any page by id) with revisions, links and backlinks; another user's page is 404
curl -s -X POST localhost:8080/api/modules/brain/pages -H 'content-type: application/json' -d '{"name":"Anouk","type":"person","aliases":["Noukie"]}'
```

## Chat

The portal's `Chat` page (under Assistant) is typed conversation with Friday, in threads you can come back to days later; voice conversations stay one-shot. Each message is one turn on the chat model (see [Models](#models); by default a Gemini text model, not Live): core sends the chat system prompt, the thread's whole stored history (earlier tool calls and their results included, so Friday knows what it looked up and did) and the tools offered in chat, runs the tool calls the model asks for, and streams everything back as it happens: thought summaries (shown dimmed, not stored), the answer as it is written, and each tool call as it starts and settles. Answers are rendered as markdown with raw HTML disabled.

- **Threads.** A first message creates a `chat` conversation; later messages append to it and make it active again. A thread is never ended explicitly: it goes quiet after `FRIDAY_CONVERSATION_QUIET_MINUTES`, like any conversation, and background jobs see it then. It falls under the same retention.
- **Tools.** The same registry as voice, read fresh for every message (an MCP server added in the portal is available on the next message), minus voice-only tools. A tool that has not answered after `FRIDAY_CHAT_TOOL_TIMEOUT_MS` is reported to the model as timed out; it may still finish in the background. At most 10 rounds of tool calls per message.
- **Reliability.** Chat model calls share the `FRIDAY_LLM_*` concurrency bound, timeout and retry policy with module calls and log the same line under `[chat]`. Failures before any output are retried; a failure after text was streamed ends the turn with an error, and the partial answer is stored marked interrupted, so you can simply send again. Closing or reloading the page doesn't stop a turn: it finishes on the server and is recorded.

| Variable | Default | Purpose |
|---|---|---|
| `FRIDAY_CHAT_MODEL` | `FRIDAY_TEXT_MODEL` | Model chat turns run on. |
| `FRIDAY_CHAT_TOOL_TIMEOUT_MS` | `30000` | Longest wait for one tool call in a chat turn. |

Over HTTP, `POST /api/chat` takes `{ "text": "...", "conversationId": "<optional chat id>" }` and answers `text/event-stream` with the events `start`, `thinking`, `text`, `tool_call`, `tool_result`, then `done` or `error` (plus `: ping` comments every 15 s); `tool_call` and `tool_result` carry an `id` that pairs a result with its call. It answers 400 for an empty text, 413 for a body over 100 kB, 404 for an unknown or voice id and for another user's thread (only its own user can continue a thread), and 409 while that thread's previous turn still runs:

```sh
curl -sN -X POST localhost:8080/api/chat -H 'content-type: application/json' -d '{"text":"What time is it in Tokyo?"}'
```

## Agents

An agent is a task written in text that Friday runs unattended over tools it already has: "every Sunday at 18:00, look at next week's calendar and message me what stands out". You make one on the portal's `Agents` page (under Assistant), without writing a module. A definition has:

- **name** (kebab-case), a one-line **description**, and **instructions** in markdown;
- an optional **schedule** (five-field cron in `FRIDAY_TIMEZONE`). It runs as the core job `agent-<name>` on the Jobs page, and catches up once after downtime like other jobs. Changing the schedule never causes a catch-up run;
- **enabled** (a disabled agent doesn't run on its schedule or by voice; `Run now` still works, so you can try a draft) and **startable** (may be started by voice and chat, off by default);
- **tools**: entries that are an exact tool name or a pattern with `*` (`calendar_*`, `github__get_*`), each `auto` or `approve`. An agent only gets the tools its entries match, and a call to any other tool is refused. When a tool matches several entries, `approve` wins. A pattern that matches nothing (a server is down, say) is allowed and marked;
- **budgets**: tool calls (default 30, up to 200), input plus output tokens (default 200 000, up to 2 000 000) and minutes (default 10, up to 60) per run. A run that would cross one stops as `budget exceeded`. On a model whose server reports no token usage, Friday estimates the tokens (about four characters each), so the budget still holds; the run page marks them with `~`;
- an optional **model**: one of the models on System > Models (see [Models](#models)). Without one the agent runs on the agents' assigned model, else `FRIDAY_TEXT_MODEL`. Admins may pick any model; members only the ones marked for everyone. If an admin later stops sharing a model a member's agent uses, its runs fail with a clear error (it never moves to another model by itself), and the editor marks the model until another is picked.

**Private to their creator.** An agent belongs to the user who created it (agents from before users are the owner's). Only they see it, edit it, run it, cancel its runs and decide its actions; for anyone else, admins too, it answers 404 and is left out of every list. Every run acts as the creator, whether it was scheduled, started from the portal, chat or voice, or an approved action: its tool calls carry the creator, it gets the tools the creator is offered (owner-only tools only in the owner's agents), and its conversation and brain are theirs. Names stay unique across the household because each names a job; a taken name answers 409 without saying whose it is. On the Jobs page an agent's job is described only as a scheduled agent run and records only the outcome (`ok`, or `failed` with the outcome), never the agent's answer (history from before this change is cleared to the outcome too), and `Run now` there is refused (403) for anyone but the creator. A disabled user's agents don't run until they are enabled again.

**Approvals.** A call to an `approve` tool doesn't run. Friday stores the exact tool and arguments on the run, tells the model it was queued, and the run carries on. On the run's page you approve it, and Friday then executes exactly that call (no model involved), or reject it. Pending actions expire after 7 days. Use `approve` for anything that writes or sends: an agent reads tool output (web pages, issues, mail) that may try to steer it, and the tool list and `approve` are what limit what it can do. Tools that work in two steps don't combine with `approve` yet: `calendar_update_event` and `calendar_delete_event` only return a preview and a token for `calendar_confirm`, valid for 5 minutes, so approving the preview changes nothing. Approving `calendar_confirm` later doesn't work either, because the token has expired. For now an agent can create events with approval (`calendar_create_event`) but not change or delete them.

**Runs.** A run's prompt is a short preamble (the agent's name, the local date and time, that it runs unattended, how approvals work) followed by your instructions; it gets no module context (brain profile, agenda), so it calls `brain_recall` or `calendar_list_events` when its instructions say so. Its first message is the request you gave, or "Start your run now.". It runs on its model (chosen when the run starts and kept for every call of the run) with the tools of its list as they are when it starts, one run per agent at a time. Each run is recorded with its trigger (`schedule`, `portal`, `voice`, `chat`), outcome, tool calls, tokens and the model's final answer as summary, and as a conversation on the `agent` channel on the Conversations page. The 50 most recent runs per agent are kept. Results reach you through tools in its list (a notify tool from an MCP server, for example); the runtime adds no output of its own. "What did the weekly review say?" works too: `brain_recall_conversations` can search agent runs, and the nightly brain pass never learns from them.

**Starting one.** Besides its schedule and `Run now`, the core tool `run_agent` lets voice and chat start one of your agents marked startable: "run the weekly review for this week". Its declaration names no agents; your own enabled, startable agents are listed in your prompt, and another user's agent answers an error. It answers at once; the run happens in the background. Agents can't start agents.

**Sharing the model.** Agent model calls together hold at most one model slot at a time, whatever their providers, so on a provider with two or more slots (Gemini's `FRIDAY_LLM_CONCURRENCY` defaults to 2) chat and modules always have one free. With one slot agents and chat take turns.

| Variable | Default | Purpose |
|---|---|---|
| `FRIDAY_AGENT_TOOL_TIMEOUT_MS` | `60000` | Longest wait for one tool call of a run, or an approved action. |

Over HTTP: `GET/POST /api/agents`, `GET/PUT/DELETE /api/agents/:name`, `POST /api/agents/:name/run` (`{ "request": "..." }`, 409 while running), `GET /api/agents/:name/runs`, `GET /api/agents/runs/:id` (with its actions), `POST /api/agents/runs/:id/cancel`, `POST /api/agents/actions/:id/approve` and `/reject`, `GET /api/agents/tools` (the tools agents can be given), and `GET /api/agents/models` (the models you may pick, and the default).

## Users and login

Browsers log in through an OpenID Connect provider: the homelab's Authentik (set-up in [infra/README.md](infra/README.md#the-login-authentik)), or any other standard provider, such as Okta (see [Behind Okta](#behind-okta)). Friday is the client itself (`/auth/login`, `/auth/callback`, `POST /auth/logout`), with no proxy in front:

- **Who gets in.** Members of `FRIDAY_AUTH_USER_GROUP` (default `friday-users`) are members; members of `FRIDAY_AUTH_ADMIN_GROUP` (default `friday-admins`) are admins. Anyone else gets a "no access" page. A user is created at their first login (keyed on the provider's issuer and subject, never the email) and updated at every login; the first admin to log in is recorded as the household owner.
- **What needs a login.** Every `/api` request answers 401 without a session (also unknown paths), and the Talk page's `/ws/audio` connection is refused without one or from another origin. Admins alone may use Settings and the APIs behind it: configuration and secrets, MCP servers, models, remote module keys, voice devices, OAuth connections, jobs, alerts, users, and module reload, on/off and access; members get 403 and see no System section. `/health` and the portal's files need no login. Voice devices and remote modules keep their own keys. Scripts that called `/api` without logging in now get 401.
- **Sessions.** The cookie (`__Host-friday_session` on https) carries a random token; `friday.db` keeps only its hash and the provider's refresh token and latest ID token, both sealed with `FRIDAY_MASTER_KEY`. A session ends after 30 days without use. Once a day Friday refreshes its claims, so a changed role applies within a day and someone removed at the provider is logged out; when the provider is down, sessions keep working.
- **Logging out** ends the Friday session only. The logged-out page links to the provider's end-session endpoint with the session's ID token as `id_token_hint` (OpenID Connect RP-initiated logout, which Okta requires), so you can end the provider's login too, to switch accounts; the "no access" page offers the same link with that login's ID token. Sessions from before Friday kept ID tokens get the bare endpoint until their next daily refresh. `FRIDAY_AUTH_PROVIDER_NAME` (for example `Authentik`) is how these pages and Settings > Users name the provider; without it they say "your login provider". The portal sends you to the login when a session ends, after a streaming chat reply or a live Talk session has finished.
- **Settings > Users** lists everyone who logged in, with role, owner and login times. Disabling a user ends their sessions and Talk connections at once and refuses their logins until they are enabled again.
- **Privacy.** What you say to Friday and what it remembers for you are yours:
  - **Per user:** conversations (chat threads and Talk sessions), the brain (pages, profile, nightly runs), agents with their runs and actions. Nobody else can list, open, search, run or delete them, through any page, API, tool, prompt or job, and the nightly pass learns from your conversations into your brain only.
  - **Admins see no content.** The admin role is for the household's setup (configuration, devices, keys, users, jobs); an admin gets 404 for another user's conversation, page or agent like anyone. The Jobs page shows agent runs and nightly passes as outcomes and counts only.
  - **The household owner** (the first admin to log in; the dev user without auth) gets everything stored before users existed, and voice devices act for them until devices know who is speaking: a Voice PE's prompt, tool calls and conversations are the owner's, so whoever talks to it lands in the owner's history and brain.
  - **The owner's accounts.** Calendar and Spotify tools are the owner's only, until users connect their own: other users' chat turns, Talk sessions and agents don't get them, the agenda is in the owner's prompt only, and the Calendar page tells others it is the owner's.
  - **Who may use which module** is up to the admins, per module: see [Who may use a module](#who-may-use-a-module).
  - **The limit:** privacy holds inside Friday. Whoever operates the server can read every user's data in `friday.db`.
- **For modules.** A route gets `req.user` (`{ id, name, role }`), a tool call and prompt context get `user` (`{ id, name }`; the owner for a voice device). `ctx.users` gives the owner, the active users and an `onOwner` event; `ctx.conversations.forUser(id)` reads one user's conversations; a tool with `ownerOnly: true` is offered to and run for the owner only. See `packages/sdk/README.md`. The test host takes `user`, `users` and `owner` options.
- **Without auth configured** (no `FRIDAY_AUTH_ISSUER`), only the local machine gets in, as the dev user: the request must come from a loopback address (the socket's own, never forwarded headers) and be addressed to `localhost`, `127.0.0.1` or `[::1]`, so a reverse proxy on the same machine or a DNS-rebinding page doesn't get in. Friday refuses to start like that when `FRIDAY_PUBLIC_URL` is anything but `http://localhost` or `http://127.0.0.1`.

### Behind Okta

Friday needs nothing Okta-specific; set Okta up like this:

1. **An app integration**: OIDC, *Web Application*, with the grant types *Authorization Code* and *Refresh Token*, sign-in redirect URI `<FRIDAY_PUBLIC_URL>/auth/callback`, and client authentication with a client secret (Friday sends it as HTTP Basic, and uses PKCE as well). No sign-out redirect URI is needed: Friday sends no `post_logout_redirect_uri`. Put the client id and secret in `FRIDAY_AUTH_CLIENT_ID` and `FRIDAY_AUTH_CLIENT_SECRET`.
2. **`FRIDAY_AUTH_ISSUER`** is the authorization server's issuer exactly as its discovery document gives it: `https://<org>.okta.com/oauth2/default` for the default custom authorization server, or `https://<org>.okta.com` for the org authorization server. Friday refuses a login whose discovery or ID token names another issuer.
3. **Groups.** Create `friday-users` and `friday-admins` (or point `FRIDAY_AUTH_USER_GROUP` / `FRIDAY_AUTH_ADMIN_GROUP` at your own) and assign the app to them. Okta sends no groups by default, and without them nobody gets in, so add a `groups` claim filtered to Friday's groups (for example *Matches regex* `friday-.*`): on the org authorization server as the app's *Groups claim filter*; on a custom one as a claim of value type *Groups*, included in the ID token or userinfo, in **any scope** (Friday asks only for `openid email profile offline_access`).
4. **Refresh tokens.** Friday refreshes claims once a day while a session is used. Okta's default access policy rule lets a refresh token expire after 7 days without use, so after a week away the session ends and the user logs in again (without a password while their Okta login lasts). To match Friday's 30 days, raise that idle window in the custom authorization server's access policy rule.
5. **`FRIDAY_AUTH_PROVIDER_NAME=Okta`**, so the logged-out page offers "Log out of Okta".

Okta accepts an expired ID token as `id_token_hint`, so the logout link works long after the login. Should it ever show an error, signing out of the Okta dashboard ends the Okta login too. Moving an existing Friday from one provider to another is not supported: users are keyed on issuer and subject, so everyone would start as a new user without their conversations, brain or agents.

## Configuration, storage and keys

Core keeps a SQLite database (`friday.db` in `FRIDAY_DATA_DIR`, a PVC in k8s) for these things:

- **Configuration values.** Every key a module declares shows up under Settings > Configuration as `set`, `pending` or `env`, split into two tabs, one table each with a row per key and chips for the modules that request it. The Configuration tab holds plain values (URLs, ids), shown in the row and stored as plain text. The Secrets tab holds keys the module declared `secret: true` (tokens, API keys); they are encrypted with `FRIDAY_MASTER_KEY` and never shown again after saving. Click a row to edit in a side panel. Stored values win over the environment; `Save and reload` applies them without restarting Friday (it reloads every ticked module). Tick the scopes a value is for: one or more of the modules that request it, or `global (all modules)`; global and the modules exclude each other, and saving writes one copy per ticked module. The panel ticks every module that already has a copy (for a plain value, only those holding the value shown, so an override isn't overwritten by accident), so saving a new token updates all of them. To give another module a value that is already stored, including a secret you can't see any more, tick it and leave the value empty: the panel says which copy it takes, and Friday copies it on the server. Unticking a module doesn't remove its copy; `Clear` does. A module-scope value wins over the global one for that module; the Scope column shows `global +1` when a key is stored in more than one scope, and the side panel lists every stored copy with its own `Clear`, marking the ones that override the global value. Core requests `GEMINI_API_KEY` the same way (chip `core`, scope `core`): a key saved there wins over the environment and applies to the next voice session and model call, with no reload. Without a master key only secrets are disabled; plain configuration keeps working.
- **Remote module keys.** Settings > Remote modules issues a key per module id (shown once, stored hashed) and can revoke it, which disconnects the module immediately. `FRIDAY_MODULE_KEYS` remains a fallback.
- **Module storage.** Modules get `ctx.storage` (`get`, `set`, `delete`, `list`), a JSON key-value namespace per module. The test host provides an in-memory one.
- **Module tables.** Modules that declare `migrations` own tables named `<id>__*` (`-` in the id becomes `_`) and reach them through `ctx.db`, each on its own connection, which is refused everything outside that prefix. `module_schema` records each module's schema version, so a restart or reload runs only new migrations. Tables and versions stay when a module is disabled or removed. A module whose recorded version is newer than its code (after rolling back an image) fails to load instead of touching its data.

The fixed prompt (`prompts` in `packages/core/src/config.ts`) tells Friday that you speak Dutch or English and to answer in the language you speak, unless you ask for another one. In voice sessions it also treats a whole utterance that seems to be in another language as misheard Dutch (names and titles don't count); typed chat is answered in whatever language you type.

Modules can also add context to Friday's system prompts (`ctx.prompt.addContext`). The voice prompt is built when a session opens and kept for that session; the chat prompt is built when each turn starts. Module context follows the fixed prompt in module load order, and each module's contribution is cut to `FRIDAY_PROMPT_CONTEXT_MAX_CHARS` (default `12000`) characters.

The Modules page (System > Modules) has a `Reload` button per in-process module, and `POST /api/modules/<id>/reload` does the same over HTTP. See `infra/README.md` for generating the master key and what happens if it is lost.

### Turning modules on and off

Not every module applies to every Friday: one without Sonos speakers has no use for `sonos`. An admin turns an in-process module off with its switch on System > Modules, or with `PUT /api/modules/<id>/enabled` and `{ "enabled": false }`. The choice is stored in `friday.db` and kept across restarts; there is no environment variable for it (a leftover `FRIDAY_MODULES` is ignored, with a warning at startup). A module nobody turned off is on, so a new install and a module added in a later release start enabled.

Turning a module off stops it the way a reload does: its tools, routes, pages, jobs and prompt context go, and a job that is running is cancelled. A voice session that is already open keeps the tool list it started with and gets `unknown tool` if it calls one of them. Its data, stored configuration and OAuth grants are kept. Its configuration keys drop out of Settings > Configuration unless another module or core declares them too, or a value is stored for them. There, the module is shown as `(off)`: its stored values can still be seen, changed or cleared, and saving one doesn't reload it. Turning it on again starts it the way startup does: the configuration check, any pending migrations, then `init`. A disabled module can't be reloaded (409). Core, MCP servers (which have their own switch) and remote modules can't be turned off here.

### Who may use a module

Turning a module off takes it away from everyone. To keep it for some people, an admin opens the module's drawer on System > Modules and sets its **Access**. That works for an in-process module, an MCP server and a remote module alike, and is stored in `friday.db` (`PUT` and `DELETE /api/modules/<id>/access`, admins only):

- **Everyone** (the default, also for a module nobody set): every user gets the module. Tools ticked as **restricted**, or matched by a pattern such as `HomeAssistant__*delete*` (`*` matches anything), go only to the chosen users. Members can then use Home Assistant's lights and states without getting `restart_ha` or the tools that delete or rewrite its configuration.
- **Chosen users**: only the chosen users get the module at all.
- **Who counts as chosen.** The household owner always does, listed or not. Other admins don't, unless they are chosen. A disabled user keeps their place, for when they are enabled again.
- **What "not getting it" means.** A user who may not use a tool isn't offered it in their chat turns, Talk sessions or the runs of their agents, nor in `/api/tools`. A call to it anyway answers that it isn't available to them. Without access to the module at all, they also don't get its prompt context. Its routes answer 403 (`no_access`), and it is left out of their menu and `/api/modules`; opening its page says it isn't available to them.
- **Voice devices** act for the owner, so they get everything.
- **Core and the builtin module** (timers, alarms, the time, `run_agent`, ending a conversation) are always everyone's and have no access setting.
- **Owner-only tools** (Calendar, Spotify) stay the owner's whatever the setting says.

A change applies from the next chat turn, request, agent run and voice or Talk session. A session that is already open keeps its tool list, but a call to a tool its user no longer may use is refused, and so is approving an agent's parked action for such a tool. The setting outlives the module being turned off, reloaded or disconnected; deleting an MCP server deletes it. A restricted list fails open for tools a module adds later, so the drawer marks tools that appeared since the setting was last saved as **new**. Patterns catch the ones with similar names.

## Background jobs

Core runs scheduled work without a conversation. An in-process module declares a job in `init`:

```ts
ctx.jobs.schedule({
  name: "nightly",                 // job id: <module id>/nightly
  cron: "0 3 * * *",               // five-field cron in FRIDAY_TIMEZONE (default Europe/Amsterdam), or everyMs: 900_000
  timeoutMs: 10 * 60_000,          // optional
  run: async ({ signal, log, trigger }) => ({ summary: "deleted 12 conversations" }),
});
```

`ctx.jobs.trigger("nightly")` starts it on demand. Remote modules have no `ctx.jobs`. Behaviour:

- **Time zone.** Cron is evaluated in `FRIDAY_TIMEZONE`, resolved like core's other keys: the value saved for `core`, then the global one, then the environment. Unset or invalid means `Europe/Amsterdam`, the same fallback every module uses; an invalid value is logged as an error. Saving or clearing it in Settings > Configuration re-plans every cron job at once, no restart; on the day of the change a daily job can run twice or skip once, because its next run is planned afresh from that moment. The drawer saves `FRIDAY_TIMEZONE` globally by default (several requesters share it), which reaches cron and every module. A value saved for one module overrides the global one for that module: the drawer lists it under "Stored values" as overriding global, with a `Clear` for just that copy. Modules resolve the zone with `householdTimeZone(ctx.config, warn)` from `@friday/sdk`, which reads it per call and warns once per invalid value.
- **No overlap.** A run that comes due while the previous one is still going is recorded as `skipped`. After a timeout, reload or shutdown the handler's `signal` is aborted, and the job doesn't run again until the handler has actually settled.
- **Catch-up.** Core stores the due time of each job's last scheduled run. If one or more due times passed while Friday was down, the job runs once (trigger `catch-up`) `FRIDAY_JOB_CATCHUP_DELAY_MS` (30 s) after startup, then continues on its schedule. A new job waits for its first due time, and a quick module reload doesn't cause a catch-up.
- **History.** Every run is recorded with trigger (`schedule`, `catch-up`, `manual`, `module`), start, duration, outcome (`ok`, `failed`, `skipped`, `cancelled`), summary and error; the last `FRIDAY_JOB_HISTORY` (50) runs per job are kept. A failing run never affects the schedule or the server. Runs still going when Friday is killed are marked `cancelled` at the next start.
- **Core's own jobs.** `core/conversation-retention` at 04:00 (see [Conversations](#conversations)) and `core/oauth-keepalive` at 05:00 (see [OAuth connections](#oauth-connections)).

Settings > Jobs shows every job with its schedule, next run and last outcome, with the run history and `Run now` in a side panel. Over HTTP:

```sh
curl -s localhost:8080/api/jobs                                  # jobs, next run, running, last run
curl -s localhost:8080/api/jobs/<owner>/<name>/runs              # run history, newest first
curl -s -X POST localhost:8080/api/jobs/<owner>/<name>/run       # 202 { runId }, 409 when running, 404 unknown
```

## Text generation for modules

Work that happens outside a conversation (a nightly pass over transcripts, summaries, classification) can call a text model through `ctx.llm.generate`. Core owns the provider, the key and the model choice (see [Models](#models): by default Gemini `generateContent`, not Live, with `GEMINI_API_KEY`); modules pick a tier (`standard` or `fast`) and can ask for JSON validated against a schema. Failures are typed (`unavailable`, `invalid_output`, `blocked`, `invalid_request`, `cancelled`), calls take an abort signal, and transient errors are retried twice. Remote modules don't get it. See `packages/sdk/README.md` for the request shape and error handling.

| Variable | Default | Purpose |
|---|---|---|
| `FRIDAY_TEXT_MODEL` | `gemini-flash-latest` | Model for the `standard` tier when System > Models assigns none. The alias follows Google's current Flash model; pin a name for stable behaviour. |
| `FRIDAY_TEXT_MODEL_FAST` | `FRIDAY_TEXT_MODEL` | Model for the `fast` tier when none is assigned. |
| `FRIDAY_LLM_CONCURRENCY` | `2` | Model calls in flight at once on the built-in Gemini provider; the rest wait in order. Other providers have their own limit. |
| `FRIDAY_LLM_TIMEOUT_MS` | `120000` | Per-attempt limit, unless a request sets `timeoutMs`. |
| `FRIDAY_LLM_MAX_RETRY_WAIT_MS` | `60000` | Longest wait before retrying a rate-limited call (HTTP 429). Core waits as long as Gemini asks, up to this; a longer requested wait or an exhausted daily quota fails at once. A request's `maxRetryWaitMs` overrides it. |

These calls cost money even when nobody is talking. Every call logs one line when it settles, with the module, the model (and the version that answered), token counts, latency, attempts and outcome, and never the prompt or the answer:

```
llm: [brain] gemini-flash-latest (gemini-3.8-flash) ok in=1834 out=212 think=640 2.4s (1 attempt)
llm: [brain] gemini-flash-latest (gemini-3.8-flash) ok in=1834 out=212 think=640 41.9s (2 attempts: 429 wait 39s)
llm: [brain] gpu-box/qwen3:14b ok in=~2100 out=~180 18.3s (1 attempt)
```

The last line is a model on another provider (named `<provider>/<model>`) whose server reported no usage, so the counts are estimates (`~`).

## Models

Friday's text work (chat, agents and `ctx.llm` modules such as the brain) can run on other models than Gemini, such as smaller models on your own hardware, which keeps conversations in the house and costs nothing per call. Voice stays on Gemini Live. An admin sets this up on **System > Models** (the API is `/api/llm`, admins only):

- **Providers.** Gemini is built in (its key is `GEMINI_API_KEY`, its limit `FRIDAY_LLM_CONCURRENCY`) and can't be changed. Add OpenAI-compatible servers (Ollama, vLLM, llama.cpp, OpenAI itself) with a name, a base URL such as `http://192.168.1.90:11434/v1`, an optional API key, and how many calls may run on it at once (default 1). The key is encrypted with `FRIDAY_MASTER_KEY` and never shown again; leave the field empty to keep it.
- **Models.** A model is a provider's model name (`qwen3:14b`, `gemini-3.8-pro`) with a label. **Everyone** decides whether members may pick it for their agents; admins may pick any. `Test` sends one short call and shows the time and token usage, or the error. A model a role, a module or an agent still uses can't be removed, and neither can a provider that still has models; the message says where they are used.
- **Assignments.** Pick a model for each role: modules' `standard` and `fast` tiers, chat, and agents. `Default` keeps the environment's model on Gemini (`FRIDAY_TEXT_MODEL`, `FRIDAY_TEXT_MODEL_FAST`, `FRIDAY_CHAT_MODEL`), so nothing changes until you assign something. **Module overrides** give one module its own model per tier: the brain's `standard` tier on a local model, for instance, while other modules stay on Gemini. A change applies to the next call, chat turn or agent run, without a restart; a turn or run already going stays on the model it started with.
- **No fallback.** When a model's server can't be reached, the call fails like any unreachable model (`unavailable`, after its retries), and so does the chat turn, agent run or job. Friday never sends the call to another model, so what you assigned to stay local stays local.
- **Estimated usage.** Some servers report no token counts. Friday then estimates them (about four characters per token, over what was sent and received), marks them `~` in the log and on agent runs, and agent token budgets count them.
- **Concurrency.** Each provider has its own limit, so a slow local model doesn't hold up chat on Gemini.

## OAuth connections

Services like Spotify, Google and GitHub need an OAuth login in a browser and tokens that expire. Core keeps one connection per provider in `friday.db`. The client secret and both tokens are encrypted with `FRIDAY_MASTER_KEY`, so without it connections can't be saved or used. A module asks for access in its manifest and reads a fresh access token through `ctx.oauth`:

```ts
export default defineModule({
  manifest: {
    id: "spotify",
    label: "Spotify",
    oauth: [{ provider: "spotify", scopes: ["playlist-read-private"], description: "Read your playlists" }],
  },
  init(ctx) {
    ctx.defineTool({
      name: "list_spotify_playlists",
      description: "The user's Spotify playlists",
      handler: async () => {
        const token = await ctx.oauth.token("spotify"); // refreshed first when it expires within a minute
        // ... fetch with Authorization: Bearer <token>
      },
    });
  },
});
```

- **Grants.** A request alone gets a module nothing. You grant access per module on the connection, and only granted modules get the token. Granting, revoking and connecting apply to the next `ctx.oauth.token` call without a reload, and a module loads whether or not its provider is connected. `ctx.oauth.token` rejects with an `OAuthError` (exported from `@friday/sdk`) of kind `not_connected`, `not_granted` or `refresh_failed`. Its message says what to do under Settings > Connections, so a tool can pass it on.
- **Scopes.** Friday asks the provider for the scopes the granted modules request, plus any extra scopes you add. When a newly granted module needs a scope the stored login lacks, the connection lists it as missing and offers `Reconnect`. There is one token per provider, so a granted module can use every scope the token carries.
- **Providers.** Every Arctic provider with a plain client-id/secret constructor is in the catalogue (`GET /api/oauth/providers`), with its quirks handled by Arctic. Anything else that speaks standard OAuth2 connects as a generic provider with its authorization and token URLs (https, PKCE). A module can name those URLs in its request to pre-fill the connection. Providers that need a domain or tenant (Auth0, GitLab, Okta, ...) connect as generic providers.
- **Redirect URI.** `<base>/api/oauth/<provider>/callback`, where the base is `FRIDAY_PUBLIC_URL` (core key, also settable in the portal) or, unset, the address the portal is opened at. Register exactly that URI with the provider; the connection's side panel shows it.
- **Kept alive.** Some providers drop a refresh token that goes unused (Google after six months, Microsoft sooner). So the `core/oauth-keepalive` job refreshes every connected login at 05:00, whether a module used it or not, keeping the scopes the login already has. A login the provider refuses goes to `error` with the provider's message, and the run fails and names it, so a revoked login shows up within a day on the Connections and Jobs pages; later runs keep naming it under "still needs reconnect" until you reconnect. A provider that is unreachable, or doesn't answer within 30 seconds, is retried the next night, and the others are refreshed regardless. `Run now` on the Jobs page checks all logins at once. It can't help a Google app left in "Testing" mode (its refresh tokens end after 7 days; publish the app) or a provider that doesn't refresh at all. The connection's updated time moves with each refresh.
- **Tokens stay in core.** No HTTP endpoint returns a token or a client secret. Remote modules have no `ctx.oauth`; they bring their own credentials.

Settings > Connections lists every provider that has a connection or that a module requests, with a status dot (`connected`, `disconnected`, `error`, or not set up), the requesting modules (✓ when granted) and whether scopes are missing. To set one up:

1. Create an app (OAuth client) at the provider and register the redirect URI the side panel shows, exactly as shown. Locally, open the portal at `http://127.0.0.1:<port>` rather than `localhost`: Spotify, for one, refuses `http://localhost` redirect URIs.
2. Open the provider's row, enter the client id and secret, and `Save`. For a provider no module requests, use `New connection`; pick `Generic OAuth2` for one outside the catalogue and enter its URLs.
3. Turn on the grant for each module that may use it, then `Connect`. Friday sends you to the provider's login and back to the same panel, which shows `connected` or the provider's error.

When a granted module later needs a scope the login lacks, the row says it needs a reconnect and the panel names the scope and the module; `Reconnect` logs in again with the new set. A failed Reconnect leaves the working login as it was. With `FRIDAY_PUBLIC_URL` set, `Connect` from another address (the LAN IP, a port-forward) first moves to the public URL, because that's where the provider sends you back. Changing the client id or secret clears the stored login; changing a generic provider's URLs needs the client secret again. `Delete` forgets the connection, its tokens and its grants (remove Friday's access at the provider too if you want that). Without `FRIDAY_MASTER_KEY` the page shows a banner and nothing can be saved.

The login is `GET /api/oauth/<provider>/authorize`, which redirects to the provider with a one-time state (and PKCE where the provider supports it). The provider redirects back to the callback, which checks the state against an `HttpOnly` cookie, exchanges the code and returns to the portal. A login left for more than 10 minutes, or interrupted by a restart, has to be started again. Over HTTP:

```sh
curl -s localhost:8080/api/oauth/connections                                    # connections, requests, grants, missing scopes
curl -s -X PUT localhost:8080/api/oauth/connections/spotify -d '{"clientId":"…","clientSecret":"…"}'
curl -s -X PUT localhost:8080/api/oauth/connections/spotify/grants/spotify      # grant; DELETE revokes
```

## Remote modules

A module does not have to run inside Friday. `runRemote` from `@friday/sdk/remote` runs the same `defineModule` on another machine, dials `ws(s)://<friday>/ws/modules`, authenticates with a key, and serves its tools over MCP on that socket. While the connection is up its tools are registered as `<id>__<tool>` and listed under `/api/modules` with status `connected`; when the process stops or the network drops, they are removed. The remote reconnects with backoff (1 s to 30 s) and only gives up when Friday rejects the key.

Server side, create a key under Settings > Remote modules (or set `FRIDAY_MODULE_KEYS=<id>=<key>,...` as a fallback). Client side:

```ts
import { runRemote } from "@friday/sdk/remote";
import myModule from "./module.js";

const handle = runRemote(myModule, { url: "wss://friday.thewhite.nl/ws/modules", key: process.env.FRIDAY_MODULE_KEY! });
process.on("SIGINT", () => void handle.stop());
```

Gemini binds the tool list when a conversation starts, so **new or removed remote tools apply to the next conversation**, not the one already open. `remote/simracing` is the first remote module; see its README for running it on Windows.

## Jellyfin + Apple TV (Infuse)

Tools in `modules/media`:

- `list_episodes_to_watch` – Jellyfin Next Up or recently added episodes.
- `search_library` – find series and movies by name, with watch state.
- `get_next_episode` – for a series, picks the episode to continue with: partially watched → next unwatched → episode 1.
- `play_on_apple_tv` – wakes the Apple TV through Home Assistant, deep-links Infuse to the stream, and marks the item played in Jellyfin (Infuse does not report progress for URL streams).

"Let's continue Band of Brothers" chains search → next episode → play.

Setup:

1. Jellyfin: Dashboard → API Keys → create one. Set `JELLYFIN_URL`, `JELLYFIN_API_KEY`, and optionally `JELLYFIN_USER` (display name).
2. Home Assistant with the Apple TV integration set up. Create a long-lived access token (profile → Security) and set `HA_URL`, `HA_TOKEN`, and `HA_APPLE_TV_ENTITY` (the `media_player.*` entity of the Apple TV).
3. Infuse 7.6.2 or later on the Apple TV. Playback uses `infuse://x-callback-url/play?url=<jellyfin stream url>`; the Apple TV must be able to reach `JELLYFIN_URL` (override with `JELLYFIN_PUBLIC_URL`).

The stream URL embeds the Jellyfin API key, so keep this on your LAN.

## Sonos (via Home Assistant)

`modules/sonos` plays Spotify music on the Sonos speakers, groups them for multi-room playback and sets their volume, all through Home Assistant's Sonos integration. Friday never talks to the speakers itself, so it needs no host networking or discovery. Tools, on voice and chat:

- `sonos_list_speakers`: every speaker with its room (Home Assistant area), model, state, volume, group and what is playing.
- `sonos_play`: `speakers` plus `uris`, Spotify track, album, playlist, episode or show URIs or `open.spotify.com` links. The first replaces the queue and the rest are added after it. The speakers named become exactly one group: a home theatre (Arc, Beam, Ray, Playbar, ...) leads when one is named, and speakers that weren't named leave the group. Artist URIs are refused. Play the artist's tracks, an album or a playlist instead.
- `sonos_pause`, `sonos_resume`, `sonos_stop`: sent to each named speaker's group leader, so they act on the whole group.
- `sonos_set_volume` (0-100): per speaker, also when grouped.
- `sonos_ungroup`: the named speakers, or every group when none are named.

Speakers are named by room ("Bedroom"), name or entity id, matched without regard to case or punctuation. A room means every Sonos speaker in it that is online (an offline one doesn't block the rest), accents don't matter ("Kuche" finds "Küche"), and a voice device's own area works too, so "play this here" needs no list call first. The speaker list is read from Home Assistant on every call with one template request (`POST /api/template`), so groups and states are never stale. Only `media_player` entities of the `sonos` integration count: Home Assistant group entities and Sonos devices from other integrations are left out. Successful actions are `SILENT`, so Friday doesn't talk over the music.

Setup: the Sonos integration in Home Assistant, with each speaker in its area. The module uses the same `HA_URL` and `HA_TOKEN` as `media`. Store them for both `media` and `sonos` (Settings > Configuration: tick both; when they're already stored for `media`, tick `sonos`, leave the value empty and save to copy them), or globally, or in the environment. The module is `failed` until both are set; turn it off under System > Modules if you don't want it. There is no Spotify search here: the model passes URIs it has, typically from [`search_spotify`](#spotify) or `list_spotify_playlists`.

## Travel time (TomTom)

`modules/travel` has one tool, `get_travel_time`, on voice and chat. "How long to drive to Schiphol?" or "when do I have to leave to be in Utrecht at nine?" It is car travel only.

- `origin` and `destination` are place names, addresses, points of interest, or a `lat,lon` pair (coordinates skip the lookup). The answer names the places TomTom actually matched, so a wrong match shows up ("to Schiphol-Rijk, 12 min").
- Without a time, it routes on live traffic. `departAt` or `arriveAt` (one, never both) routes on predicted traffic; `arriveAt` gives the latest departure that still makes it. A time without an offset is read in `FRIDAY_TIMEZONE`, and a time in the past is refused rather than quietly answered for now.
- The result has `durationText` ("1 hour 12 min") for Friday to read out, plus seconds, distance, traffic delay, and departure and arrival times.
- Place lookups are cached for 24 hours (a lookup that found nothing for 10 minutes); routes never are.

Setup: create a key at [developer.tomtom.com](https://developer.tomtom.com) with the **Routing** and **Places Search** products enabled (they are separate entitlements), and set `TOMTOM_API_KEY` in Settings > Configuration, then reload the `travel` module once. Changing the key later needs no reload; the next call uses it. A key without the right entitlement fails with TomTom's own "not allowed to access this endpoint" message, which is not the same as a wrong key. The module is `failed` until the key is set; turn it off under System > Modules if you don't want it. The key is sent as a query parameter (TomTom requires it) and is never logged.

## Dependency-Track

`modules/dependency-track` answers vulnerability questions from an [OWASP Dependency-Track](https://dependencytrack.github.io/docs/next/) **5** server (5.2 or later; a 4.x server is refused with its version). Projects there can be hosts, container images or applications, and Friday reports them by name, version, tags and classifier, without mapping them to hosts itself. Read tools, on voice, chat and agent:

- `dtrack_vulnerability_impact` (`id`): "are we vulnerable to CVE-2021-44228?" It looks the id up in NVD, GitHub and OSV, adds the aliases of what it finds (a Maven finding is often recorded under its GHSA id), and searches the portfolio's findings for each of those ids, at most 10. The result lists the affected projects (open findings, at most 25) with the component, version and purl, separately from the triaged ones (not affected, false positive, resolved or suppressed). It also gives the vulnerability's severity, CVSS, EPSS and whether it is a known exploited vulnerability. "Not affected" only covers projects whose SBOM is in Dependency-Track, and the answer says so. At most 500 findings are read.
- `dtrack_find_component` (`query`, optional `version`): "where do we run log4j-core?" `query` is part of a name, or a purl prefix (`pkg:maven/org.apache.logging.log4j/log4j-core`). Only active projects count.
- `dtrack_project_findings` (`project`, optional `version`, `minSeverity`, `includeSuppressed`): "what's open on web-01?" It gives the counts per severity and the open findings, most severe first (50 at most). A name without an exact match uses the one project that contains it, or asks which of several is meant.
- `dtrack_portfolio_summary`: projects, vulnerable projects, findings per severity, audited and suppressed counts, and the risk score.

Every finding in a result has a short `ref` (`f7k2q`), valid for 2 hours. Triage works through refs, on voice and chat only:

- `dtrack_set_analysis` (`findings`: refs, `state`, optional `justification` (only with `NOT_AFFECTED`), `response` and `suppress`, and a required `details`, the reason) changes nothing. It shows each finding's current and new analysis and returns a token that works once, for 5 minutes, and only for the user who previewed it.
- `dtrack_confirm` (`token`), once the user agreed, records the decision in Dependency-Track with the comment "Set through Friday by <name>". A finding whose analysis someone changed since the preview is skipped rather than overwritten. Moving a finding away from `NOT_AFFECTED` clears its justification; a vendor response or suppression the decision doesn't mention stays as it was, and the preview shows both.

Agents get only the read tools, because a confirmation token would expire before an approval. A scheduled agent can still report new criticals.

Setup:

1. In Dependency-Track, create an API key: a service account (5.2+, Administration > Access Management) or a team. Give it `VIEW_PORTFOLIO` and `VIEW_VULNERABILITY`, plus `VULNERABILITY_ANALYSIS_UPDATE` if Friday may triage. Without the last one, the triage tools fail naming that permission. With portfolio access control on, give the key's team access to every project, or `PORTFOLIO_ACCESS_CONTROL_BYPASS`, or "not affected" may only mean "not visible".
2. Set `DTRACK_URL` (the **API server**, e.g. `https://dtrack-api.example.com`; a trailing `/api` is fine) and `DTRACK_API_KEY` in Settings > Configuration, then reload the `dependency-track` module once. Later changes need no reload. Friday doesn't follow redirects, so pointing it at the frontend fails with a message saying so.
3. To keep triage to some people, open the module's **Access** under System > Modules and mark `dtrack_set_analysis` and `dtrack_confirm` as restricted (see [Who may use a module](#who-may-use-a-module)).

The module is `failed` until both keys are set; turn it off under System > Modules on a Friday without Dependency-Track. The key is sent only in the `X-Api-Key` header and never logged. Requests time out after 15 seconds.

## Spotify

`modules/spotify` (ported from Jarvis) has two tools on voice and chat:

- `search_spotify` (`query`): up to 10 tracks (name, artist, album, URI), artists (name, URI) and albums (name, artist, year, URI). It finds things and their URIs; it doesn't play anything.
- `list_spotify_playlists`: up to 50 of your playlists, your own and followed ones, with owner, track count and URI.

Both tools are the household owner's only, since the connection is their Spotify account: other users aren't offered them (see [Users and login](#users-and-login)). The module has no configuration keys. It requests the `spotify` connection (scopes `playlist-read-private` and `playlist-read-collaborative`) and loads whether or not that is set up; until it is, the tools answer with what to do. Setup:

1. Create an app at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) with the Web API. Add the redirect URI from Settings > Connections > Spotify: `https://friday.thewhite.nl/api/oauth/spotify/callback` in production, `http://127.0.0.1:<port>/api/oauth/spotify/callback` locally (Spotify refuses `localhost`).
2. A new app is in development mode: add your own Spotify account under the app's *Users and Access*, or Spotify answers 403.
3. In Settings > Connections, open Spotify, enter the app's client id and secret, `Save`, turn on the grant for `spotify`, and `Connect`.

Spotify errors are explained in the tool's answer: 401 means reconnect, 403 a missing permission or an account the app doesn't allow, 429 a rate limit (with the wait Spotify asked for). Requests time out after 10 seconds. The token is never logged or returned.

## Calendar (iCloud and Work)

`modules/calendar` gives Friday the household owner's calendars (its tools, the agenda in the prompt and the Calendar page are the owner's only; other users get no calendar until they can connect their own) from two sources, each optional: your iCloud calendar over CalDAV, and a read-only copy of your Work calendar (Outlook) that arrives through the homelab intake. The module loads when at least one of them has both of its keys. It discovers the iCloud account's calendars itself, so a calendar shared with you later just shows up.

iCloud setup:

1. Your Apple ID needs two-factor authentication (it almost certainly has it).
2. At [account.apple.com](https://account.apple.com), go to **Sign-In and Security > App-Specific Passwords**, add one called "Friday", and copy it (`abcd-efgh-ijkl-mnop`; it is shown once).
3. In Settings > Configuration, set `ICLOUD_USERNAME` to your Apple ID email and `ICLOUD_APP_PASSWORD` to that password, then reload the `calendar` module once.

Your normal Apple ID password does not work here; iCloud only accepts app-specific passwords for CalDAV. The password also opens mail and contacts over IMAP and CardDAV, so it is stored as a secret (encrypted, write-only), only ever sent to `*.icloud.com`, and never logged. Revoke it on its own by deleting "Friday" on the same page; changing your Apple ID password revokes every app-specific password at once. A rejected password makes the tools say so and point back here. A new one saved in the portal is used from the next request, without a reload. The module is `failed` until both keys of iCloud or of the intake are set; turn it off under System > Modules if you don't want it.

### Work calendar (Outlook, read-only)

Friday can't reach the employer's Outlook tenant, so a Power Automate flow sends a full copy of the work calendar every hour to the intake service on the homelab (`192.168.50.10:8081`). The flow uses "Get calendar view of events (V3)" for one month back to six months ahead, so every item is one meeting at one time (recurring meetings come already expanded, moved occurrences in their new slot), with UTC offsets.

Friday reads it with `POST $INTAKE_URL`, `Authorization: Bearer $INTAKE_KEY`, body `{"subject":"calendar"}`, from the `calendar/refresh` job every 5 minutes, so a new copy is in Friday about 5 minutes after the flow ran. In k8s both keys come from the `intake` Secret in the `friday` namespace (`envFrom` in `deploy/k8s.yaml`).

**Reading the intake removes what it returns.** Friday therefore stores the newest copy in friday.db before using it (it survives restarts), and a poll that finds nothing keeps that copy. Set `INTAKE_URL` and `INTAKE_KEY` in **one place only**: a laptop, a worktree or a second deployment with them set would take the deliveries meant for the deployed Friday. In `.env.example` they are commented out, with this warning. When several deliveries are waiting, the newest usable one wins and the others are dropped. A delivery whose events have no time offset (the old "Get events" format) or no valid events at all (an empty list included: the window always holds meetings, so it is a fault in the flow) is refused, the previous copy is kept, and the error shows in the portal. A copy of exactly 256 events is flagged, since that is where Outlook's connector cuts off.

The Work calendar is listed after the iCloud calendars as **Work** (or **Work (Outlook)** when iCloud also has a calendar called Work). It is read-only: Friday lists and searches it, includes it in the agenda and reports its meetings as overlaps, but refuses to create, change or delete there ("change it in Outlook"). How meetings show up:

- Times are shown in `FRIDAY_TIMEZONE`. All-day events keep the dates Outlook gives them.
- "Geannuleerd: …", "Canceled: …" and "Cancelled: …" meetings lose the prefix and get the status `cancelled`. Otherwise `showAs` gives `tentative`, `free` or `out of office`. Free and cancelled meetings never count as overlaps.
- Meeting links and "Microsoft Teams Meeting" become `online`; room names are kept, without their leading underscore (`Microsoft Teams Meeting; _Video Conference; SkyLounge` reads as `online, Video Conference, SkyLounge`).

The flow's window isn't in the copy, so when `calendar_list_events` reaches outside one month before to six months after the copy was received, the result says which dates the Work calendar covers, so that no work events there aren't read as free time. If you change the flow's window, change `COVERAGE` in `modules/calendar/src/work.ts` with it.

Reading and adding, on voice and chat:

- `calendar_list_events`: "What's on Thursday?", "When is the dentist?". Takes `from`/`to` (dates or date-times; a `to` date includes that whole day), an optional `query` (every word must appear in the title, location or notes) and `calendar` (by name). Without `from` it starts today; without `to` it covers only the day `from` falls on (so `{}` is today), or 365 days with a query. Its description tells Friday to always pass the days you asked about, and a wider `to` for "anything coming up?". Every result says which days it searched (`covers: "Mon 5 Oct - Sun 11 Oct"`), so an empty answer isn't taken for a free week. At most 366 days and 50 events per call. Recurring events are expanded, moved and cancelled occurrences included. Results are kept small, because a chat sends every earlier tool result again on each turn. Each event has a `title` and a readable `when` in `FRIDAY_TIMEZONE` (`Thu 8 Oct, 15:00-16:00`, `Mon 12 Oct - Fri 16 Oct, all day`, with the year outside the current one). It has `location`, `status` (for work meetings that have one), `notes` (cut to 200 characters) and `recurring: true` only when they apply. Only an event Friday can change has a short `id` (like `e7k2`, valid for two hours after it was last listed). When all events are in one calendar (the same calendar, not just the same name), the result names it once as `calendar`; otherwise each event has its own. Read-only calendars (the Work calendar, subscriptions) give their reason once under `readOnly`, keyed by calendar name, and an invitation has its own `readOnly` reason. A Work meeting takes about 100 characters. When iCloud can't be reached, the Work calendar's events still come back, with a note saying the iCloud calendars were left out.
- `calendar_create_event`: "Put the plumber in for Tuesday at nine". Takes `title`, `start`, and optionally `end` (an hour later by default; for all-day events the last day), `allDay` (implied by a date), `location`, `notes`, `calendar` (else the default), `repeat` (`daily`/`weekly`/`monthly`/`yearly`) and `repeatUntil`. It is created at once; the result has a `say` read-back and lists overlapping timed events, work meetings included (not free or cancelled ones), so Friday can mention a clash.

Changing and deleting go through a confirmation step that the model can't skip:

1. `calendar_update_event` (title, start, end, location, notes; an empty location or notes clears it; a new start keeps the duration) or `calendar_delete_event` take an `id` from a list result. They change nothing: they return a `before`/`after` preview, overlaps at the new time, and a `token`.
2. Friday reads the change back ("Move the dentist from 2 to 3 on Thursday?").
3. Only after a yes does it call `calendar_confirm` with the token. A token works once and for 5 minutes, and the write is conditional on the version that was previewed: if the event was changed on your phone in between, nothing is applied and Friday gets the current version instead.

For a recurring event Friday has to say whether it means only this occurrence (`scope: "occurrence"`) or the whole series (`"series"`), and asks you when that isn't clear. A whole series can only move to another time of day ("move the standup to 10"); changing its days is left to the Calendar app. Invitations organised by someone else, read-only calendars (subscriptions, some shared calendars) and work meetings are refused before a preview, with the reason.

Friday also knows today's and tomorrow's agenda without asking: every voice and chat prompt gets a short `## Calendar` section (all-day events first, then times, titles and locations, a work meeting's status like `(tentative)`, the calendar name like `[Work]` when more than one calendar is in the agenda, and "nothing planned" for an empty day). Today and tomorrow are labelled with their dates, like `Today, Saturday 10 October 2026 (2026-10-10):`, and one line gives the dates of the seven days after tomorrow (`Dates of the coming days: Mon 2026-10-12, …`). That way "what's on Monday?" turns into the right `from`/`to` without Friday asking for the time first. When no calendar is available, the section still says today's date. The iCloud events come from a cache that the `calendar/refresh` job (Settings > Jobs) fills every 5 minutes and right after each change Friday makes, and the work events from the stored copy, so opening a session never waits on iCloud or the intake. The job polls the intake and refreshes iCloud independently: one failing doesn't stop the other, and the job only fails when every configured source failed. "Today" is worked out when the prompt is built, so it rolls over at midnight. When iCloud is unreachable the section keeps the last events and says when they were fetched; before the first successful fetch it says the iCloud calendars are unavailable, so Friday doesn't claim you're free. The same goes for the Work calendar: unavailable before its first copy, and "last updated at …" once the copy is more than 3 hours old (the flow stopped delivering). A source that isn't configured isn't mentioned. It is cut at 2000 characters. Privacy: this puts your schedule in every conversation, including Talk-page sessions, which need no device key; turn "in agenda" off for calendars that shouldn't be there (see the portal page below).

Every change Friday makes is logged with the event's before and after state and where it came from (voice or chat, and the conversation). `calendar_undo` ("undo that", "no, put it back") reverts Friday's most recent change from the last 24 hours without asking; saying it again goes one change further back. Undo is conditional too: when the event was changed on your phone since, it refuses and says how the event is now. The log keeps the newest 500 changes.

The portal page `/m/calendar` shows what Friday sees and what it did. It is not a calendar app: there's no event grid and no editing.

- **Overview**: the connection, one row per source: iCloud (account, connected or the last error, when it was checked) and Work (up to date, out of date or the last poll's error, when the copy was received, how many events and which dates it covers, when the intake was last polled), or which keys are missing; a Refresh button that polls the intake, rediscovers calendars and refetches the agenda; the calendars, each with its colour, an Outlook badge for the Work calendar, a read-only badge where Friday can't write, and three settings: *Friday uses it* (off makes it invisible to every tool and the agenda), *In the agenda*, and *New events go here* (the default; without one, the first used, writable calendar); and the agenda text exactly as it goes into Friday's prompt.
- **Changes**: the change log, newest first, with where each change came from and before -> after, and an Undo button on every change that can still be undone (from the portal there is no 24-hour limit; it still refuses when the event changed since).

Routes, under `/api/modules/calendar/`: `GET status` (`icloud` and `work` per source, and each calendar's `source`), `PUT settings` (`{ calendars: { <id>: { use?, inAgenda? } }, defaultId? }`; 400 for unknown ids or a read-only or unused default), `GET agenda`, `GET changes?limit=` (default 50, max 200), `POST changes/:id/undo` (409 with the reason, and the current version when the event changed), `POST refresh`. None of them returns the password or `INTAKE_KEY`.

Times without an offset are household time, and every time Friday gets back is too. Travel time combines on its own: "when do I need to leave for the dentist?" is a list call plus `get_travel_time` to the event's location.

## SemaphoreUI

`modules/semaphore` lets Friday work with a [SemaphoreUI](https://semaphoreui.com) server: list the templates it can run, start one, and check how a task is doing and what it printed. It talks to Semaphore's REST API (`/api`) with an API token, on voice, chat and for agents.

Setup:

1. In Semaphore, create a user for Friday (for example `friday`) and add it only to the projects Friday should see, with the lowest role that does the job: a role that can run tasks for projects Friday may start things in, a read-only role where it should only look. Friday has no allowlist of its own: what this user may do is exactly what Friday may do.
2. Log in as that user and create an API token in that user's settings (or with `POST /api/user/tokens`). It's shown only once.
3. In Settings > Configuration, set `SEMAPHORE_URL` (the address of the web UI, e.g. `https://semaphore.example.com`; a trailing `/api` is fine) and `SEMAPHORE_API_TOKEN` for `semaphore`, then reload the module once. Changing either later needs no reload: both are read on every call.

Ask things like "what can you run in Semaphore?", "run the nightly backup on the NAS", "did the backup finish?", "how did the last three deploys go?" or "why did task 412 fail?":

- `semaphore_list_templates`: projects and their templates, with each template's app and survey variables.
- `semaphore_task_status`: one task's status as Semaphore reports it (`waiting`, `running`, `success`, `error`, `stopped`, ...), whether it has finished (`success`, `error`, `stopped` and `rejected` count as finished), when it was created, started and ended, and how long it ran or has been running.
- `semaphore_list_tasks`: the latest tasks, newest first (5 by default, at most 20), optionally of one template, with who started them.
- `semaphore_task_output`: a task's log without colour codes: the last 40 lines (up to 200), or only the lines containing some text, such as `fatal` or `PLAY RECAP`. Lines are cut at 500 characters and the answer at 8000, keeping the newest.

A task is named by its number. Without a project, Friday looks in every project the token can see.

Starting a task always takes two steps, so a misheard request never runs a playbook:

- `semaphore_run_task` finds the template (by name or a unique part of it, in any project unless you name one) and checks the options. It starts nothing. It returns a preview and a six-character token that works once, for five minutes, and only for the person who asked. Friday tells you what will run.
- `semaphore_confirm_run` starts exactly what was previewed, after you agree. A token from someone else's preview is refused as unknown.

Both work in chat and on the Talk page, but not on a voice speaker: a speaker acts for the household owner whoever is talking, so Friday can't tell who is asking, and module access can't either. Asking a speaker to start a task gets "start it from chat or the Talk page". Listing, status and output do work on a speaker.

Options: answers to the template's survey (`survey`, checked against its variables: required ones, numbers for `int`, one of the listed values; a variable you don't give gets its default), and for Ansible templates `dryRun` (check mode), `diff` and `limit`, as far as the template allows them. Semaphore applies a task's host limit only when the template allows overriding the limit (otherwise it silently runs on every host), and skips dry run or diff when the template hides them, so Friday refuses those instead and `semaphore_list_templates` shows each template's `options`. Secret survey variables are never passed: a template that needs one without a default has to be started in Semaphore itself. Git branch and extra CLI arguments can't be changed. Every task Friday starts has the message "Started by Friday for <name>", because Semaphore itself records the token's user as the one who started it.

The tools are offered to everyone who may use the module. To let only some people start tasks, open `semaphore` in System > Modules and either choose who may use it at all, or keep it for everyone and restrict `semaphore_run_task`, `semaphore_confirm_run` and `semaphore_start_task` to chosen users (see [Who may use a module](#who-may-use-a-module)). Agents don't get the preview and confirm tools; an approval can come days later, long after a five-minute token. They get `semaphore_start_task` instead, which checks the same things and starts at once. Give it the mode `approve` in the agent's tools: the parked action is the preview, and approving it starts the task, with the message "Started by a Friday agent for <name>". With mode `auto` the agent starts tasks without asking.

The module is `failed` until both are set; turn it off under System > Modules if you don't want it. The token is sent only as a bearer header to `SEMAPHORE_URL`, redirects are never followed, and it never appears in logs or tool results. Task times are given in `FRIDAY_TIMEZONE`.

## Voice devices

Voice satellites (the Voice PE and the reSpeaker XVF3800 below) are onboarded by trust on first use, under **Settings > Voice devices**:

1. **Flash the device.** On its first start it generates its own key, keeps it in flash (it survives power cuts, OTA updates and reflashes) and logs its fingerprint, for example `3f9a-c21e`. The Voice PE also shows it as the *Friday key fingerprint* sensor in Home Assistant.
2. **Let it connect.** Right after joining Wi-Fi the device opens its control connection (`/ws/device`, see [Timers and alerts](#timers-and-alerts)); waking it does the same for a session. Friday doesn't know the device yet: it closes the connection with `4403 pending approval` (after a wake word the LED ring shows the pending pattern), and the device appears under *Pending* with its id and fingerprint.
3. **Accept it.** Check that the fingerprint matches, then give it a label, its Home Assistant area (the area name or one of its aliases) and optional notes for Friday. From the next wake on it works, and within a minute it shows as online.

What Friday does with it: a voice session from a device ends its system prompt with a short block naming the device and, when it has an area, telling Friday that requests naming no room, area or floor ("turn on the lights") apply to that area. The Home Assistant MCP server's tools take that area. Notes ("next to the TV", "the kids use this one") go in as written. Edits apply to the device's next session.

- **Replace key.** A factory-reset device comes back with a new key. It is rejected as pending and its row is marked; *Replace key* (showing old and new fingerprints) keeps its label, area and notes. The old key stops working at once. If the device connects with its old key in the meantime, it still has that key, so the replacement is dropped.
- **Status.** The dot shows *in a session* (a conversation is open), *online* (its control connection is open, so Friday can ring it), *offline*, or *revoked*. A device that stays offline while idle runs firmware without the control connection and can't ring timers.
- **Revoke and delete.** *Revoke* closes the device's open session and control connection, and rejects it from then on, whatever key it presents, without listing it as pending. *Delete* forgets it and cancels its timers; its next attempt shows up as pending again. Conversations keep the device id.
- **Pending list.** One row per id, updated on each attempt (a different key starts the row's count and first-seen time over); rows go after 24 hours without an attempt, and at most 20 are kept. *Ignore* removes one until the device tries again.
- **API.** `GET /api/devices` (`{ devices, pending }`, each device with `online` and `connected`, never a key or hash), `POST /api/devices/pending/:id/accept` (`{ fingerprint, label?, area?, notes? }`), `DELETE /api/devices/pending/:id`, `PUT /api/devices/:id` (`{ label?, area?, notes? }`; label 1-80, area up to 80, notes up to 1000 characters), `POST /api/devices/:id/replace-key` (`{ fingerprint }`), `POST /api/devices/:id/revoke`, `DELETE /api/devices/:id`. Accept and replace answer 409 when the fingerprint no longer matches the key the device presents.

Keys are stored as SHA-256 hashes; the fingerprint is the first 8 hex characters of that hash, computed the same way on the device. Like the rest of the portal there is no login, so this relies on Friday being reachable only from a trusted network.

## Timers and alerts

"Set a timer for five minutes for the eggs" on a voice device sets a timer, and "wake me tomorrow at half past seven" sets an alarm; the conversation ends as usual and no Gemini session stays open while it waits. An alarm takes the time of day as you said it: Friday works out the day and the moment in `FRIDAY_TIMEZONE` (summer and winter time included), so the model never counts seconds. Every tool result says when the alert is due in words ("morgen, woensdag 14 oktober, om 07:30"), and Friday is told to repeat exactly that. "No, make it eight" moves the alarm instead of setting a second one, and "so you'll wake me at eight?" makes Friday check the alarms before answering. When an alert is due, Friday starts talking on its own:

1. **Ring.** Friday sends `ring` over the device's control connection (`/ws/device`). The device opens an alert session (`/ws/audio?device=<id>&alert=<id>`), as if its wake word had been spoken.
2. **Announce.** The session opens with a short tone, then Friday says what went off ("your eggs timer is done"), in the language you set it in, and listens. Answer anything ("thanks", "stop", "I'm up") and the alert is done; "give me five more minutes" snoozes it. Friday can't end the session before you've reacted.
3. **Ring again.** If nobody answers, the session closes with `ended: no answer` and Friday rings again after `FRIDAY_ALERT_RING_INTERVAL_MS` (default 60000). A timer rings up to `FRIDAY_ALERT_RINGS` times (default 5) and then counts as *missed*. An alarm has no ring limit: it keeps ringing until you answer, for up to `FRIDAY_ALARM_RING_MINUTES` (default 30) after its due time, and only then counts as *missed*.
4. **Fallback tone.** When the alert session can't open (Gemini unreachable, a bad key) or the device is muted, the device rings with its own tone until you press its button (the Mute button on the reSpeaker, which then leaves mute as it was), and gives up after five minutes. For an alarm that's one more unanswered ring: Friday rings it again a minute later while its 30 minutes last.

An alert rings on the device it was set on. Several alerts due at once are announced together. If the device is in a conversation, the ring waits until it ends; if it is offline (or Friday was down), it rings as soon as it can, but no ring of a timer starts later than `FRIDAY_ALERT_GRACE_MS` (default 600000) after the due time, nor of an alarm later than `FRIDAY_ALARM_RING_MINUTES`, and an alert that couldn't ring by then is *missed*. Alerts are stored in `friday.db`, so they survive a restart.

- **Tools** (voice only, owned by core; every alert in a result has `when`):
  - `set_timer` (`seconds` 1-86400, `label`, `language` `nl`/`en`), for a length of time.
  - `set_alarm` (`time` `HH:MM`, optional `date` `YYYY-MM-DD` up to 7 days ahead, `label`, `language`), for a time of day: the next time the clock shows it, or that day. A time skipped by summer time is refused; one that occurs twice means the first. The result lists the device's other alarms, and setting the same alarm twice returns the one already set.
  - `list_alerts`: every device's timers and alarms with `when` and the seconds left.
  - `change_alert`: moves one alert, an alarm to a new `time`/`date` or a timer to new `seconds` from now, keeping its id and label (not while it rings).
  - `cancel_alert`: cancels one alert.
  - `snooze_alert` (1-60 minutes, only in the session that announces it).

  `change_alert` and `cancel_alert` pick the alert by `id`, or by `label`, `due` (its due time, e.g. `08:30`) and `kind` together, and without any of those only from the device you're talking to; `change_alert` won't move an alarm onto another alarm's time on the same device. When they can't tell which, they change nothing and list the alerts. Timers and alarms need a voice device with current firmware: on the Talk page, in chat or on a device without a control connection `set_timer` and `set_alarm` explain why they can't.
- **Settings > Alerts** lists running timers and alarms with the time left and a *Cancel* action, and finished ones with their outcome; missed alerts stand out.
- **API.** `GET /api/alerts` (`{ alerts }`: active first, then finished newest first, each with `id`, `kind`, `label`, `dueAt`, `target` `{ kind, id, label }`, `state`, `createdAt`, `finishedAt`, `rings`), `DELETE /api/alerts/:id` (cancel: 204, 404 unknown, 409 already finished).
- **Firmware.** Ringing needs the current `friday_client` on the device (see the device sections below). Older firmware keeps working for conversations; the device just shows as offline and can't have timers or alarms.

Repeating alarms (a weekday wake-up with a morning briefing) and phone notifications for alerts set without a device are planned, not built.

## Voice Preview Edition (ESP32)

`esphome/friday-voice-pe.yaml` turns a Home Assistant Voice Preview Edition into a press-to-talk Friday client. It is a thin fork of the official firmware: XMOS echo cancellation, I2S audio, DAC, LEDs, button, dial and mute switch stay as upstream; the Home Assistant voice pipeline, wake word and media player are removed and replaced by the `friday_client` component in `esphome/components/`, which speaks the `/ws/audio` protocol directly.

Prerequisites: ESPHome 2026.9 or newer on your machine (`brew install esphome` or `pip install esphome`), the Voice PE on the same LAN as the Friday server, and a USB-C cable for the first flash.

```sh
cd esphome
cp secrets.yaml.example secrets.yaml      # Wi-Fi, API key (openssl rand -base64 32), OTA password
$EDITOR friday-voice-pe.yaml              # check friday_url under substitutions (wss://friday.thewhite.nl/ws/audio)
esphome run friday-voice-pe.yaml          # first time over USB; afterwards it offers OTA
esphome logs friday-voice-pe.yaml         # tail the device log
```

Then onboard it (see [Voice devices](#voice-devices)): on first boot the device generates its key and logs `device friday-voice, key fingerprint xxxx-xxxx`, also shown as the **Friday key fingerprint** sensor in Home Assistant. Once on Wi-Fi it opens its control connection, so it appears under Settings > Voice devices > Pending right away (saying "hey friday" does the same, and the ring then pulses amber). Accept it with the same fingerprint, its Home Assistant area and any notes, and wake it again. The key stays in flash across power cuts, OTA updates and reflashes; only **Factory Reset** makes a new one, after which you *Replace key* in the portal.

The device id is the node name (`friday-voice`); set `device_id:` on `friday_client` to override it. Either way it must be 1 to 63 lowercase letters, digits and hyphens, the format Friday accepts; `esphome config` refuses any other. It connects over `wss://` and checks the server certificate against the bundled public CAs (Let's Encrypt included). For a local `pnpm dev` server set `friday_url` to `ws://<LAN IP>:8080/ws/audio`; that sends the key unencrypted, so only do it on a trusted network.

Usage: say **"hey friday"** (or press the top button) to start talking. A short chime confirms the wake word was heard. Friday ends the session itself after handling a request or when you say goodbye; the LEDs go off once its last words have played. While Friday is talking you can talk over it, or say "stop" and Friday ends the session; the button also stops it. The dial sets the speaker volume.

Timers (see [Timers and alerts](#timers-and-alerts)): while on Wi-Fi the device keeps a control connection to Friday, shown as the **Friday online** sensor in Home Assistant. When a timer set on it is due, Friday rings it: the device starts a session by itself, plays a tone and Friday's announcement, and listens for your answer; pressing the button during it also counts as an answer. When that session can't open (Friday or Gemini unreachable) or the microphone is muted (side switch or Mute in Home Assistant), the device rings with its own chime and the whole ring blinks warm white; press the button to stop it. It gives up after `ring_limit` (default 5 minutes). The control connection's url is `friday_url` with `/ws/audio` replaced by `/ws/device`; set `control_url:` on `friday_client` when your setup differs.

Wake word detection runs on the device with ESPHome's `micro_wake_word`; the microphone is always on for that purpose, but no audio leaves the device until the wake word fires. The "hey friday" model is a community model from [Custom_V2_MicroWakeWords](https://github.com/JohnnyPrimus/Custom_V2_MicroWakeWords) (Apache-2.0), pinned to a commit in the YAML. To use another phrase, change the `model:` line under `micro_wake_word` to an official name such as `hey_jarvis` or `okay_nabu`, or to another model URL, and reflash.

| LED ring | Meaning |
|---|---|
| Off (or your LED Ring colour) | Idle |
| Warm white twinkle | No Wi-Fi |
| Slow spin | Connecting to Friday |
| Fast spin | Listening |
| Reverse spin | Friday is speaking |
| Amber pulse | Friday has not accepted this device yet (pending); clears after 2 s |
| Warm white blinking | A timer rings on the device's own chime; the button stops it |
| Red pulse | Error (server unreachable, connection lost, device revoked, or pressed while muted); clears after 2 s |
| Two red dots | Microphone muted |
| Red every third LED | XMOS voice kit failed to start |

Troubleshooting:

- **Red pulse right after pressing**: the device cannot reach `friday_url`, its certificate check failed, or Friday rejected it. The device log says which (`connection error`, or `unauthorized` for a revoked device or one without a key). Check `friday_url` and that the server is running. The server log prints `[friday-voice] session open` on success and `rejected: <code> <reason>` otherwise.
- **Amber pulse after waking it**: Friday has not accepted this device, or it presented a different key than the one accepted (after a factory reset). Accept it, or use *Replace key*, under Settings > Voice devices.
- **Red pulse while muted**: the side switch is on, or Mute is on in Home Assistant.
- **Choppy or late speech**: raise `buffer_duration` on the `friday_speaker` resampler (default 2000ms) at the cost of a little more delay before Friday starts talking.
- **Friday reacts to its own voice**: all playback must go through `friday_speaker`; anything bypassing the mixer defeats the XMOS echo cancellation.
- **Wake word misses or false triggers**: adjust `probability_cutoff` for `hey_friday` under `micro_wake_word` (lower is more sensitive), or try `channels: 0` for the engine's microphone. If the community model is not good enough, switch to `hey_jarvis`.
- **Friday interrupts itself during long replies**: it is hearing its own echo. Keep the client on microphone `channels: 1` (no automatic gain control) and leave `barge_in_delay` at 1500ms or raise it; on the server, `FRIDAY_VAD_START_SENSITIVITY=LOW` and `FRIDAY_VAD_PREFIX_MS=200` are the defaults. Set `FRIDAY_LOG_TRANSCRIPTS=1` to see what Gemini hears.
- **Session drops after Wi-Fi hiccups**: expected for now. The device shows the error pattern and returns to idle; the server cleans up via its ping timeout.
- **Friday online stays off, or the portal shows the device offline**: the control connection can't reach Friday. The log says why (`control connection lost, reconnecting in N s`, or a close code); it retries from 1 s up to once a minute. Timers can't be set on the device meanwhile.

The component accepts `connect_timeout`, `drain_timeout`, `error_hold`, `send_chunk` (20ms to 1s, default 100ms), `barge_in_delay` (default 1500ms), `control_url` and `ring_limit` (10s to 60min, default 5min) if you want to tune it. The device stays a normal ESPHome device in Home Assistant for OTA, logs, the Mute switch and the LED Ring light.

## reSpeaker XVF3800 (ESP32)

`esphome/friday-respeaker.yaml` turns a Seeed reSpeaker XVF3800 4-mic array with its XIAO ESP32-S3 into a wake-word Friday satellite, with the same `friday_client`, onboarding and LED patterns as the Voice PE. The XVF3800 does the echo cancellation, noise suppression, the Mute button and the speaker codec. The ESP32 controls it over I2C (`esphome/components/xvf3800/`) and low-pass filters its 48 kHz audio down to the 16 kHz Friday and the wake word need (`esphome/components/decimating/`). Both components have host tests: `esphome/test/run.sh` (plain C++17, not part of `pnpm test`).

The board has two USB-C ports. The **XIAO's** (on the ESP32 module) powers the whole board and is the one for flashing the ESP32 and reading logs. The **XVF3800's** is only needed for the one-time XVF3800 flash below.

**One-time XVF3800 flash.** The firmware needs the XVF3800's I2S master image 1.0.9 (48 kHz). Boards ship with the USB image, which doesn't answer on I2C. Flash it once with `dfu-util` (`brew install dfu-util`):

```sh
curl -LO https://github.com/respeaker/reSpeaker_XVF3800_USB_4MIC_ARRAY/raw/master/xmos_firmwares/i2s/respeaker_xvf3800_i2s_master_v1.0.9_48k.bin
md5 respeaker_xvf3800_i2s_master_v1.0.9_48k.bin     # must be b62766ccf8fbbaf924d0d13beace495b
# Safe mode: hold Mute while plugging the cable into the XVF3800's USB port, then
dfu-util -l                                           # lists the XVF3800
dfu-util -R -e -a 1 -D respeaker_xvf3800_i2s_master_v1.0.9_48k.bin
```

The image stays on the XVF3800 across power cuts and ESP32 reflashes. To go back to Seeed's USB firmware, flash an image from `xmos_firmwares/usb/` in the same repo (for example `respeaker_xvf3800_usb_dfu_firmware_v2.1.1.bin`) the same way.

**Flash the ESP32 and onboard it** over the XIAO's USB-C:

```sh
cd esphome
cp secrets.yaml.example secrets.yaml      # once; the same keys as the Voice PE
$EDITOR friday-respeaker.yaml             # check friday_url under substitutions
esphome run friday-respeaker.yaml         # first time over USB; afterwards it offers OTA
esphome logs friday-respeaker.yaml        # tail the device log
```

Onboarding is as for the Voice PE (see [Voice devices](#voice-devices)). The device id is `friday-respeaker`, and the fingerprint is in the log and in the **Friday key fingerprint** sensor. The **XVF3800 status** sensor shows `1.0.9` when all is well. If it shows `unsupported firmware x.y.z (needs 1.0.9)` or `not responding on I2C`, the wake word does nothing and the log says the same: flash the XVF3800 as above.

Usage:

- **Talking.** Say **"hey jarvis"**. A chime confirms it, and Friday ends the session itself as on the Voice PE. The board uses ESPHome's official `hey_jarvis` model because the community "hey friday" model missed most attempts on it; to change the phrase, swap the `model:` line under `micro_wake_word` (for example `okay_nabu`). Sessions start by wake word only; no button starts or stops one.
- **Mute.** The **Mute** button cuts the microphones in hardware and lights the red LED, and pressing it again unmutes. The **Mute** switch in Home Assistant does the same. While muted, the wake word does nothing. Mute survives restarts and power cuts.
- **Volume.** The **Volume** number in Home Assistant (0 to 100 %, default 60 %) sets the speaker volume and survives restarts.
- **Timers.** As on the Voice PE: Friday rings the device over its control connection (the **Friday online** sensor), and you answer by voice. When it rings on its own chime (Friday unreachable, or muted), press the **Mute** button to stop it; the press doesn't change mute, so a muted device stays muted.

The LED ring shows the same patterns as the Voice PE table above, warm white blinking for a timer ringing on the chime included, except the muted and voice-kit rows: the red LED shows mute, and when the XVF3800 isn't ready the ring stays dark.

Troubleshooting:

- **Wake word does nothing and the ring stays dark**: look at the XVF3800 status sensor or the log (above).
- **Friday mishears you from a distance**: the XVF3800's AGC (`agc: true` under `xvf3800`) is what lifts far speech; keep it on. Don't add `gain_factor`, because near speech already reaches full scale. Leave the wake word's `gain_factor` at 1 too: the XVF3800's audio is already loud, and more gain clips it. If the wake word misses or triggers on its own, tune `probability_cutoff` under its model.
- **Friday interrupts itself**: keep all playback on `friday_speaker` (the XVF3800 uses it as its echo reference) and raise `barge_in_delay`. If that isn't enough, try `agc: false` at the cost of far-field understanding.

## MCP servers

Add MCP servers under **Settings > Configuration > MCP servers**. They are stored in `friday.db` and changes apply right away: saving a server reconnects just that server and shows whether it loaded, with the error when it didn't. Voice sessions that are already open keep their tools; the next session sees the change.

- **Transport**: streamable HTTP only (a `url` plus headers). Friday does not start MCP server processes; run a stdio-only server behind an HTTP bridge and add it by URL.
- **Tokens**: mark a header as *secret* (for example `Authorization: Bearer …` for Home Assistant). Secret values are encrypted with `FRIDAY_MASTER_KEY`, never shown again, and kept when you leave them blank while editing. Without a master key only plain values can be saved.
- **Tools** are registered as `<prefix>__<tool>` (the prefix defaults to the server name; owner `mcp:<server>` in `/api/modules`). Use the include and exclude lists to trim large servers, and scheduling to control how Gemini surfaces results.
- **Channels**: a server's tools are offered in voice, chat and to agents. Untick voice and chat to make a server agent-only, for example a GitHub server with its own narrow token that you don't want reachable by voice. If you roll back to an image without agents, such a server shows up in voice and chat again, so disable it first.
- **API**: `GET/POST /api/mcp/servers`, `PUT/DELETE /api/mcp/servers/:name`, `POST /api/mcp/servers/:name/reconnect`. Secret values are never returned.

The portal has no login, so keep it on a trusted network: anyone who can reach it can add or change servers. Friday refuses API writes from other origins, so a web page you visit cannot do that through your browser.

`mcp.json` and `FRIDAY_MCP_CONFIG` are no longer read. When upgrading, re-enter each HTTP server from the old file in the portal, then delete the file (and, in k8s, the `friday-mcp` secret).

Keep the total tool count modest: Gemini reads every declaration and caps at 512.

## Transport

`WS /ws/audio` carries raw PCM both ways; see the protocol in `packages/core/src/transports/ws.ts`. The web UI and the Voice PE client speak the same protocol. Transports wrap `GeminiSession` (`packages/core/src/session.ts`), so tools and prompt behaviour are shared. A WebRTC transport can be added alongside it later.

- A voice device appends `?device=<id>` and sends its key as `Authorization: Bearer <key>` (never in the URL). Friday checks it before any Gemini session opens and closes a rejected connection at once: `4400 bad device` (malformed id or key), `4401 unauthorized` (no key, or the device is revoked), `4403 pending approval` (an unknown id or a different key, listed in the portal to accept; see [Voice devices](#voice-devices)), or `1011 internal error` when the device check itself fails. An accepted device is logged with the session, recorded as the device of its conversation (see [Conversations](#conversations)) and gets its room in the prompt. Without `?device=` it is the portal's Talk page: no key, but the upgrade needs a logged-in user's session (401 otherwise) and an `Origin` of this host (403 otherwise), and disabling the user closes it with `4401`. Unknown query parameters are ignored.
- A device connection receives only audio and the control events `interrupted`, `turn_complete` and `closed`. The transcripts and tool activity (`user_text`, `bot_text`, `tool_call`, `tool_result`) go only to the browser, which shows them; a large tool result could otherwise exhaust a device's memory. The conversation record is the same either way.
- A device answering a ring adds `&alert=<id>`; when that alert isn't ringing on the device anymore, the socket is closed with `4410 alert gone` before any Gemini session.
- `WS /ws/device?device=<id>` is a device's control connection, authenticated exactly like a device's `/ws/audio` connection: JSON only, no audio and no Gemini session. Friday sends `{"type":"ring","data":{"alert":"<id>"}}` and `{"type":"stop","data":{"alert":"<id>"}}`; the device reports `{"type":"ringing_locally"|"acknowledged"|"unanswered","alert":"<id>"}`. A newer connection of the same device closes the older one with `4409 replaced`. See `packages/core/src/transports/device-ws.ts`.
- Binary frames may be any size; batching 100 ms (3200 bytes) per frame is fine for microcontrollers.
- The server pings every `FRIDAY_WS_PING_MS` (default 20000) and drops connections that stop answering, which also closes the Gemini session. Set to `0` to disable.

Run `pnpm test` for the transport tests.

## Deploy

Every push to `main` builds `registry.thewhite.nl/friday/friday:<sha>` on the homelab runner and rolls it out to the `friday` namespace (`.github/workflows/deploy.yml`, manifest in `deploy/k8s.yaml`). Portal at `https://friday.thewhite.nl`; the Voice PE connects to `wss://friday.thewhite.nl/ws/audio` on the same TLS host (there is no plain-HTTP route). One-time bootstrap (namespace, secrets, registry user, and the Authentik provider for the login) is in `infra/README.md`.
