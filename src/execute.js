/** One video_frames execution: resolve, probe, extract, persist, and project. @module dsh-video-frames/execute */

import { access, chmod, mkdir, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'
import { normalizeConfig } from './config.js'
import {
  buildExtractArgs, buildSheetArgs, buildSingleFrameArgs, parseProbeOutput,
  parseShowinfoTimes, resolveFfmpegBin, sheetGrid, splitJpegFrames,
} from './ffmpeg.js'
import { extractionSpanSec, formatSeconds, planWindow, VideoRangeError } from './plan.js'
import { runExtraction, runProbe } from './run.js'

/** Raised for a request the tool refuses, with an actionable English message. */
export class VideoFramesError extends Error {
  /**
   * @param {string} message - actionable English text for the model.
   * @param {string} code - stable machine code.
   */
  constructor(message, code) {
    super(message)
    this.name = 'VideoFramesError'
    this.code = code
  }
}

/** Image extensions that belong to `read_image`, not to this tool. */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.heic', '.avif', '.ico'])

/** Hard ceiling on the zoom factor one crop call may request (the output width cap still applies). */
const MAX_ZOOM = 12

/** One error message fragment for an unknown thrown value. */
function reasonOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Round a computed second value for the stable tool value. */
function roundSeconds(value) {
  return Math.round(value * 1000) / 1000
}

/**
 * Resolve the Session's current directory for a relative path, when the profile has one.
 * @param {object} ctx - plugin context.
 * @param {object | undefined} exec - tool execution identity.
 * @returns {Promise<string | undefined>} the directory, or undefined to leave the provider default.
 */
export async function resolveSessionCwd(ctx, exec) {
  const workingDirectory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
  if (workingDirectory === undefined || workingDirectory === null || exec?.agent === undefined) return undefined
  try {
    const cwd = await workingDirectory.ensure(exec.agent, exec.signal)
    return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
  } catch {
    return undefined
  }
}

/**
 * Refuse a call whose active route cannot consume image results.
 * A route that cannot be resolved is left to the adapter instead of blocking a legitimate call.
 * @param {object} ctx - plugin context.
 * @param {object | undefined} exec - tool execution identity.
 * @returns {Promise<void>} resolves when the route may see images.
 * @throws {VideoFramesError} when the active model declares no image input.
 */
export async function assertImageCapableRoute(ctx, exec) {
  const llm = typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm
  if (llm === undefined || llm === null) return
  const agent = exec?.agent
  let routed
  try {
    routed = agent?.session?.requestHeader?.()?.config
  } catch {
    routed = undefined
  }
  const provider = routed?.provider ?? agent?.options?.provider
  const model = routed?.model ?? agent?.options?.model
  if (typeof provider !== 'string' || typeof model !== 'string') return
  let info
  try {
    info = await llm.resolveModelInfo(provider, model, exec?.signal)
  } catch {
    return
  }
  const modalities = info?.inputModalities
  if (!Array.isArray(modalities) || modalities.includes('image')) return
  throw new VideoFramesError(
    `model "${model}" does not declare image input, so it cannot see extracted frames; `
    + 'tell the user to switch to an image-capable model to inspect video',
    'VIDEO_UNSUPPORTED_MODEL',
  )
}

/**
 * Format a media time as the fixed-width token used in saved file names.
 * @param {number} seconds - media timestamp.
 * @returns {string} zero-padded `MM.S` seconds text.
 */
function fileSeconds(seconds) {
  const value = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  return value.toFixed(1).padStart(4, '0')
}

/**
 * Build the saved file name of one sampled frame.
 * @param {number} index - zero-based sample position.
 * @param {number} seconds - media timestamp.
 * @returns {string} `frame_012_t05.4.jpg`.
 */
export function frameFileName(index, seconds) {
  return `frame_${String(index + 1).padStart(3, '0')}_t${fileSeconds(seconds)}.jpg`
}

/**
 * Build the saved file name of one contact sheet.
 * @param {number} tiles - tile count.
 * @param {number} firstSec - first tile timestamp.
 * @param {number} lastSec - last tile timestamp.
 * @returns {string} `contact_sheet_16tiles_000.0-030.0.jpg`.
 */
export function sheetFileName(tiles, firstSec, lastSec) {
  return `contact_sheet_${String(tiles)}tiles_${fileSeconds(firstSec)}-${fileSeconds(lastSec)}.jpg`
}

/**
 * Build the saved file name of one crop/zoom frame.
 * @param {number} seconds - media timestamp.
 * @param {{ x: number, y: number, width: number, height: number } | undefined} crop - source region.
 * @param {number} zoom - applied scale factor.
 * @returns {string} `frame_t05.4_x448_y232_320x200_z2.jpg`.
 */
export function cropFileName(seconds, crop, zoom) {
  const parts = [`t${fileSeconds(seconds)}`]
  if (crop !== undefined) parts.push(`x${String(crop.x)}_y${String(crop.y)}_${String(crop.width)}x${String(crop.height)}`)
  if (zoom !== 1) parts.push(`z${String(zoom)}`)
  return `frame_${parts.join('_')}.jpg`
}

/**
 * Test whether one path already exists.
 * @param {string} path - absolute path.
 * @returns {Promise<boolean>} true when it can be accessed.
 */
async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * Pick a non-existing file path by suffixing `-2`, `-3`, … before the extension.
 * @param {string} directory - target directory.
 * @param {string} name - preferred leaf name.
 * @returns {Promise<string>} an unused absolute path.
 */
async function uniquePath(directory, name) {
  const candidate = join(directory, name)
  if (!await exists(candidate)) return candidate
  const dot = name.lastIndexOf('.')
  const stem = dot < 0 ? name : name.slice(0, dot)
  const extension = dot < 0 ? '' : name.slice(dot)
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const next = join(directory, `${stem}-${String(suffix)}${extension}`)
    if (!await exists(next)) return next
  }
  throw new VideoFramesError(`cannot find a free file name for "${name}" in "${directory}"`, 'VIDEO_SAVE_NAME_EXHAUSTED')
}

