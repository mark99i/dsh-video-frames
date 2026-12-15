# Video frames — a DeepSeek Harness plugin

[English](README.md) | [Русский](README.ru.md)

A Host-only bundle that gives the model one tool, `video_frames`: it extracts JPEG
frames from a video file with the bundled **ffmpeg** and returns them to the model as
**images**, so any image-capable model can see what happens in a clip — without native
video input support in the model API.

```
user: посмотри приложенное видео и скажи, что происходит
model → video_frames(file_path="/…/clip.mp4") → 12 JPEG frames + duration/metadata
model: «С 00:00 до 00:02 — тестовый паттерн, затем …»
```

## What it does

- Resolves the path through the Harness filesystem seam, probes the file with
  `ffmpeg -i` (duration, resolution, fps, codec, bitrate, audio) plus the file size,
  then decodes a sampling window into JPEG frames.
- The sampling interval is **never coarser than 0.5–10 s** (config ceiling, the model
  may only sample denser). Frames are selected by timestamp (`select` + `showinfo`) and
  each frame is labelled with its **exact** time — ffmpeg's `fps` filter samples the
  middle of a period, which would shift every label by half an interval.
- When a range needs more frames than the budget allows, the tool covers the head of the
  range and reports `remaining`, the last covered frame, and the full next-call
  parameters (`start`, `end`, `interval_sec`, `max_frames`), so a long video is walked
  window by window instead of being sampled too sparsely.
- Frames are committed to the durable attachment service, so the model receives them as
  regular `image` content blocks. The chat shows the call as its own card with a frame
  gallery (click a thumbnail to open the full frame), the file name, duration, size, and
  the covered range.
- `mode: "sheet"` folds the sampled frames into one **contact sheet** (grid, read
  left-to-right then top-to-bottom) with the timestamp of every tile listed in the text.
  It costs one image instead of N, which is the cheap way to scan a long range; switch
  back to `mode: "frames"` to read details.
- `save_to: "<dir inside the workspace>"` also writes every returned frame to disk as an
  ordinary writable JPEG (mode 0644) whose name carries the media timestamp
  (`frame_012_t05.4.jpg`); the result lists the absolute paths. `send_images: false`
  keeps the frames out of the model context entirely — pair it with `save_to` to cut a
  video into files without spending image tokens.
- `time: <seconds>` renders exactly one frame; add `crop: "x,y,width,height"` (source
  pixels) and/or `zoom` to read fine print. The crop samples the original frame, not the
  downscaled preview, so small burned-in captions stay legible.

### Recommended workflow

1. For a long or unfamiliar clip, start with `mode: "sheet"` over the whole range to find
   the interesting scenes.
2. Then request `mode: "frames"` only inside those ranges. Keep `max_frames` at 8 or fewer
   while more calls are coming: every returned image counts toward the per-request image
   budget, and the oldest ones are dropped when it overflows.
3. Record findings as text as you go. When you need to crop, zoom, or OCR many frames,
   use `save_to` (+ `send_images: false`) and work with the files instead of re-reading
   images.
- Read-only: it only reads the source file and stores frames; no network, no writes to
  the workspace.

## Install

- **Plugins → Add plugin** and paste `https://github.com/mark99i/dsh-video-frames`; or in
  the Discover tab (with the plugin-market bundle) add the index source
  `https://raw.githubusercontent.com/mark99i/dsh-video-frames/main/market/index.json` and
  install from there.
- For a local checkout, install the bundle by folder and run `pnpm install` once inside the
  checkout so the ffmpeg binary and `@deepseek-ai/schemastery` are present.

## Requirements

- Tested with DSH **0.2.2-rc.5** and **0.3.0-rc.2**; no DSH version is required
  (`engines.dsh` is `*`), and the plugin's dependencies are version ranges rather than pins.
- A model route that declares **image** input. On a text-only model the tool refuses with
  an explanation instead of failing later.
- The `ffmpeg-static` dependency built in the plugin directory. Its install script
  downloads the platform binary once; the first bundle installation reports
  `pendingBuilds: ["ffmpeg-static"]` and needs one approval
  (`plugin_manager` `approvedBuilds`). Without a built binary the tool says exactly that
  and suggests `pnpm install` in the plugin directory or the `ffmpegPath` override.

- The tool also answers questions about a video file itself: every result carries the duration,
  resolution, fps, codec, and audio-track fact. Ask for it with a cheap look (`max_frames=1`) when
  only the parameters are needed.

## Configuration

Set fields in the profile's `cordis.patch.yml` row (`id: video-frames`).

| Field | Default | Meaning |
|---|---|---|
| `maxFrames` | `12` | Default and maximum frames per image-bearing call (1–20). |
| `maxSavedFrames` | `120` | Frame ceiling for file-only calls (`send_images=false` + `save_to`, 20–300); frames are decoded in batches of 20. |
| `maxIntervalSec` | `10` | Ceiling for seconds between frames (0.5–10); the model may sample denser only. |
| `frameWidth` | `768` | Target frame width in pixels; wider frames cost more image tokens. |
| `jpegQuality` | `3` | ffmpeg JPEG quality, 2 best / 31 worst. |
| `maxDurationSec` | `900` | Longest video the tool decodes; a longer file is refused. |
| `maxSourceBytes` | `1073741824` | Largest accepted source file (1 GiB). |
| `timeoutMs` | `60000` | Frame extraction budget for one call. |
| `probeTimeoutMs` | `10000` | Metadata probe budget. |
| `sheetMaxWidth` | `1536` | Widest contact sheet in `mode: "sheet"`, in pixels. |
| `ffmpegPath` | `""` | Absolute ffmpeg executable; empty uses the `ffmpeg-static` dependency. |

Tool arguments: `file_path` (required), `start`/`end`, `max_frames`, `interval_sec`,
`mode` (`frames`\|`sheet`), `time` (+`crop`/`zoom`), `save_to`, `send_images`.
`max_frames` may exceed 20 only together with `send_images=false`: images are bounded by the
attachment per-message cap, while file-only batches are written straight to disk.

The tool arguments include `mode: "frames" | "sheet"`; the sampling interval stays bounded
by `maxIntervalSec` in both modes.

Example override:

```yaml
- id: video-frames
  config:
    maxFrames: 16
    maxIntervalSec: 5
    maxDurationSec: 1800
```

## Limitations

- Frames are still images: no motion, no audio. A short event between two samples can be
  missed. Each frame carries its exact media timestamp; when ffmpeg cannot report one,
  the result says the timestamp is approximate.
- Each frame costs image tokens (roughly 0.8–1.5k per 768 px frame). A 15-minute video
  sampled every 10 s needs about 90 frames and several consecutive calls.
- Long videos should be walked window by window; the tool reports the remaining time and
  the next `start`, and the model is expected to continue until the question is answered.
- The bundled ffmpeg build is GPL-3.0-or-later; invoking it as a separate process for
  private use is fine, redistribution of the binary carries GPL obligations.

## Install

```text
plugin_manager action: install_bundle target: <absolute path to this directory>
```

Local directory installation links the checkout, so plugin dependencies are not installed
into the profile: run `pnpm install` here once. After the first install approve the
reported build script, then toggle the row (`include:video-frames`) to reload the Host
half. The tool appears in a new session.
