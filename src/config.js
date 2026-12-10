/** Plugin configuration defaults and normalization. @module dsh-video-frames/config */

/** Smallest frame interval the tool accepts, in seconds. */
export const MIN_INTERVAL_SEC = 0.5

/** Largest frame interval the tool accepts, in seconds (hard ceiling). */
export const MAX_INTERVAL_SEC = 10

/** Absolute frame-count ceiling for a result that attaches images (attachment per-message cap). */
export const MAX_FRAMES_LIMIT = 20

/** Absolute frame-count ceiling for file-only results (`send_images=false`). */
export const MAX_SAVED_FRAMES_LIMIT = 300

/** Hard ceiling accepted from the model before the deployment clamps it. */
export const ARG_FRAMES_LIMIT = 1000

/** Defaults materialized by the Config schema; normalization re-applies them for tests. */
export const CONFIG_DEFAULTS = Object.freeze({
  maxFrames: 12,
  maxSavedFrames: 120,
  maxIntervalSec: 10,
  frameWidth: 768,
  jpegQuality: 3,
  maxDurationSec: 900,
  maxSourceBytes: 1024 * 1024 * 1024,
  timeoutMs: 60000,
  probeTimeoutMs: 10000,
  sheetMaxWidth: 1536,
  ffmpegPath: '',
})

/**
 * Clamp one value into an inclusive numeric range.
 * @param {number} value - candidate number.
 * @param {number} min - inclusive lower bound.
 * @param {number} max - inclusive upper bound.
 * @returns {number} the clamped value.
 */
export function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/**
 * Normalize one plugin config snapshot into validated plain values.
 * @param {Record<string, unknown>} [raw] - config as handed to `apply`, possibly partial.
 * @returns {typeof CONFIG_DEFAULTS & { maxIntervalSec: number }} normalized values.
 */
export function normalizeConfig(raw = {}) {
  const read = (key, fallback) => {
    const value = raw?.[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  }
  const readText = (key, fallback) => {
    const value = raw?.[key]
    return typeof value === 'string' ? value : fallback
  }
  return {
    maxFrames: Math.round(clampNumber(read('maxFrames', CONFIG_DEFAULTS.maxFrames), 1, MAX_FRAMES_LIMIT)),
    maxSavedFrames: Math.round(clampNumber(read('maxSavedFrames', CONFIG_DEFAULTS.maxSavedFrames), MAX_FRAMES_LIMIT, MAX_SAVED_FRAMES_LIMIT)),
    maxIntervalSec: clampNumber(read('maxIntervalSec', CONFIG_DEFAULTS.maxIntervalSec), MIN_INTERVAL_SEC, MAX_INTERVAL_SEC),
    frameWidth: Math.round(clampNumber(read('frameWidth', CONFIG_DEFAULTS.frameWidth), 64, 4096)),
    jpegQuality: Math.round(clampNumber(read('jpegQuality', CONFIG_DEFAULTS.jpegQuality), 2, 31)),
    maxDurationSec: clampNumber(read('maxDurationSec', CONFIG_DEFAULTS.maxDurationSec), 1, 24 * 3600),
    maxSourceBytes: clampNumber(read('maxSourceBytes', CONFIG_DEFAULTS.maxSourceBytes), 1024 * 1024, 64 * 1024 * 1024 * 1024),
    timeoutMs: Math.round(clampNumber(read('timeoutMs', CONFIG_DEFAULTS.timeoutMs), 1000, 300000)),
    probeTimeoutMs: Math.round(clampNumber(read('probeTimeoutMs', CONFIG_DEFAULTS.probeTimeoutMs), 500, 60000)),
    sheetMaxWidth: Math.round(clampNumber(read('sheetMaxWidth', CONFIG_DEFAULTS.sheetMaxWidth), 480, 4096)),
    ffmpegPath: readText('ffmpegPath', CONFIG_DEFAULTS.ffmpegPath).trim(),
  }
}
