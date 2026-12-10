/**
 * `video_frames` — extract JPEG frames from a video and return them to the model as images.
 *
 * The Host half registers one model-facing tool. Frames are stored through the
 * attached durable attachment service and projected as `image` content blocks,
 * so any image-capable route can see them; no browser half is needed because
 * the chat already renders image-bearing tool results.
 *
 * The definition is registered through the plain `ctx.tools.register()` shape
 * (raw JSON Schema plus `output.render`) rather than the typed `defineTool`
 * helper: a profile-installed bundle resolves its own dependencies only, and
 * `@deepseek-ai/dsh-tools` is not part of a plugin's install graph. Raw schemas
 * support the same supported keyword subset the registry validates.
 *
 * @module dsh-video-frames
 */

import z from '@deepseek-ai/schemastery'
import { validateArguments } from './src/args.js'
import {
  CONFIG_DEFAULTS, MAX_FRAMES_LIMIT, MAX_INTERVAL_SEC, MAX_SAVED_FRAMES_LIMIT, MIN_INTERVAL_SEC, normalizeConfig,
} from './src/config.js'
import { renderResult } from './src/envelope.js'
import { executeVideoFrames } from './src/execute.js'

/** Services the tool cannot work without: file resolution, durable frames, and managed processes. */
export const inject = ['tools', 'fs', 'attachments', 'subprocess']

/** Plugin configuration validated when the profile row activates. */
export const Config = z.object({
  maxFrames: z.number().step(1).min(1).max(MAX_FRAMES_LIMIT)
    .default(CONFIG_DEFAULTS.maxFrames)
    .description('Default and maximum number of frames one call may return.'),
  maxSavedFrames: z.number().step(1).min(MAX_FRAMES_LIMIT).max(MAX_SAVED_FRAMES_LIMIT)
    .default(CONFIG_DEFAULTS.maxSavedFrames)
    .description('Frame ceiling for file-only results (send_images=false + save_to); image-bearing results stay capped at maxFrames.'),
  maxIntervalSec: z.number().min(MIN_INTERVAL_SEC).max(MAX_INTERVAL_SEC)
    .default(CONFIG_DEFAULTS.maxIntervalSec)
    .description('Deployment ceiling for the seconds between two frames; the model may only sample denser.'),
  frameWidth: z.number().step(1).min(64).max(4096)
    .default(CONFIG_DEFAULTS.frameWidth)
    .description('Target width of each frame in pixels; wider frames cost more image tokens.'),
  jpegQuality: z.number().step(1).min(2).max(31)
    .default(CONFIG_DEFAULTS.jpegQuality)
    .description('ffmpeg JPEG quality (2 best, 31 worst).'),
  maxDurationSec: z.number().step(1).min(1).max(86400)
    .default(CONFIG_DEFAULTS.maxDurationSec)
    .description('Longest video the tool decodes; a longer file is refused.'),
  maxSourceBytes: z.number().step(1).min(1048576)
    .default(CONFIG_DEFAULTS.maxSourceBytes)
    .description('Largest source video byte size the tool accepts.'),
  timeoutMs: z.number().step(1).min(1000).max(300000)
    .default(CONFIG_DEFAULTS.timeoutMs)
    .description('Frame extraction budget for one call.'),
  probeTimeoutMs: z.number().step(1).min(500).max(60000)
    .default(CONFIG_DEFAULTS.probeTimeoutMs)
    .description('Metadata probe budget for one call.'),
  ffmpegPath: z.string().default(CONFIG_DEFAULTS.ffmpegPath)
    .description('Optional absolute ffmpeg executable; empty uses the ffmpeg-static dependency.'),
})