/**
 * Write extracted JPEGs into a workspace directory through the real filesystem.
 * Frames land with mode 0644 (the attachment store keeps its own immutable 0400
 * objects), so the model can read, crop, and delete them like ordinary files.
 * @param {object} input - seam context, target directory, and frames.
 * @param {object} input.fs - filesystem capability.
 * @param {string | undefined} input.cwd - session working directory, when known.
 * @param {string} input.saveTo - requested directory, absolute or cwd-relative.
 * @param {{ name: string, data: Uint8Array }[]} input.files - frames to write.
 * @param {AbortSignal | undefined} input.signal - cancellation.
 * @returns {Promise<{ dir: string, paths: string[] }>} the resolved directory and written paths.
 * @throws {VideoFramesError} when the directory is outside the workspace or unwritable.
 */
export async function saveFrames({ fs, cwd, saveTo, files, signal }) {
  if (files.length === 0) return { dir: '', paths: [] }
  let target
  try {
    target = await fs.resolve(saveTo, {
      ...(cwd === undefined ? {} : { cwd }),
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (error) {
    throw new VideoFramesError(`cannot use save_to "${saveTo}": ${reasonOf(error)}`, 'VIDEO_SAVE_UNRESOLVED')
  }
  const dir = fs.processPath(target)
  if (cwd !== undefined) {
    const rel = relative(cwd, dir)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      throw new VideoFramesError(
        `save_to "${saveTo}" resolves outside the session workspace (${cwd}); pass a directory inside it`,
        'VIDEO_SAVE_OUTSIDE_WORKSPACE',
      )
    }
  }
  try {
    await mkdir(dir, { recursive: true })
  } catch (error) {
    throw new VideoFramesError(`cannot create save_to directory "${dir}": ${reasonOf(error)}`, 'VIDEO_SAVE_FAILED')
  }
  const paths = []
  try {
    for (const file of files) {
      const path = await uniquePath(dir, file.name)
      await writeFile(path, file.data, { mode: 0o644 })
      await chmod(path, 0o644)
      paths.push(path)
    }
  } catch (error) {
    throw new VideoFramesError(`cannot write frames to "${dir}": ${reasonOf(error)}`, 'VIDEO_SAVE_FAILED')
  }
  return { dir, paths }
}

/**
 * Run one video_frames call.
 * @param {object} input - plugin context, config, arguments, and execution identity.
 * @param {object} input.ctx - plugin context with `fs`, `subprocess`, and `attachments`.
 * @param {Record<string, unknown>} input.config - normalized plugin config.
 * @param {object} input.args - validated arguments.
 * @param {object | undefined} input.exec - tool execution identity and cancellation.
 * @returns {Promise<object>} the validated result value.
 * @throws {VideoFramesError} for refusals with actionable text.
 */
export async function executeVideoFrames({ ctx, config, args: request, exec }) {
  const cfg = normalizeConfig(config)
  const signal = exec?.signal
  const filePath = request.file_path
  const fs = ctx?.fs
  if (fs === undefined || fs === null) {
    throw new VideoFramesError('the filesystem capability is unavailable in this profile', 'FS_UNAVAILABLE')
  }
  const attachments = ctx?.attachments ?? (typeof ctx?.get === 'function' ? ctx.get('attachments') : undefined)
  if (attachments === undefined || attachments === null) {
    throw new VideoFramesError('the attachment capability is unavailable, so extracted frames cannot be stored', 'ATTACHMENTS_UNAVAILABLE')
  }
  const subprocess = ctx?.subprocess ?? (typeof ctx?.get === 'function' ? ctx.get('subprocess') : undefined)

  const single = request.time !== undefined
  const wantsSheet = request.mode === 'sheet'
  const sendImages = request.send_images !== false
  if (!sendImages && request.save_to === undefined) {
    throw new VideoFramesError(
      'send_images=false needs save_to: with neither images nor files the call returns nothing to look at',
      'INVALID_ARGS',
    )
  }
  if (single && wantsSheet) {
    throw new VideoFramesError('mode="sheet" cannot be combined with time: a sheet covers a range, time renders one frame', 'INVALID_ARGS')
  }
  if ((request.crop !== undefined || request.zoom !== undefined) && !single) {
    throw new VideoFramesError('crop and zoom need time: they render one frame at that exact timestamp', 'INVALID_ARGS')
  }
  if (single && (request.start !== undefined || request.end !== undefined)) {
    throw new VideoFramesError('use time for one frame; start/end select a sampling range instead', 'INVALID_ARGS')
  }

  // A file-only result never carries images, so a text-only route may still use it.
  if (sendImages) await assertImageCapableRoute(ctx, exec)

  const cwd = await resolveSessionCwd(ctx, exec)
  let target
  try {
    target = await fs.resolve(filePath, {
      ...(cwd === undefined ? {} : { cwd }),
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (error) {
    throw new VideoFramesError(
      `cannot read "${filePath}": ${reasonOf(error)}; `
      + 'for an attached file pass the saved path from its handle text verbatim, otherwise check the workspace path',
      'VIDEO_PATH_UNRESOLVED',
    )
  }
  const stat = await fs.stat(target, signal)
  if (stat === undefined || stat === null) {
    throw new VideoFramesError(
      `cannot read "${target.displayPath}": not found; `
      + 'for an attached file pass the saved path from its handle text verbatim, otherwise check the workspace path',
      'VIDEO_NOT_FOUND',
    )
  }
  if (stat.type !== 'file') {
    throw new VideoFramesError(`cannot read "${target.displayPath}": it is a ${String(stat.type)}, not a regular file`, 'VIDEO_NOT_A_FILE')
  }
  if (typeof stat.size === 'number' && stat.size > cfg.maxSourceBytes) {
    throw new VideoFramesError(
      `cannot read "${target.displayPath}": ${String(stat.size)} bytes is above this deployment's ${String(cfg.maxSourceBytes)}-byte video limit; `
      + 'ask the user for a smaller file or raise the plugin maxSourceBytes config',
      'VIDEO_TOO_LARGE',
    )
  }
  const extension = extname(target.displayPath).toLowerCase()
  if (IMAGE_EXTENSIONS.has(extension)) {
    throw new VideoFramesError(
      `cannot read "${target.displayPath}" as video: it is an image; use read_image for images`,
      'VIDEO_IS_IMAGE',
    )
  }

  const processPath = fs.processPath(target)
  const bin = resolveFfmpegBin(cfg)
  const probe = await runProbe(subprocess, bin, processPath, { timeoutMs: cfg.probeTimeoutMs, signal })
  const facts = parseProbeOutput(probe.stderr)
  if (facts === null) {
    throw new VideoFramesError(
      `cannot read "${target.displayPath}" as video: ffmpeg found no decodable video stream; `
      + 'if it is an image, use read_image; otherwise the file may be corrupt or not a video',
      'VIDEO_NO_STREAM',
    )
  }
  if (facts.durationSec === null) {
    throw new VideoFramesError(
      `cannot read "${target.displayPath}": ffmpeg cannot determine the duration of this file, `
      + 'and video_frames needs a seekable, duration-bearing video',
      'VIDEO_NO_DURATION',
    )
  }
  if (facts.durationSec > cfg.maxDurationSec) {
    throw new VideoFramesError(
      `"${target.displayPath}" is ${formatSeconds(facts.durationSec)} long, above this deployment's `
      + `${formatSeconds(cfg.maxDurationSec)} limit; ask the user for a shorter clip, or raise the plugin maxDurationSec config`,
      'VIDEO_TOO_LONG',
    )
  }

  const notices = []
  let extraction
  let jpegs
  let sampleTimes
  let sheet
  let cropValue
  let intervalSec
  let endSec
  let remainingSec
  let nextStartSec
  let frameWidth

  if (single) {
    const timeSec = request.time
    if (timeSec >= facts.durationSec) {
      throw new VideoFramesError(
        `time=${String(timeSec)} is at or past the end of this video (${formatSeconds(facts.durationSec)}); pass an earlier time`,
        'VIDEO_TIME_INVALID',
      )
    }
    const crop = request.crop
    if (crop !== undefined && (crop.x + crop.width > facts.width || crop.y + crop.height > facts.height)) {
      throw new VideoFramesError(
        `crop ${String(crop.x)},${String(crop.y)} ${String(crop.width)}x${String(crop.height)} exceeds the `
        + `${String(facts.width)}x${String(facts.height)} source frame; keep x+width and y+height inside it`,
        'VIDEO_CROP_OUT_OF_BOUNDS',
      )
    }
    const requestedZoom = request.zoom ?? 1
    const zoom = Math.min(MAX_ZOOM, Math.max(0.1, requestedZoom))
    if (zoom !== requestedZoom) {
      notices.push(`zoom=${String(requestedZoom)} was clamped to ${String(zoom)}.`)
    }
    extraction = await runExtraction(subprocess, bin, buildSingleFrameArgs({
      filePath: processPath,
      timeSec,
      crop,
      zoom,
      sourceWidth: facts.width,
      maxOutputWidth: Math.max(cfg.frameWidth, 2048),
      quality: cfg.jpegQuality,
    }), { timeoutMs: cfg.timeoutMs, signal })
    jpegs = splitJpegFrames(extraction.stdout)
    if (jpegs.length !== 1) {
      throw new VideoFramesError(
        `ffmpeg decoded no single frame at ${formatSeconds(timeSec)} of "${target.displayPath}"; try a slightly earlier time`,
        'VIDEO_NO_FRAMES',
      )
    }
    const baseWidth = crop === undefined ? facts.width : crop.width
    frameWidth = Math.max(2, Math.round(Math.min(baseWidth * zoom, Math.max(cfg.frameWidth, 2048)) / 2) * 2)
    sampleTimes = [roundSeconds(timeSec)]
    intervalSec = 0
    endSec = roundSeconds(timeSec)
    remainingSec = 0
    cropValue = {
      timeSec: roundSeconds(timeSec),
      zoom: roundSeconds(zoom),
      ...(crop === undefined ? {} : { x: crop.x, y: crop.y, width: crop.width, height: crop.height }),
      outputWidth: frameWidth,
    }
    if (crop !== undefined) {
      notices.push(
        `crop reads source pixels of the ${String(facts.width)}x${String(facts.height)} frame, so fine print stays sharp.`,
      )
    }
  } else {
    const requestedFrames = request.max_frames ?? cfg.maxFrames
    // Image-bearing results are bounded by the attachment per-message cap; a
    // file-only result (`send_images=false` + save_to) has no such bound and may
    // cut a long range into many files in one call.
    const frameLimit = sendImages ? cfg.maxFrames : Math.max(cfg.maxFrames, cfg.maxSavedFrames)
    if (requestedFrames > frameLimit) {
      notices.push(sendImages
        ? `max_frames=${String(requestedFrames)} was reduced to ${String(frameLimit)}: an image-bearing result may attach at most `
          + `${String(frameLimit)} frames. Pass send_images=false with save_to to write more frames as files.`
        : `max_frames=${String(requestedFrames)} was reduced to ${String(frameLimit)}, this deployment's file-only ceiling; `
          + 'raise the maxSavedFrames config or split the range.')
    }
    let plan
    try {
      plan = planWindow({
        durationSec: facts.durationSec,
        startSec: request.start,
        endSec: request.end,
        maxFrames: Math.max(1, Math.min(frameLimit, requestedFrames)),
        maxIntervalSec: cfg.maxIntervalSec,
        requestedIntervalSec: request.interval_sec,
      })
    } catch (error) {
      if (error instanceof VideoRangeError) throw new VideoFramesError(error.message, 'VIDEO_RANGE_INVALID')
      throw error
    }

    notices.push(...plan.notices)
    const spanSec = extractionSpanSec(plan)
    const grid = wantsSheet ? sheetGrid(plan.frameCount) : undefined
    const width = facts.width > 0 ? Math.min(cfg.frameWidth, facts.width) : cfg.frameWidth
    const tileWidth = wantsSheet ? Math.max(64, Math.min(width, Math.floor(cfg.sheetMaxWidth / grid.cols))) : width
    const extractArgs = wantsSheet
      ? buildSheetArgs({
        filePath: processPath,
        startSec: plan.startSec,
        spanSec,
        intervalSec: plan.intervalSec,
        tileWidth,
        tiles: plan.frameCount,
        cols: grid.cols,
        rows: grid.rows,
        quality: cfg.jpegQuality,
      })
      : buildExtractArgs({
        filePath: processPath,
        startSec: plan.startSec,
        spanSec,
        intervalSec: plan.intervalSec,
        width,
        maxFrames: plan.frameCount,
        quality: cfg.jpegQuality,
      })
    // A file-only result may ask for more frames than one request may attach, so it
    // decodes in bounded batches (each batch fits the attachment cap) and streams
    // every batch straight to disk; image-bearing results stay one batch.
    const batchSize = sendImages ? plan.frameCount : 20
    const batches = !sendImages && plan.frameCount > batchSize
      ? Math.ceil(plan.frameCount / batchSize)
      : 1
    jpegs = []
    sampleTimes = []
    let accurate = true
    for (let batch = 0; batch < batches; batch += 1) {
      const offset = batch * batchSize
      const count = Math.min(batchSize, plan.frameCount - offset)
      const batchStart = roundSeconds(plan.startSec + offset * plan.intervalSec)
      const batchArgs = batches === 1
        ? extractArgs
        : buildExtractArgs({
          filePath: processPath,
          startSec: batchStart,
          spanSec: count * plan.intervalSec,
          intervalSec: plan.intervalSec,
          width,
          maxFrames: count,
          quality: cfg.jpegQuality,
        })
      extraction = await runExtraction(subprocess, bin, batchArgs, { timeoutMs: cfg.timeoutMs, signal })
      const batchJpegs = splitJpegFrames(extraction.stdout)
      if (batchJpegs.length === 0) {
        throw new VideoFramesError(
          `cannot show ${formatSeconds(plan.startSec)}–${formatSeconds(plan.coveredEndSec)} of "${target.displayPath}": `
          + 'ffmpeg decoded no frames from this range; try a slightly earlier start',
          'VIDEO_NO_FRAMES',
        )
      }
      jpegs.push(...batchJpegs)
      // `-ss` shifts the decoded stream to zero, so showinfo times are relative to the
      // batch start; the absolute media time is the seek offset plus the sample time.
      const batchTimes = parseShowinfoTimes(extraction.stderr)
      // A contact sheet yields one image from `count` sampled inputs, so its tile
      // timeline comes from the logged sample times rather than from the JPEG count.
      const expected = wantsSheet ? count : batchJpegs.length
      if (batchTimes.length < expected) accurate = false
      for (let index = 0; index < expected; index += 1) {
        const relative = batchTimes[index]
        sampleTimes.push(roundSeconds(Number.isFinite(relative)
          ? batchStart + relative
          : batchStart + index * plan.intervalSec))
      }
    }
    if (jpegs.length === 0) {
      throw new VideoFramesError(
        `cannot show ${formatSeconds(plan.startSec)}–${formatSeconds(plan.coveredEndSec)} of "${target.displayPath}": `
        + 'ffmpeg decoded no frames from this range; try a slightly earlier start',
        'VIDEO_NO_FRAMES',
      )
    }
    if (wantsSheet && jpegs.length !== 1) {
      throw new VideoFramesError(
        `ffmpeg produced ${String(jpegs.length)} images for one contact sheet; retry with mode="frames"`,
        'VIDEO_SHEET_FAILED',
      )
    }
    if (!accurate) {
      notices.push('frame timestamps are approximate (ffmpeg did not report exact frame times); treat them as within one interval.')
    }
    if (sampleTimes.length === 1 && !wantsSheet) {
      notices.push(
        `one frame represents ${formatSeconds(plan.endSec - plan.startSec)} of video; `
        + 'pass a smaller interval_sec or a shorter range to see more of it.',
      )
    }
    intervalSec = plan.intervalSec
    endSec = plan.endSec
    const lastSec = sampleTimes[sampleTimes.length - 1]
    nextStartSec = Math.min(plan.endSec, roundSeconds(lastSec + plan.intervalSec))
    remainingSec = Math.max(0, roundSeconds(plan.endSec - nextStartSec))
    frameWidth = wantsSheet ? tileWidth : width
    sheet = wantsSheet
      ? { cols: grid.cols, rows: grid.rows, tiles: sampleTimes.map(timeSec => ({ timeSec })) }
      : undefined
  }

  // File names carry the media timestamp (and the crop/zoom facts), so a saved
  // frame is identifiable without the tool result that produced it.
  const names = single
    ? [cropFileName(sampleTimes[0], request.crop, request.zoom ?? 1)]
    : wantsSheet
      ? [sheetFileName(sampleTimes.length, sampleTimes[0], sampleTimes[sampleTimes.length - 1])]
      : sampleTimes.map((timeSec, index) => frameFileName(index, timeSec))

  let refs = []
  if (sendImages) {
    try {
      refs = await attachments.saveImages(jpegs.map((data, index) => ({
        data,
        mediaType: 'image/jpeg',
        name: names[index],
      })))
    } catch (error) {
      throw new VideoFramesError(
        `the extracted frames could not be stored as attachments: ${reasonOf(error)}; `
        + 'lower max_frames or the frame width in the plugin config, or pass send_images=false with save_to',
        'VIDEO_FRAME_STORE_FAILED',
      )
    }
  }

  const attachmentOf = ref => ({
    attachmentId: String(ref.attachmentId),
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...(ref.name === undefined ? {} : { name: ref.name }),
  })

  let savedDir
  let savedFiles
  if (request.save_to !== undefined) {
    const saved = await saveFrames({
      fs,
      cwd,
      saveTo: request.save_to,
      files: jpegs.map((data, index) => ({ name: names[index], data })),
      signal,
    })
    savedDir = saved.dir
    savedFiles = saved.paths
  }

  const frames = single
    ? [{
      timeSec: sampleTimes[0],
      ...(savedFiles?.[0] === undefined ? {} : { path: savedFiles[0] }),
      ...(refs[0] === undefined ? {} : { attachment: attachmentOf(refs[0]) }),
    }]
    : wantsSheet
      ? []
      : sampleTimes.map((timeSec, index) => ({
        timeSec,
        ...(savedFiles?.[index] === undefined ? {} : { path: savedFiles[index] }),
        ...(refs[index] === undefined ? {} : { attachment: attachmentOf(refs[index]) }),
      }))

  if (wantsSheet && refs[0] !== undefined) sheet.attachment = attachmentOf(refs[0])

  return {
    path: target.displayPath,
    video: {
      durationSec: roundSeconds(facts.durationSec),
      width: facts.width,
      height: facts.height,
      ...(facts.fps === null ? {} : { fps: facts.fps }),
      codec: facts.codec,
      ...(facts.bitrateKbps === null ? {} : { bitrateKbps: facts.bitrateKbps }),
      ...(typeof stat.size === 'number' ? { bytes: stat.size } : {}),
      hasAudio: facts.hasAudio,
    },
    window: {
      startSec: sampleTimes[0],
      endSec,
      coveredEndSec: sampleTimes[sampleTimes.length - 1],
      intervalSec,
      remainingSec,
      ...(remainingSec > 0 && nextStartSec !== undefined ? { nextStartSec } : {}),
    },
    frameWidth,
    notices,
    frames,
    ...(sheet === undefined ? {} : { sheet }),
    ...(cropValue === undefined ? {} : { crop: cropValue }),
    ...(savedDir === undefined ? {} : { savedDir }),
    ...(savedFiles === undefined ? {} : { savedFiles }),
    ...(sendImages ? {} : { imagesOmitted: true }),
  }
}
