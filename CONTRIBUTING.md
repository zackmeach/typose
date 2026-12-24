# Contributing

See [`README.md`](README.md) to build Typose.

## Checks

Run these from the repository root after building the native addon.

```powershell
npm run lint
npm run check
cargo test --locked --manifest-path core/Cargo.toml
```

Green CI on Windows, Linux and macOS is the merge bar. You do not need to run the full e2e suite locally.

## Flaky tests

Under CI a test that fails and then passes on retry still fails its job. If a job is red only for flaky tests, each seen for the first time on that system, re-run the job and note the test and the run in the PR. If a test is flaky in two runs on one system, or fails its try and its retry in one run, add an entry to [`e2e/quarantine.ts`](e2e/quarantine.ts) that expires within 30 days, or fix the test.

A blank launch on Linux counts against the launch, not against the test it landed on. It is one when the failed try's evidence shows both: in `<pid>-lifecycle.jsonl`, that pid's `did-finish-load` less than 150 ms after its `ready`; and in `failure-N.png`, nothing drawn, a flat fill with no title bar or menu bar. Re-run the job, and note the test, the run and both readings in the PR and on [issue #107](https://github.com/zackmeach/typose/issues/107). Whether it took the try, the retry or both, it is not a sighting of that test. The job's other failures count as usual, and the re-run still has to pass.

A macOS job that no hosted runner picked up within 60 minutes, and whose re-run also went unpicked for 60 minutes, may be merged past; note both run ids on the PR. A macOS job that ran and failed never qualifies, however long it waited.

## Tests that need a quiet machine

CI does not fully run these. Run them locally before you tag a release.

- `e2e/perf/`: never run in CI.

  ```powershell
  npm run perf
  ```

- `e2e/rendered-memory.e2e.ts`: CI runs it on Linux only.

  ```powershell
  npm run e2e -- rendered-memory.e2e
  ```

- The heap-rise assertions in `app/core-host/saved-locations.hooks.test.ts` (during the churn, and after it for a peak of one), and the count of one running index job in the debug-stats test of `app/core-host/napi.hooks.test.ts`: all are skipped under CI.

  ```powershell
  npm run test:hooks
  ```

- The 250 ms renderer-task and page-timer bounds in `e2e/markdown-extras.e2e.ts`'s math-bombs test: CI on macOS and Windows skips them (`quiet` in `e2e/app.ts`) and runs the rest of the test. CI on Windows also skips its 1 s round-trip bound.

  ```powershell
  npm run e2e -- markdown-extras.e2e -g "math bombs"
  ```

- The 250 ms page-timer bound in `e2e/markdown-extras.e2e.ts`'s dense-highlighting test: CI on macOS skips it and runs the rest of the test. CI on Windows skips its 1 s round-trip bound.

  ```powershell
  npm run e2e -- markdown-extras.e2e -g "dense highlighting"
  ```

- The 50 ms release bounds in `e2e/close.e2e.ts`'s two 10 GiB tests: CI on macOS skips them and runs the rest of each test.

  ```powershell
  npm run e2e -- close.e2e -g "on 10 GiB"
  ```

- The three font-loading checks in `e2e/reader-fidelity.e2e.ts`'s font-delay tests (fonts still loading, and no reader mounted, once the file is indexed; and fonts ready, not fallback, after the 1,000 ms delay): CI on macOS and Windows skips them and runs the rest of each test.

  ```powershell
  npm run e2e -- reader-fidelity.e2e -g "font delay"
  ```

- The 15 s close bound in `e2e/app.ts` and `e2e/packaged.ts`: CI on macOS and Windows records a close that logged `quit` with code 0, had no descendant process listed but its crash handler, and then ended by itself with code 0 within 45 s of the diagnostic, as a `slow close` annotation, not a failure (`settleLinger` in `e2e/linger.ts`). The known cause is outside the app: a process can't end while one of its threads is ready to run and gets no turn, and a busy machine gives Chromium's background-priority threads none for seconds (issue 115). A close that was killed, crashed (an exit by signal or with a non-zero code), had another descendant process listed or a process list that failed, logged no clean quit or waited for the debugger still fails there, and every close fails on Linux or off CI.

## New e2e tests

A new e2e test must pass on Windows, Linux and macOS. Use `ControlOrMeta+` for shortcuts, not `Control+`. Guard a capability that works on Windows only, such as folder browsing, local links and local images, by platform.

## Fixtures

Fixtures must be synthetic. Never commit a real document or a real transcript.

## Transcript adapters

An adapter turns one JSONL schema's records into Transcript's turns. There are three: `claude-code-v1`, `openai-chat-v1` (with its `openai-dataset-v1` mode) and `codex-v1`. Each is a few branches in shared code, not a module of its own.

- **Recognising a record.** In the first 200 parsed records, `Index::record` (`core/typose-core/src/jsonl.rs:289`) counts those whose own fields match each schema; a Codex record counts only with a payload type `codex` makes turns from (`CODEX_ITEMS`, `jsonl.rs`). `detected_schema` (`jsonl.rs:369`) names the first schema that 3 of them match, in the order Claude Code, OpenAI, Codex. A new schema goes last, so it never takes a file another one detects. A file with no schema in its first 200 records stays in Rows (`transcript.rs:893`). The names are also listed in `core/typose-node/src/structured.rs:271`, `structured_transcript.rs:28` and `:180`, `app/core-host/structured-validation.ts:68` and `app/shared/protocol.ts:110`.
- **Its entry and turns.** `Graph::prepare` (`core/typose-core/src/transcript.rs:243`) makes each record an `Entry` (`:79`). A record of a schema sets `entry.schema` and adds its `Turn`s (`:70`): a role, its content as a `SourceRef`, and its `ToolCall`s (`:55`) and `ToolResult`s (`:63`), each with its id. `turn` (`:1078`) reads a Claude Code or OpenAI message, and `codex` (`:1212`) a Codex item. A record that is no turn stays an `"event"`, shown in place behind "Show N session events". The lens renders a turn's content blocks by their `type` (`app/renderer/lenses/transcript-view.ts:610`).
- **Links.** `match_tools` (`transcript.rs:555`) links each result to the latest earlier call with its id, among the detected schema's entries (`same_schema`, `:1072`). A turn of results only, all linked, shows under its calls (`turn_items`, `:542`); an unmatched result is a turn of its own. `build` (`:472`) orders Claude Code by its `parentUuid` graph and every other schema in line order (`openai`, `:602`).
- **Memory.** All the graph keeps is charged to the ledger at its real size. Add each call and result with `push` (`:980`), which reserves its strings and its slot first. Reserve any other string, such as a role, in `held` as it's made, and `fit` (`:1027`) each vector to its length. `heap` (`:972`) and `turn_heap` (`:958`) then charge the entry what it holds, and `finish_temp` (`:1049`) covers `finish`'s temporaries. A new field that holds memory goes into `heap` or `turn_heap`. A refusal turns the graph off, and Rows remains. The caps `MAX_ENTRIES`, `MAX_CALLS` and `MAX_RESULTS` (`:24`) apply, and a new limit states itself in the UI.
- **Fixtures** are synthetic: field names from the format, values invented.
- **Tests**, beside the others in `transcript.rs`: detection, with no other schema claiming its file and it claiming none of theirs; a session with each kind of turn, a linked call and an unmatched one, and its other records as events; a cut-off last record; the exact charge (`the_charge_is_what_the_graph_holds`); live tail (`a_transcript_followed_after_any_cut_is_the_whole_files_build` in `jsonl.rs`); and a session in `core/typose-core/tests/ledger.rs`, which checks that live memory never exceeds what is reserved, that the ledger is back to its baseline once the document closes, and that a refused graph leaves Rows.

## Review

These changes get a deeper review than others:

- File-access capabilities.
- The hand-off and external-URL checks.
- The network guard and the CSP.
- IPC.
- The sanitizer.

## Releases

Follow [`docs/release-checklist.md`](docs/release-checklist.md).
