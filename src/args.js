/** Argument validation for one video_frames call. @module dsh-video-frames/args */

import { ARG_FRAMES_LIMIT } from './config.js'

/** Raised for arguments the tool cannot accept. */
export class ArgsError extends Error {
  /**
   * @param {string} message - actionable English text for the model.
   */
  constructor(message) {
    super(`invalid arguments: ${message}`)
    this.name = 'VideoFramesArgsError'
    this.code = 'INVALID_ARGS'
  }
}

/** Declared argument names, in the order the model sees them. */
export const ARGUMENT_NAMES = Object.freeze([
  'file_path', 'start', 'end', 'max_frames', 'interval_sec', 'mode', 'time', 'crop', 'zoom', 'save_to', 'send_images',
])

/**
 * Validate and normalize model-supplied arguments.
 * Range semantics (interval clamping, frame budget) stay in the planning step, which
 * reports every adjustment in the result instead of silently ignoring the request.
 * @param {unknown} raw - arguments as received from the model.
 * @returns {{ file_path: string, start?: number, end?: number, max_frames?: number, interval_sec?: number }} normalized arguments.
 * @throws {ArgsError} when a value has the wrong type or is outside the declared set.
 */
export function validateArguments(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ArgsError('expected one object with the declared properties')
  }
  const known = new Set(ARGUMENT_NAMES)
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) throw new ArgsError(`unknown argument "${key}"; allowed: ${ARGUMENT_NAMES.join(', ')}`)
  }
  const filePath = raw.file_path
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    throw new ArgsError('file_path must be a non-empty string naming a video file')
  }
  const readNumber = name => {
    const value = raw[name]
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ArgsError(`${name} must be a number of seconds`)
    }
    return value
  }
  let maxFrames
  if (raw.max_frames !== undefined) {
    if (typeof raw.max_frames !== 'number' || !Number.isInteger(raw.max_frames)) {
      throw new ArgsError('max_frames must be an integer')
    }
    if (raw.max_frames < 1 || raw.max_frames > ARG_FRAMES_LIMIT) {
      throw new ArgsError(`max_frames must be between 1 and ${String(ARG_FRAMES_LIMIT)}`)
    }
    maxFrames = raw.max_frames
  }
  let mode
  if (raw.mode !== undefined) {
    if (raw.mode !== 'frames' && raw.mode !== 'sheet') {
      throw new ArgsError('mode must be "frames" (separate images) or "sheet" (one contact sheet)')
    }
    mode = raw.mode
  }
  let crop
  if (raw.crop !== undefined) {
    if (typeof raw.crop !== 'string') {
      throw new ArgsError('crop must be a string "x,y,width,height" in source pixels')
    }
    const match = /^(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)$/u.exec(raw.crop.trim())
    if (match === null) {
      throw new ArgsError('crop must be four comma-separated pixel numbers: "x,y,width,height"')
    }
    const [x, y, width, height] = match.slice(1).map(Number)
    if (width < 2 || height < 2) throw new ArgsError('crop width and height must be at least 2 pixels')
    crop = { x, y, width, height }
  }
  const saveTo = raw.save_to
  if (saveTo !== undefined && (typeof saveTo !== 'string' || saveTo.trim() === '')) {
    throw new ArgsError('save_to must be a non-empty directory path')
  }
  if (raw.send_images !== undefined && typeof raw.send_images !== 'boolean') {
    throw new ArgsError('send_images must be true or false')
  }
  return {
    file_path: filePath.trim(),
    ...(mode === undefined ? {} : { mode }),
    ...(raw.time === undefined ? {} : { time: readNumber('time') }),
    ...(crop === undefined ? {} : { crop }),
    ...(raw.zoom === undefined ? {} : { zoom: readNumber('zoom') }),
    ...(saveTo === undefined ? {} : { save_to: saveTo.trim() }),
    ...(raw.send_images === undefined ? {} : { send_images: raw.send_images }),
    ...(raw.start === undefined ? {} : { start: readNumber('start') }),
    ...(raw.end === undefined ? {} : { end: readNumber('end') }),
    ...(maxFrames === undefined ? {} : { max_frames: maxFrames }),
    ...(raw.interval_sec === undefined ? {} : { interval_sec: readNumber('interval_sec') }),
  }
}
