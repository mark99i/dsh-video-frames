# Changelog

## 0.6.0

- Checked for DSH 0.2.2-rc.5 and 0.3.0-rc.2: the upgrade-guide surfaces the plugin uses (tool
  registration and the `output` contract, `subprocess`, `fs`, `attachments`,
  `llm.resolveModelInfo`, `workingDirectory.ensure`, the `tool.call.toolview` slot and its
  props, the shared `react`/`react-dom` module table, locale registration, and all 14 theme
  tokens) are unchanged between those releases. No DSH version is required or excluded:
  `engines.dsh` is `*`.
- Dependencies are version ranges, not pins: `@deepseek-ai/schemastery` `^3.20.0` (moved from
  3.19.0 to the version the 0.3.0 line ships) and `ffmpeg-static` `^5.3.0`; the pnpm build
  allowance names the package without a version.
- Checked: 78/78 tests against the 0.2.2-rc.5 and 0.3.0-rc.2 runtime package sets; a
  0.3.0-rc.2 web profile booted with the plugin, listed its client bundle in the boot graph,
  and served it; a runtime probe registered and executed `video_frames`; the running
  0.2.2-rc.5 profile reloaded the plugin and executed `video_frames`.

## 0.5.2

- The tool description now tells the model to prefer this tool over hand-built ffmpeg/OCR/shell
  pipelines: exact sample labels, image-budget-aware sampling, and named files in one call.

## 0.5.1

- When `max_frames` exceeds the effective budget, the result now carries a notice naming the
  reduction: an image-bearing call points at `send_images=false` + `save_to`, and a file-only
  call points at `maxSavedFrames`.

## 0.5.0

- `max_frames` is no longer capped at 20 when `send_images=false`: file-only results decode in
  batches of 20 and write every frame straight to `save_to`, up to the new `maxSavedFrames`
  config (default 120, max 300). A 120-frame list costs one call instead of six, and no
  image budget is involved.
- Image-bearing calls keep the 20-frame attachment cap and clamp a larger request to
  `maxFrames`.
- A long frame listing in the result envelope is bounded (first 12, last 6) and notes that
  every saved file name carries its timestamp.
- A file-only call no longer requires an image-capable model: with `send_images=false` nothing
  image-bearing reaches the route, so a text-only model can still cut frames to files.
- Fix: a contact sheet's tile timeline was taken from the single output image instead of the
  sampled inputs, so multi-tile sheets reported one tile.

## 0.4.5

