/** ffmpeg executable resolution, probe parsing, argument building, and JPEG framing. @module dsh-video-frames/ffmpeg */

import { existsSync } from 'node:fs'
import ffmpegStatic from 'ffmpeg-static'

/** Raised when the bundled ffmpeg cannot be used. */
export class FfmpegUnavailableError extends Error {
  /**
   * @param {string} message - actionable English text for the model and the user.
   * @param {string} code - stable machine code.
   */
  constructor(message, code) {
    super(message)
    this.name = 'VideoFramesFfmpegUnavailable'
    this.code = code
  }
}

/**
 * Resolve the ffmpeg executable this profile should run.
 * Order: explicit plugin config, `FFMPEG_BIN`, the package dependency.
 * @param {{ ffmpegPath?: string }} config - normalized plugin config.
 * @param {{ exists?: (path: string) => boolean, env?: Record<string, string | undefined> }} [env] - test seams.
 * @returns {string} absolute executable path.
 * @throws {FfmpegUnavailableError} when no runnable executable can be resolved.
 */
export function resolveFfmpegBin(config, env = {}) {
  const exists = env.exists ?? existsSync
  const environment = env.env ?? process.env
  const configured = (config?.ffmpegPath ?? '').trim()
  if (configured.length > 0) {
    if (!exists(configured)) {
      throw new FfmpegUnavailableError(
        `the configured ffmpegPath "${configured}" does not exist; fix the video-frames plugin config or clear it to use the bundled ffmpeg`,
        'FFMPEG_PATH_MISSING',
      )
    }
    return configured
  }
  const fromEnvironment = (environment.FFMPEG_BIN ?? '').trim()
  if (fromEnvironment.length > 0 && exists(fromEnvironment)) return fromEnvironment
  if (typeof ffmpegStatic !== 'string' || ffmpegStatic.length === 0) {
    throw new FfmpegUnavailableError(
      'the ffmpeg-static dependency resolved no binary for this platform; set FFMPEG_BIN or the video-frames ffmpegPath config to an ffmpeg executable',
      'FFMPEG_UNSUPPORTED_PLATFORM',
    )
  }
  if (!exists(ffmpegStatic)) {
    throw new FfmpegUnavailableError(
      'the bundled ffmpeg binary is missing: the ffmpeg-static install script has not run in this profile. '
      + 'Approve the ffmpeg-static build script for the dsh-video-frames bundle (or run "pnpm install" in the plugin directory), '
      + 'then retry; alternatively set the video-frames ffmpegPath config to an ffmpeg executable.',
      'FFMPEG_BINARY_MISSING',
    )
  }
  return ffmpegStatic
}

/**
 * Parse `ffmpeg -i` stderr into video facts.
 * @param {string} stderr - probe stderr.
 * @returns {{ durationSec: number | null, width: number, height: number, fps: number | null, codec: string, hasAudio: boolean, bitrateKbps: number | null } | null} facts, or null when no video stream is present.
 */
export function parseProbeOutput(stderr) {
  const text = typeof stderr === 'string' ? stderr : ''
  const bitrateMatch = /Duration:[^\n]*?bitrate:\s*(\d+)\s*kb\/s/u.exec(text)
  const bitrateKbps = bitrateMatch === null ? null : Number(bitrateMatch[1])
  const durationMatch = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/u.exec(text)
  const durationSec = durationMatch === null
    ? null
    : Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])

  const videoLine = text
    .split('\n')
    .find(line => /Stream #\d+:\d+.*: Video:/u.test(line))
  if (videoLine === undefined) return null

  const codec = /Video:\s*([A-Za-z0-9_]+)/u.exec(videoLine)?.[1] ?? 'unknown'
  const afterCodec = videoLine.slice(videoLine.indexOf(',') + 1)
  const dimensions = /(\d{2,5})x(\d{2,5})/u.exec(afterCodec)
  const width = dimensions === null ? 0 : Number(dimensions[1])
  const height = dimensions === null ? 0 : Number(dimensions[2])
  const fps = Number(
    /(\d+(?:\.\d+)?)\s*fps/u.exec(videoLine)?.[1]
    ?? /(\d+(?:\.\d+)?)\s*tbr/u.exec(videoLine)?.[1]
    ?? 'NaN',
  )
  const hasAudio = /Stream #\d+:\d+.*: Audio:/u.test(text)
  return {
    durationSec: Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec * 1000) / 1000 : null,
    width,
    height,
    fps: Number.isFinite(fps) && fps > 0 ? Math.round(fps * 1000) / 1000 : null,
    codec,
    hasAudio,
    bitrateKbps: Number.isFinite(bitrateKbps) && bitrateKbps > 0 ? bitrateKbps : null,
  }
}

