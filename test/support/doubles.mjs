/**
 * Test doubles for the capability seams one video_frames call consumes.
 * Each double mirrors the documented seam semantics the tool relies on, so the
 * suite exercises the real ffmpeg process and the real planning/parsing code.
 */

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { stat as statPath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'

const execFileAsync = promisify(execFile)


/**
 * Read the pixel dimensions declared by one JPEG's start-of-frame marker.
 * @param {Uint8Array} data - complete JPEG bytes.
 * @returns {{ width: number, height: number }} declared dimensions, or zeros when absent.
 */
export function jpegSize(data) {
  let index = 2
  while (index + 9 < data.length) {
    if (data[index] !== 0xff) {
      index += 1
      continue
    }
    const marker = data[index + 1]
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      index += 2
      continue
    }
    const length = (data[index + 2] << 8) | data[index + 3]
    const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isStartOfFrame) {
      return { height: (data[index + 5] << 8) | data[index + 6], width: (data[index + 7] << 8) | data[index + 8] }
    }
    if (length < 2) return { width: 0, height: 0 }
    index += 2 + length
  }
  return { width: 0, height: 0 }
}

/** Largest stderr the fake seam retains, mirroring the tool's collect cap. */
const STDERR_CAP = 32 * 1024

/**
 * Build a subprocess capability double backed by real child processes.
 * @returns {object} a `ctx.subprocess`-shaped object with a `running` set.
 */
export function createFakeSubprocess() {
  const running = new Set()
  return {
    running,
    spawn(spec) {
      const [bin, ...args] = spec.argv
      const child = spawn(bin, args, { cwd: spec.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: false })
      running.add(child)
      const stderrChunks = []
      let stderrBytes = 0
      let lossy = false
      child.stderr.on('data', chunk => {
        stderrBytes += chunk.length
        if (stderrBytes > STDERR_CAP) {
          lossy = true
          return
        }
        stderrChunks.push(chunk)
      })
      if (spec.stdio.stdout !== 'pipe' && child.stdout !== null) child.stdout.resume()
      const done = new Promise(resolve => {
        child.on('error', () => resolve({ exitCode: null, signal: null }))
        child.on('close', (code, signal) => {
          running.delete(child)
          resolve({ exitCode: code, signal })
        })
      })
      return {
        stdin: undefined,
        stdout: spec.stdio.stdout === 'pipe' ? child.stdout : undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stderr: {
            readFrom: () => ({
              text: Buffer.concat(stderrChunks).toString('utf8'),
              nextOffset: stderrBytes,
              lossy,
            }),
          },
        },
        done,
        terminate: () => {
          child.kill('SIGKILL')
        },
        waitForExit: () => done.then(() => true),
      }
    },
  }
}

/**
 * Build a filesystem capability double over the host filesystem.
 * @returns {object} a `ctx.fs`-shaped object.
 */
export function createFakeFs() {
  const calls = []
  return {
    calls,
    async resolve(path, options) {
      calls.push({ path, options })
      const resolved = isAbsolute(path) || options?.cwd === undefined ? path : join(options.cwd, path)
      return { targetKey: `target:${resolved}`, displayPath: resolved }
    },
    processPath(target) {
      return target.displayPath
    },
    async stat(target) {
      try {
        const info = await statPath(target.displayPath)
        const type = info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other'
        return { version: 'v1', type, size: info.size }
      } catch {
        return undefined
      }
    },
  }
}

/**
 * Build an attachment capability double that records every stored frame.
 * @returns {object} a `ctx.attachments`-shaped object with a `saved` list.
 */
export function createFakeAttachments() {
  const saved = []
  return {
    saved,
    async saveImages(inputs) {
      const refs = inputs.map(input => {
        const digest = createHash('sha256').update(input.data).digest('hex')
        const size = jpegSize(input.data)
        const ref = {
          attachmentId: `sha256:${digest}`,
          mediaType: input.mediaType,
          bytes: input.data.byteLength,
          width: size.width,
          height: size.height,
          ...(input.name === undefined ? {} : { name: input.name }),
        }
        saved.push({ ...ref, data: input.data })
        return ref
      })
      return refs
    },
  }
}

/**
 * Assemble one plugin-context double.
 * @param {{ modalities?: readonly string[], modelResolutionThrows?: boolean }} [options] - route facts for the gate.
 * @returns {object} context double plus its recorded curtains.
 */
export function createFakeCtx(options = {}) {
  const modalities = options.modalities ?? ['text', 'image']
  const subprocess = createFakeSubprocess()
  const attachments = createFakeAttachments()
  const fs = createFakeFs()
  const registrations = []
  const ctx = {
    fs,
    attachments,
    subprocess,
    registrations,
    get(name) {
      if (name === 'workingDirectory' && options.cwd !== undefined) {
        return { ensure: async () => options.cwd }
      }
      if (name === 'attachments') return attachments
      if (name === 'subprocess') return subprocess
      if (name === 'llm') {
        return {
          async resolveModelInfo() {
            if (options.modelResolutionThrows === true) throw new Error('unresolved route')
            return { provider: 'test', id: 'test-model', name: 'test-model', inputModalities: modalities }
          },
        }
      }
      return undefined
    },
    effect(factory) {
      return factory()
    },
    tools: {
      register(definition) {
        registrations.push(definition)
        return () => {}
      },
    },
  }
  return { ctx, subprocess, attachments, fs, registrations }
}

/**
 * Generate one deterministic test video with the bundled ffmpeg.
 * @param {string} directory - existing directory that receives the file.
 * @param {{ seconds?: number, size?: string, rate?: number }} [options] - clip shape.
 * @returns {Promise<string>} absolute path to the generated MP4.
 */
export async function createTestVideo(directory, options = {}) {
  const seconds = options.seconds ?? 6
  const size = options.size ?? '320x240'
  const rate = options.rate ?? 10
  await mkdir(directory, { recursive: true })
  const file = join(directory, `clip-${String(seconds)}s.mp4`)
  await execFileAsync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc=duration=${String(seconds)}:size=${size}:rate=${String(rate)}`,
    '-pix_fmt', 'yuv420p',
    file,
  ])
  return file
}

/**
 * Generate a video whose brightness rises linearly with time, so a sampled frame's
 * real timestamp can be inferred from its pixels.
 * @param {string} directory - existing directory that receives the file.
 * @param {{ seconds?: number }} [options] - clip length.
 * @returns {Promise<string>} absolute path to the generated MP4.
 */
export async function createRampVideo(directory, options = {}) {
  const seconds = options.seconds ?? 12
  await mkdir(directory, { recursive: true })
  const file = join(directory, `ramp-${String(seconds)}s.mp4`)
  await execFileAsync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=black:s=64x64:r=25:d=${String(seconds)}`,
    '-vf', `geq=lum='255*T/${String(seconds)}':cb=128:cr=128`,
    '-pix_fmt', 'yuv420p',
    file,
  ])
  return file
}

/** The bundled ffmpeg executable path, for tests that build their own fixtures. */
export const FFMPEG_BIN = ffmpegPath
