/** Managed ffmpeg process execution over the subprocess capability seam. @module dsh-video-frames/run */

import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'

/** Largest stdout the extraction path accepts before refusing the result. */
const MAX_STDOUT_BYTES = 48 * 1024 * 1024

/**
 * Pick an existing directory for the child working directory.
 * @returns {string} an absolute existing directory.
 */
export function resolveWorkingDirectory() {
  for (const candidate of [tmpdir(), process.cwd(), '/']) {
    if (typeof candidate === 'string' && candidate.length > 0 && existsSync(candidate)) return candidate
  }
  return '/'
}

/** Raised when a managed ffmpeg process fails. */
export class FfmpegRunError extends Error {
  /**
   * @param {string} message - actionable English text.
   * @param {string} code - stable machine code.
   * @param {object} [facts] - stderr tail and exit facts.
   */
  constructor(message, code, facts = {}) {
    super(message)
    this.name = 'VideoFramesRunError'
    this.code = code
    this.facts = facts
  }
}

/**
 * Run one short ffmpeg probe, whose expected exit status is non-zero.
 * @param {object} subprocess - `ctx.subprocess` capability seam.
 * @param {string} bin - ffmpeg executable.
 * @param {string} filePath - source path in the subprocess execution world.
 * @param {{ timeoutMs: number, signal?: AbortSignal }} limits - probe budget and cancellation.
 * @returns {Promise<{ stderr: string }>} captured stderr.
 * @throws {FfmpegRunError} on timeout, spawn failure, or an unusable executable.
 */
export async function runProbe(subprocess, bin, filePath, { timeoutMs, signal }) {
  const result = await runFfmpeg(subprocess, {
    argv: [bin, '-hide_banner', '-nostdin', '-i', filePath],
    timeoutMs,
    signal,
    keepStdout: false,
  })
  if (result.timedOut) {
    throw new FfmpegRunError(
      `ffmpeg did not finish inspecting the file within ${String(timeoutMs)} ms; the file may be unreadable or on slow storage`,
      'FFMPEG_PROBE_TIMEOUT',
      { stderr: result.stderr },
    )
  }
  return { stderr: result.stderr }
}

/**
 * Run one extraction process and return its raw MJPEG stream with its diagnostics.
 * @param {object} subprocess - `ctx.subprocess` capability seam.
 * @param {string} bin - ffmpeg executable.
 * @param {string[]} args - arguments without the executable.
 * @param {{ timeoutMs: number, signal?: AbortSignal }} limits - extraction budget and cancellation.
 * @returns {Promise<{ stdout: Uint8Array, stderr: string }>} concatenated JPEG stream and `showinfo` diagnostics.
 * @throws {FfmpegRunError} on timeout, an oversized stream, or a failed process.
 */
export async function runExtraction(subprocess, bin, args, { timeoutMs, signal }) {
  const result = await runFfmpeg(subprocess, { argv: [bin, ...args], timeoutMs, signal, keepStdout: true })
  if (result.timedOut) {
    throw new FfmpegRunError(
      `ffmpeg did not finish extracting frames within ${String(timeoutMs)} ms; `
      + 'pass a shorter range (start/end), fewer max_frames, or raise the plugin timeoutMs config',
      'FFMPEG_EXTRACT_TIMEOUT',
      { stderr: result.stderr },
    )
  }
  if (result.truncated) {
    throw new FfmpegRunError(
      `the extracted frame stream exceeded ${String(MAX_STDOUT_BYTES)} bytes; lower max_frames or the frame width in the plugin config`,
      'FFMPEG_OUTPUT_TOO_LARGE',
      { stderr: result.stderr },
    )
  }
  if (result.exitCode !== 0) {
    throw new FfmpegRunError(
      `ffmpeg failed to decode the video (exit code ${String(result.exitCode)}): ${tail(result.stderr)}`,
      'FFMPEG_EXTRACT_FAILED',
      { stderr: result.stderr, exitCode: result.exitCode },
    )
  }
  return { stdout: result.stdout, stderr: result.stderr }
}

/**
 * Spawn one managed process, drain its streams, and enforce the budget.
 * @param {object} subprocess - `ctx.subprocess` capability seam.
 * @param {{ argv: string[], timeoutMs: number, signal?: AbortSignal, keepStdout: boolean }} spec - process request.
 * @returns {Promise<{ stdout: Uint8Array, stderr: string, exitCode: number | null, timedOut: boolean, truncated: boolean }>} outcome.
 */
export async function runFfmpeg(subprocess, spec) {
  const handle = spawnManaged(subprocess, spec)
  const chunks = []
  let received = 0
  let truncated = false

  if (handle.stdout !== undefined && handle.stdout !== null) {
    handle.stdout.on('data', chunk => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      received += bytes.length
      if (!spec.keepStdout) return
      if (received > MAX_STDOUT_BYTES) {
        truncated = true
        return
      }
      chunks.push(bytes)
    })
    handle.stdout.on('error', () => {})
  }

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    handle.terminate()
  }, Math.max(1, spec.timeoutMs))
  if (typeof timer.unref === 'function') timer.unref()

  let outcome
  try {
    outcome = await handle.done
  } catch (error) {
    throw new FfmpegRunError(
      `ffmpeg could not be started: ${error instanceof Error ? error.message : String(error)}`,
      'FFMPEG_SPAWN_FAILED',
    )
  } finally {
    clearTimeout(timer)
  }

  const stderr = (() => {
    try {
      return handle.collected?.stderr?.readFrom(0)?.text ?? ''
    } catch {
      return ''
    }
  })()

  return {
    stdout: Buffer.concat(truncated ? [] : chunks),
    stderr,
    exitCode: outcome?.exitCode ?? null,
    timedOut,
    truncated,
  }
}

/**
 * Start one managed child over the seam, normalizing provider throws.
 * @param {object} subprocess - `ctx.subprocess` capability seam.
 * @param {{ argv: string[], signal?: AbortSignal }} spec - spawn request.
 * @returns {any} the live handle.
 * @throws {FfmpegRunError} when the seam refuses the spec.
 */
function spawnManaged(subprocess, spec) {
  if (subprocess === undefined || subprocess === null) {
    throw new FfmpegRunError(
      'the subprocess capability is unavailable in this profile, so ffmpeg cannot run',
      'SUBPROCESS_UNAVAILABLE',
    )
  }
  try {
    return subprocess.spawn({
      argv: spec.argv,
      cwd: resolveWorkingDirectory(),
      stdio: {
        stdin: 'ignore',
        stdout: spec.keepStdout ? 'pipe' : { maxBytes: 4096 },
        stderr: { maxBytes: 32 * 1024 },
      },
      graceMs: 2000,
      ...(spec.signal === undefined ? {} : { signal: spec.signal }),
    })
  } catch (error) {
    throw new FfmpegRunError(
      `ffmpeg could not be started: ${error instanceof Error ? error.message : String(error)}`,
      'FFMPEG_SPAWN_FAILED',
    )
  }
}

/** Last non-empty stderr line, bounded for one model-facing message. */
function tail(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
  const last = lines.at(-1) ?? 'no output'
  return last.length > 400 ? `${last.slice(0, 400)}…` : last
}