/**
 * Build one extraction command that samples by timestamp and reports each sample's exact time.
 *
 * `fps` is deliberately not used: ffmpeg's `fps` filter selects the frame near the
 * middle of each period, so labelling samples `start + index * interval` would be
 * off by half an interval (measured: 0.5 fps on a 12 s ramp returns frames at
 * ~1, 3, 5, 7, 9, 11 s). The `select` expression keeps every frame at or after the
 * previous one plus the interval, and `showinfo` writes the chosen timestamps to
 * stderr so the result can label frames with their real times.
 *
 * @param {string} filePath - process path of the source video.
 * @param {number} startSec - range start.
 * @param {number} spanSec - decoded span.
 * @param {number} intervalSec - sampling interval.
 * @param {number} width - target frame width.
 * @param {number} maxFrames - frame cap.
 * @param {number} quality - JPEG quality (2 best, 31 worst).
 * @returns {string[]} argv without the executable.
 */
export function buildExtractArgs({ filePath, startSec, spanSec, intervalSec, width, maxFrames, quality }) {
  const select = `select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,${String(intervalSec)})'`
  return [
    '-hide_banner',
    // showinfo logs at info level; the stream itself stays on stdout.
    '-loglevel', 'info',
    '-nostdin',
    '-ss', String(startSec),
    '-i', filePath,
    '-t', String(spanSec),
    '-an',
    '-sn',
    '-vf', `${select},showinfo,scale=${String(Math.max(2, Math.round(width)))}:-2`,
    '-fps_mode', 'vfr',
    '-q:v', String(Math.round(quality)),
    '-frames:v', String(maxFrames),
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    'pipe:1',
  ]
}

/**
 * Choose the tile layout for one contact sheet.
 * Exact factor pairs win (no empty cells), preferring a landscape, near-square
 * grid; otherwise the layout with the fewest empty cells wins.
 * @param {number} tiles - frames placed on the sheet (1-20).
 * @returns {{ cols: number, rows: number, capacity: number }} layout facts.
 */
export function sheetGrid(tiles) {
  const count = Math.max(1, Math.round(tiles))
  let best
  for (let cols = 1; cols <= count; cols += 1) {
    if (count % cols !== 0) continue
    const rows = count / cols
    if (cols > 6 || rows > 6) continue
    const score = Math.abs(cols - rows) * 2 + (cols >= rows ? 0 : 1)
    if (best === undefined || score < best.score) best = { cols, rows, capacity: count, score }
  }
  if (best !== undefined) return { cols: best.cols, rows: best.rows, capacity: count }
  let fallback
  for (let rows = 1; rows <= 6; rows += 1) {
    const cols = Math.ceil(count / rows)
    if (cols > 6) continue
    const blanks = cols * rows - count
    const score = blanks * 10 + Math.abs(cols - rows) * 2 + (cols >= rows ? 0 : 1)
    if (fallback === undefined || score < fallback.score) {
      fallback = { cols, rows, capacity: cols * rows, score }
    }
  }
  return fallback === undefined
    ? { cols: count, rows: 1, capacity: count }
    : { cols: fallback.cols, rows: fallback.rows, capacity: fallback.capacity }
}

/**
 * Build one contact-sheet command: the same timestamp sampling as extraction, with
 * `tile` folding the sampled frames into a single grid image.
 * @param {object} input - sampling window, tile layout, and quality.
 * @param {string} input.filePath - process path of the source video.
 * @param {number} input.startSec - range start.
 * @param {number} input.spanSec - decoded span.
 * @param {number} input.intervalSec - sampling interval.
 * @param {number} input.tileWidth - per-tile width in pixels.
 * @param {number} input.tiles - number of tiles.
 * @param {number} input.cols - grid columns.
 * @param {number} input.rows - grid rows.
 * @param {number} input.quality - JPEG quality.
 * @returns {string[]} argv without the executable.
 */