- The chat card summary now names the call's own window between the frame count and the file
  duration (`12 frames · 00:00.0–00:32.0 of 00:54.7 · 854×480`), and a cropped frame shows its
  timestamp instead of the file duration. Whole-range calls keep the plain duration (the Host's own `remainingSec` decides coverage).
- Presentation metadata carries `intervalSec` so the card can resolve the covered span.

## 0.4.4

- The zoom ceiling rises from 8x to 12x; the 2048 px output-width cap still bounds the result.

## 0.4.3

- A one-frame result reads "1 JPEG frame" instead of "1 JPEG frames".

## 0.4.2

- Every result now reports the file size (`bytes`) and container bitrate (`bitrateKbps`)
  parsed from the probe that already runs, so a model no longer needs a separate `ffprobe`
  call just to learn how big or how compressed the video is.
- The tool description gains one sentence telling the model to save frames with `save_to`
  and run OCR over the files for bulk text instead of reading dozens of images.

## 0.4.1

- The model-facing tool description is compressed from 1965 to ~1.4k characters (~30% fewer
  prompt tokens per request) while keeping every rule: what the tool answers, the parameter
  route, the 0.5-10 s window and continuation, `start`/`end` versus `mode="sheet"`, the
  overview-then-details strategy, `max_frames<=8`, the image-budget caveat, and the
  `save_to`/`send_images`/`time`+`crop`+`zoom` workflow.

## 0.4.0

- `save_to: <dir inside the workspace>` writes every returned frame as an ordinary writable
  JPEG (mode 0644) named after its media timestamp (`frame_012_t05.4.jpg`,
  `contact_sheet_16tiles_000.0-030.0.jpg`) and lists the absolute paths in the result. It
  removes the previous workaround of copying immutable `~/.dsh/attachments/v1/objects/…`
  files by hand.
- `send_images: false` (requires `save_to`) writes frames to files without attaching any
  image to the model request, so cutting a video into files costs no image tokens.
- `time: <seconds>` renders exactly one frame; `crop: "x,y,width,height"` (source pixels)
  and `zoom` read fine print from the original frame instead of the downscaled preview.
  Crop bounds, zoom ceiling (8x), argument pairing, `time` bounds, and the workspace-only
  `save_to` scope are validated with actionable refusals.
- Saved files never overwrite each other: a repeated target name gains a `-2`, `-3` suffix.
- The result envelope lists saved files, marks omitted images, and the tool description now
  documents the overview-then-details strategy, the image-budget caveat, and the
  files/crop workflow.
- The chat card appends the saved-file count to its coverage line, and a cropped single frame reads as a point sample instead of a one-frame range.

## 0.3.6

- The file name is plain text again (no link affordance); it stays the basename of the
  path the model called, so an attached video keeps its real stored file name.
- The hover chevron is drawn at 10px (scaled by the font-size axis) instead of matching
  the 14px idle glyph, so the swap reads lighter.

## 0.3.5

- The leading slot now mirrors a Host tool row: an idle tool glyph (film + play) that
  fades into the disclosure chevron on hover or keyboard focus, with the chevron rotated
  while the card is open.
- The file name is no longer bold and becomes a file link (host dotted-underline
  affordance) that opens the video through the chat's `openFile` when the path is inside
  the session workspace; a click never toggles the card. Attachment paths outside the
  workspace stay plain text.
- A result recorded before the Host persisted presentation facts (or by an older build
  that sent only `{ path }`) now summarizes itself from its own envelope line
  (`10 frames · 00:10.0 · 1036×1280`) and keeps a coverage line instead of the bare
  "Done"; the model-facing continuation instruction is cut at the em dash.

## 0.3.4

- The action label ("Watch video" / "Просмотр видео") is normal weight like the host's
  `Bash` row title; only the file name keeps its 500 emphasis.

## 0.3.3

- The expanded body prints a localized coverage line built from the window facts
  (`Covered 00:00.0–00:04.0 · 00:04.0 remains`) instead of repeating the model-facing
  English sentence with the continuation call parameters.
- The lightbox traps Tab on its close control, keeps `aria-modal` honest, closes only on a
  backdrop press that started on the backdrop, consumes Escape so host handlers do not
  also fire, compensates the scrollbar width while the page is locked, and uses the theme's
  `--dsw-alias-bg-mask-drop` scrim at the host lightbox z-index (1000).
- A thumbnail whose load failed stays focusable and clickable: it announces the state
  through `aria-busy`/`aria-label` and retries on click; `data-state` drives the cursor.
- A failed call that still carried frames keeps its reason visible above the gallery.
- Single frames / contact sheets reserve their aspect ratio, so the placeholder no longer
  collapses to ~30px before the bytes arrive.
- One truncation point: the title keeps the full name and lets CSS ellipsize it; the full
  path stays in `title`.
- Frame keys use the attachment id, so a re-used index cannot show a stale image.
- Dialog label names the frame; a contact sheet is announced as a sheet with its tile
  count; the close control is a 36px touch target.

## 0.3.2

- The card header now uses the Host Tool-row typography and geometry instead of custom
  sizes: a 24px row riding `--dsh-content-font-delta`, a 16px leading box with a 14px
  chevron, a 500-weight title in `--dsh-content-font-size-secondary` sized by the Settings
  font-size preference, the 2x2 `label-caption` separator dot, and a truncating summary in
  the row's tertiary colour that brightens on hover. The expanded gallery lost its own
  bordered panel and follows the Host body indent instead.

## 0.3.1

- The card title reads `Watch video: <file name>` (ru: `Просмотр видео: <имя файла>`) instead
  of a bare "Video" label beside the name.
- Clicking a frame opens it in an in-app lightbox (Escape, the close control, or a backdrop
  click closes it; the page behind stops scrolling and focus returns to the thumbnail)
  instead of opening a new browser tab.

## 0.3.0

- The chat card is now a dedicated `video_frames` tool view: file name, duration, size,
  a frame gallery with click-to-open originals, and the covered range. Previously the
  generic card flattened image references to JSON.
- New `mode: "sheet"` returns one contact sheet (grid of tiles, timestamps listed in the
  text) instead of separate images, for cheap long-range scanning.
- `sheetMaxWidth` config (default 1536 px) bounds the contact sheet width.
- Tool presentation metadata now carries duration, size, image count, and sheet facts for
  the card.

## 0.2.0

- Frame timestamps are now exact: sampling uses a `select` expression plus `showinfo`
  instead of ffmpeg's `fps` filter, which samples the middle of each period and shifted
  every label by half an interval (up to 5 s at the default ceiling).
- `-ss` seek offsets are added back into frame times, so a non-zero `start` labels
  absolute media times.
- Coverage wording states the covered span and the last frame instead of implying the
  whole range; a single-frame result carries an explicit notice.
- The continuation hint repeats `start`, `end`, `interval_sec`, and `max_frames`, so the
  next call keeps the requested window and density.
- Refusal texts follow the host style and name the next action; the model is told to ask
  the user to switch to an image-capable model.
- Relative paths resolve against the Session working directory.
- The tool description states the image-input requirement.

## 0.1.0

- First working version: `video_frames` Host tool, ffmpeg-static dependency, JPEG frames
  returned as durable image blocks, 0.5-10 s sampling ceiling, 15 min / 1 GiB limits,
  continuation contract, locales, icon, detail preview, and a 36-test suite.
