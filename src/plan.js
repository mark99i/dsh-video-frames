/** Window and sampling planning for one video_frames call. @module dsh-video-frames/plan */

import { clampNumber, MAX_INTERVAL_SEC, MIN_INTERVAL_SEC } from './config.js'

/** Raised for a caller-supplied range the tool cannot honor. */
export class VideoRangeError extends Error {
  /**
   * @param {string} message - actionable English text for the model.
   */
  constructor(message) {
    super(message)
    this.name = 'VideoFramesRangeError'
  }
}

/**
 * Format one second offset as `mm:ss.s` (or `h:mm:ss.s` past an hour).
 * @param {number} seconds - non-negative offset in seconds.
 * @returns {string} the display form.
 */
export function formatSeconds(seconds) {
  const total = Math.max(0, Math.round(seconds * 10) / 10)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  const restText = rest.toFixed(1).padStart(4, '0')
  return hours > 0
    ? `${String(hours)}:${String(minutes).padStart(2, '0')}:${restText}`
    : `${String(minutes).padStart(2, '0')}:${restText}`
}

/** Round a computed second value so the envelope does not carry float noise. */
function roundSeconds(value) {
  return Math.round(value * 1000) / 1000
}

/**
 * Resolve the covered window, the effective interval, and the frame count.
 *
 * The interval is never coarser than the deployment ceiling: when the requested
 * range needs more frames than `maxFrames` allows at that ceiling, the call
 * covers only the head of the range and reports the remainder.
 * @param {object} input - duration, requested range, and sampling limits.
 * @param {number} input.durationSec - probed duration in seconds.
 * @param {number | undefined} input.startSec - requested range start.
 * @param {number | undefined} input.endSec - requested range end.
 * @param {number} input.maxFrames - frame budget for this call.
 * @param {number} input.maxIntervalSec - deployment ceiling for the interval.
 * @param {number | undefined} input.requestedIntervalSec - explicit interval from the caller.
 * @returns {object} the planned window and the notices that explain any clamping.
 */
export function planWindow({ durationSec, startSec, endSec, maxFrames, maxIntervalSec, requestedIntervalSec }) {
  const notices = []
  const duration = durationSec
  const ceiling = clampNumber(maxIntervalSec, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC)

  let start = startSec === undefined ? 0 : startSec
  if (!Number.isFinite(start) || start < 0) {
    notices.push(`start must be a non-negative number of seconds; using 0 instead of ${String(startSec)}.`)
    start = 0
  }
  if (start >= duration) {
    throw new VideoRangeError(
      `start=${String(startSec)} is at or past the end of this video (duration ${formatSeconds(duration)}); `
      + 'pass a start below the duration or omit it.',
    )
  }

  let end = endSec === undefined ? duration : endSec
  if (!Number.isFinite(end)) {
    notices.push(`end must be a number of seconds; using the video end instead of ${String(endSec)}.`)
    end = duration
  }
  if (end > duration) end = duration
  if (end <= start) {
    throw new VideoRangeError(
      `end=${String(endSec)} must be greater than start=${formatSeconds(start)}; `
      + `the video is ${formatSeconds(duration)} long.`,
    )
  }

  let interval
  let intervalNotice
  if (requestedIntervalSec === undefined) {
    interval = Math.min((end - start) / maxFrames, ceiling)
  } else if (!Number.isFinite(requestedIntervalSec)) {
    intervalNotice = `interval_sec must be a number; using the default instead of ${String(requestedIntervalSec)}.`
    interval = Math.min((end - start) / maxFrames, ceiling)
  } else {
    const clamped = clampNumber(requestedIntervalSec, MIN_INTERVAL_SEC, ceiling)
    if (clamped !== requestedIntervalSec) {
      intervalNotice = requestedIntervalSec > ceiling
        ? `interval_sec=${String(requestedIntervalSec)} exceeds this deployment's ${String(ceiling)} s maximum; using ${String(clamped)} s.`
        : `interval_sec=${String(requestedIntervalSec)} is below the ${String(MIN_INTERVAL_SEC)} s minimum; using ${String(clamped)} s.`
    }
    interval = clamped
  }
  interval = clampNumber(interval, MIN_INTERVAL_SEC, ceiling)
  if (intervalNotice !== undefined) notices.push(intervalNotice)

  const range = end - start
  const fits = Math.ceil(range / interval)
  const frameCount = Math.max(1, Math.min(maxFrames, fits))
  const coveredEnd = roundSeconds(Math.min(end, start + frameCount * interval))
  const remaining = Math.max(0, roundSeconds(end - coveredEnd))

  return {
    startSec: roundSeconds(start),
    endSec: roundSeconds(end),
    intervalSec: roundSeconds(interval),
    frameCount,
    coveredEndSec: coveredEnd,
    remainingSec: remaining,
    notices,
  }
}

/**
 * Compute the exact clip span one extraction call should decode.
 * @param {{ intervalSec: number, frameCount: number, startSec: number, endSec: number }} window - planned window.
 * @returns {number} span in seconds passed to `-t`.
 */
export function extractionSpanSec({ intervalSec, frameCount, startSec, endSec }) {
  return roundSeconds(Math.min(endSec - startSec, frameCount * intervalSec))
}