export function buildSheetArgs({ filePath, startSec, spanSec, intervalSec, tileWidth, tiles, cols, rows, quality }) {
  const select = `select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,${String(intervalSec)})'`
  return [
    '-hide_banner',
    '-loglevel', 'info',
    '-nostdin',
    '-ss', String(startSec),
    '-i', filePath,
    '-t', String(spanSec),
    '-an',
    '-sn',
    '-vf', `${select},showinfo,scale=${String(Math.max(2, Math.round(tileWidth)))}:-2,`
      + `tile=${String(cols)}x${String(rows)}:margin=0:padding=0:nb_frames=${String(tiles)}`,
    '-fps_mode', 'vfr',
    '-q:v', String(Math.round(quality)),
    '-frames:v', '1',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    'pipe:1',
  ]
}

/**
 * Build one single-frame command: seek to an exact time, optionally crop the
 * source frame and zoom it, and emit exactly one JPEG.
 *
 * Cropping happens before scaling, so a crop reads source pixels rather than the
 * downscaled request image — that is what makes burned-in captions legible.
 * @param {object} input - source, timestamp, region, and output size.
 * @param {string} input.filePath - process path of the source video.
 * @param {number} input.timeSec - exact media timestamp to grab.
 * @param {{ x: number, y: number, width: number, height: number } | undefined} input.crop - source-pixel region, when asked.
 * @param {number} input.zoom - scale factor applied after the crop (1 = none).
 * @param {number} input.sourceWidth - probed frame width, for the output-width cap.
 * @param {number} input.maxOutputWidth - ceiling for the resulting frame width.
 * @param {number} input.quality - JPEG quality (2 best, 31 worst).
 * @returns {string[]} argv without the executable.
 */
export function buildSingleFrameArgs({ filePath, timeSec, crop, zoom, sourceWidth, maxOutputWidth, quality }) {
  const even = value => Math.max(2, Math.round(value / 2) * 2)
  const baseWidth = crop === undefined ? sourceWidth : crop.width
  const zoomed = Math.max(1, Math.round(baseWidth * Math.max(0.1, zoom)))
  const targetWidth = even(Math.min(zoomed, maxOutputWidth))
  const filters = ['showinfo']
  if (crop !== undefined) filters.push(`crop=${String(even(crop.width))}:${String(even(crop.height))}:${String(Math.max(0, Math.round(crop.x)))}:${String(Math.max(0, Math.round(crop.y)))}`)
  filters.push(`scale=${String(targetWidth)}:-2`)
  return [
    '-hide_banner',
    '-loglevel', 'info',
    '-nostdin',
    '-ss', String(timeSec),
    '-i', filePath,
    '-frames:v', '1',
    '-an',
    '-sn',
    '-vf', filters.join(','),
    '-q:v', String(Math.round(quality)),
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    'pipe:1',
  ]
}

/**
 * Read the exact frame timestamps `showinfo` wrote to stderr, in stream order.
 * @param {string} stderr - extraction stderr.
 * @returns {number[]} `pts_time` values in order.
 */
export function parseShowinfoTimes(stderr) {
  const times = []
  const pattern = /pts_time:([-0-9.]+)/gu
  for (const match of String(stderr ?? '').matchAll(pattern)) {
    const value = Number(match[1])
    if (Number.isFinite(value) && value >= 0) times.push(Math.round(value * 1000) / 1000)
  }
  return times
}

/** JPEG start-of-image marker. */
const SOI = 0xff
const SOI_TAG = 0xd8
/** JPEG end-of-image marker. */
const EOI_TAG = 0xd9

/**
 * Split one concatenated MJPEG stream into complete JPEG images.
 * Entropy-coded data byte-stuffs `0xFF`, so `FFD9` inside an image is not a false end.
 * @param {Uint8Array} buffer - raw `image2pipe` stdout.
 * @returns {Uint8Array[]} complete images in stream order.
 */
export function splitJpegFrames(buffer) {
  const frames = []
  let start = -1
  for (let index = 0; index + 1 < buffer.length; index += 1) {
    if (buffer[index] !== SOI) continue
    const tag = buffer[index + 1]
    if (start < 0) {
      if (tag === SOI_TAG) start = index
      continue
    }
    if (tag === EOI_TAG) {
      frames.push(buffer.subarray(start, index + 2))
      start = -1
      index += 1
    }
  }
  return frames
}