/** Model-facing arguments; `file_path` first, because the first string argument titles the tool card. */
const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['file_path'],
  properties: {
    file_path: {
      type: 'string',
      description: 'Path to the video file, resolved in the current workspace or the saved path of an uploaded file.',
    },
    start: {
      type: 'number',
      description: 'Optional start of the range in seconds (default 0).',
    },
    end: {
      type: 'number',
      description: 'Optional end of the range in seconds (default: end of the video).',
    },
    max_frames: {
      type: 'integer',
      description: `Frame budget for this call (default ${String(CONFIG_DEFAULTS.maxFrames)}; at most ${String(MAX_FRAMES_LIMIT)} when images `
        + `are attached, up to ${String(CONFIG_DEFAULTS.maxSavedFrames)} with send_images=false since frames then go to files); `
        + 'fewer frames are returned when the range is short.',
    },
    interval_sec: {
      type: 'number',
      description: `Optional seconds between frames (${String(MIN_INTERVAL_SEC)}-${String(MAX_INTERVAL_SEC)}); denser sampling covers `
        + 'less time per call. Omit to fill the range up to the deployment ceiling.',
    },
    mode: {
      type: 'string',
      enum: ['frames', 'sheet'],
      description: 'frames (default) returns separate images; sheet returns one contact-sheet image whose tiles are read '
        + 'left-to-right, top-to-bottom and costs far fewer image tokens. Use sheet to scan a long range cheaply, frames to '
        + 'read details.',
    },
    time: {
      type: 'number',
      description: 'Optional exact media time in seconds to render ONE frame instead of a range; combine with crop/zoom to '
        + 'read fine print. Cannot be combined with start/end or mode="sheet".',
    },
    crop: {
      type: 'string',
      description: 'Optional source-pixel region as "x,y,width,height" for the frame at `time`; cropping reads the original '
        + 'frame, not the downscaled preview, so small burned-in captions stay legible.',
    },
    zoom: {
      type: 'number',
      description: 'Optional scale factor for the frame at `time` (0.1-12, default 1); applied after crop.',
    },
    save_to: {
      type: 'string',
      description: 'Optional directory inside the session workspace: every returned frame is also written there as an '
        + 'ordinary writable file (JPEG, mode 0644) with the media timestamp in its name, and the result lists the paths.',
    },
    send_images: {
      type: 'boolean',
      description: 'Set false with save_to to write frames to files WITHOUT attaching images to the result; keeps the '
        + 'request small when you only need files to crop/zoom/read later. Default true.',
    },
  },
}

/** One durable frame reference as the tool value carries it. */
const ATTACHMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
  properties: {
    attachmentId: { type: 'string' },
    mediaType: { type: 'string' },
    bytes: { type: 'integer' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    name: { type: 'string' },
  },
}

/** One frame occurrence: its timestamp beside the durable image reference. */
const FRAME_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['timeSec'],
  properties: {
    timeSec: { type: 'number' },
    path: { type: 'string' },
    attachment: ATTACHMENT_SCHEMA,
  },
}

/** One contact sheet: the durable image, its layout, and the timestamp of every tile. */
const SHEET_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['cols', 'rows', 'tiles'],
  properties: {
    attachment: ATTACHMENT_SCHEMA,
    cols: { type: 'integer' },
    rows: { type: 'integer' },
    tiles: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['timeSec'], properties: { timeSec: { type: 'number' } } } },
  },
}

/** Canonical value schema: metadata, coverage, and one attachment reference per frame. */
export const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'video', 'window', 'frameWidth', 'notices', 'frames'],
  properties: {
    path: { type: 'string' },
    video: {
      type: 'object',
      additionalProperties: false,
      required: ['durationSec', 'width', 'height', 'codec', 'hasAudio'],
      properties: {
        durationSec: { type: 'number' },
        width: { type: 'integer' },
        height: { type: 'integer' },
        fps: { type: 'number' },
        codec: { type: 'string' },
        bitrateKbps: { type: 'integer' },
        bytes: { type: 'integer' },
        hasAudio: { type: 'boolean' },
      },
    },
    window: {
      type: 'object',
      additionalProperties: false,
      required: ['startSec', 'endSec', 'coveredEndSec', 'intervalSec', 'remainingSec'],
      properties: {
        startSec: { type: 'number' },
        endSec: { type: 'number' },
        coveredEndSec: { type: 'number' },
        intervalSec: { type: 'number' },
        remainingSec: { type: 'number' },
        nextStartSec: { type: 'number' },
      },
    },
    frameWidth: { type: 'integer' },
    notices: { type: 'array', items: { type: 'string' } },
    frames: { type: 'array', items: FRAME_SCHEMA },
    sheet: SHEET_SCHEMA,
    crop: {
      type: 'object',
      additionalProperties: false,
      required: ['timeSec', 'zoom', 'outputWidth'],
      properties: {
        timeSec: { type: 'number' },
        zoom: { type: 'number' },
        outputWidth: { type: 'integer' },
        x: { type: 'integer' },
        y: { type: 'integer' },
        width: { type: 'integer' },
        height: { type: 'integer' },
      },
    },
    savedDir: { type: 'string' },
    savedFiles: { type: 'array', items: { type: 'string' } },
    imagesOmitted: { type: 'boolean' },
  },
}

