# Local Pi request compatibility

Local behavior lives in `packages/pi/src/request-compat.ts`. Its only hook in
upstream code is the import and call at the start of `buildGeminiRequest()` in
`packages/pi/src/convert.ts`. Regression tests live in
`packages/pi/src/request-compat.test.ts`; upstream test files stay unchanged.

## Behavior

- Replace nonempty structured `preamble` sections with a neutral coding-assistant
  introduction and omit structured `docs` sections. These sections can trigger
  Antigravity HTTP 429 refusals. Put custom instructions that must remain in
  other sections. Empty or deleted preambles remain empty or deleted.
- Preserve opaque prompts, other sections, tool declarations, and history text
  at the compatibility boundary. The shared engine still applies its standard
  identity and wire transformations afterward.
- Normalize tool-call and tool-result IDs together: replace characters outside
  `[a-zA-Z0-9_-]` with `_` and truncate to 64 characters. This supports histories
  from providers whose IDs Claude rejects. Upstream conversion still controls
  whether older Gemini models receive IDs.
- Leave schema conversion to upstream's shared engine, including Claude union
  flattening and empty-object placeholders. Do not duplicate it in the adapter.

## Rebasing

Keep upstream implementations and upstream tests intact. Preserve the import
and `preparePiContext(context)` call when updating `convert.ts`. If upstream
changes its context types or ingress boundary, adapt the local helper and tests
rather than copying an older converter back into place. Conflicts remain
possible if upstream edits the same hook location.

After rebasing:

```sh
bun run --cwd packages/core build
bun run --cwd packages/pi typecheck
cd packages/pi
bun test --isolate src/convert.test.ts src/stream.test.ts src/request-compat.test.ts
```