/** Model-facing description; behavior, limits, and the continuation contract live here. */
const DESCRIPTION = 'Extract still frames from a video and return them as images so you can see what happens in it. '
  + 'Accepts an attachment\'s handle path or a workspace file. Every result gives each frame\'s exact timestamp plus the '
  + 'video\'s parameters (duration, size, fps, codec, audio); pass max_frames=1 for parameters only. A call samples a '
  + 'window every 0.5-10 s; if the video continues, the result gives the remaining time and the next call\'s parameters, '
  + 'so keep going before answering. start/end selects a dense range; mode="sheet" returns one cheap contact-sheet image '
  + 'of a long range.\n'
  + 'Strategy: for a long or unfamiliar clip scan the whole range with mode="sheet", then request mode="frames" inside the scenes '
  + 'you found; keep max_frames<=8 while more calls are coming. Images count toward the request\'s image budget and older '
  + 'ones are dropped when it overflows, so record findings as text and re-read only what you still need.\n'
  + 'Files and fine print: save_to=<workspace dir> also writes each frame as a writable JPEG (0644) named after its '
  + 'timestamp; send_images=false skips attachments when you only need files, and then max_frames may go well past 20 '
  + '(frames are written in batches). For fine print at one moment use '
  + 'time=<seconds> with crop="x,y,w,h" (source pixels) and optional zoom; the crop reads the original frame, not the '
  + 'downscaled preview. For bulk text (OCR, subtitles, watermarks) save frames with save_to and run OCR over the '
  + 'files instead of reading dozens of images.\n'
  + 'Prefer this tool to hand-built ffmpeg/OCR/shell pipelines: it labels samples with exact times, stays inside the '
  + 'image budget, and writes named frame files in one call, while a manual pipeline is slower and costs more images.\n'
  + 'The model must accept image input (text-only routes are refused); use audio and time tools for speech and exact '
  + 'event timing.'

/**
 * Build the `video_frames` tool definition for one plugin config snapshot.
 * @param {object} ctx - plugin context used by `execute`.
 * @param {Record<string, unknown>} config - validated config from the profile row.
 * @returns {object} tool definition accepted by `ctx.tools.register`.
 */
export function createToolDefinition(ctx, config) {
  const normalized = normalizeConfig(config)
  return {
    name: 'video_frames',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => renderResult(value),
      // Display-only and replayable: a logged value may come from an older build,
      // so every read is defensive and defaults instead of throwing.
      presentationMeta: (_args, value) => {
        const video = value?.video ?? {}
        const window = value?.window ?? {}
        const frames = Array.isArray(value?.frames) ? value.frames : []
        const sheet = value?.sheet
        const number = candidate => (typeof candidate === 'number' ? candidate : 0)
        return {
          path: typeof value?.path === 'string' ? value.path : '',
          durationSec: number(video.durationSec),
          width: number(video.width),
          height: number(video.height),
          images: frames.length + (sheet === undefined ? 0 : 1),
          sheet: sheet !== undefined,
          saved: Array.isArray(value?.savedFiles) ? value.savedFiles.length : 0,
          cropped: value?.crop !== undefined,
          ...(sheet === undefined ? {} : { tiles: Array.isArray(sheet.tiles) ? sheet.tiles.length : 0 }),
          startSec: number(window.startSec),
          coveredEndSec: number(window.coveredEndSec),
          intervalSec: number(window.intervalSec),
          remainingSec: number(window.remainingSec),
        }
      },
    },
    timeoutMs: 300000,
    isConcurrencySafe: () => true,
    execute: async (args, exec) => executeVideoFrames({
      ctx,
      config: normalized,
      args: validateArguments(args),
      exec,
    }),
  }
}

/**
 * Register the tool and tie its lifetime to the plugin row.
 * @param {object} ctx - plugin context.
 * @param {Record<string, unknown>} config - validated plugin config.
 * @returns {Function} disposer that unregisters the tool.
 */
export function apply(ctx, config) {
  const definition = createToolDefinition(ctx, config)
  return ctx.effect(() => ctx.tools.register(definition), 'video-frames: video_frames tool')
}
