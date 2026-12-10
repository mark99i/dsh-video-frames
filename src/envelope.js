/** Model-facing envelope and image blocks for one video_frames result. @module dsh-video-frames/envelope */

import { formatSeconds } from './plan.js'

/** Human-readable file size for the facts sentence. */
function sizeText(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** Metadata sentence shared by every result shape. */
function videoFacts(video) {
  const audio = video.hasAudio ? 'audio: yes' : 'audio: no'
  const fps = video.fps === undefined ? 'fps unknown' : `${String(video.fps)} fps`
  const bitrate = video.bitrateKbps === undefined ? null : `${String(video.bitrateKbps)} kb/s`
  const size = sizeText(video.bytes)
  return [
    `${String(video.width)}x${String(video.height)}`,
    fps,
    video.codec,
    ...(bitrate === null ? [] : [bitrate]),
    ...(size === null ? [] : [size]),
    audio,
  ].join(', ')
}

/** One saved-file sentence, bounded so a 20-file result stays readable. */
function savedLines(value) {
  const { savedDir, savedFiles } = value
  if (savedDir === undefined || savedFiles === undefined || savedFiles.length === 0) return []
  const names = savedFiles.map(path => path.slice(path.lastIndexOf('/') + 1))
  const shown = names.slice(0, 5).join(', ')
  const more = names.length > 5 ? `, … (${String(names.length - 5)} more)` : ''
  return [
    `Saved ${String(savedFiles.length)} file${savedFiles.length === 1 ? '' : 's'} to "${savedDir}": ${shown}${more}. `
    + 'These are ordinary writable copies (mode 0644): read, crop, or delete them with file and shell tools.',
  ]
}

/** Coverage and continuation sentence for a ranged result. */
function coverageLines(value) {
  const { path, video, window } = value
  const label = value.sheet === undefined ? 'Frames' : 'Tiles'
  const last = value.sheet === undefined
    ? value.frames[value.frames.length - 1].timeSec
    : value.sheet.tiles[value.sheet.tiles.length - 1].timeSec
  const coveredThrough = window.remainingSec > 0
    ? Math.min(window.endSec, last + window.intervalSec)
    : window.endSec
  if (window.remainingSec > 0) {
    const parameters = [
      `start=${String(window.nextStartSec ?? coveredThrough)}`,
      ...(window.endSec < video.durationSec ? [`end=${String(window.endSec)}`] : []),
      `interval_sec=${String(window.intervalSec)}`,
      `max_frames=${String(value.sheet === undefined ? value.frames.length : value.sheet.tiles.length)}`,
    ]
    return [
      `${label} cover ${formatSeconds(window.startSec)}–${formatSeconds(coveredThrough)} (last sample ${formatSeconds(last)}); `
      + `${formatSeconds(window.remainingSec)} remains — to continue the same file call video_frames with `
      + `file_path="${path}" and ${parameters.join(', ')}.`,
    ]
  }
  return [
    `${label} cover the whole requested range ${formatSeconds(window.startSec)}–${formatSeconds(coveredThrough)} `
    + `(last sample ${formatSeconds(last)}).`,
  ]
}

/**
 * Build the text envelope that precedes the images.
 * @param {object} value - validated tool result value.
 * @returns {string} English model-facing text with metadata, coverage, saves, and continuation hints.
 */
export function buildEnvelopeText(value) {
  const { path, video, window, notices } = value
  const lines = [`<path>${path}</path>`, '<type>video-frames</type>', '<content>']
  if (value.crop !== undefined) {
    const crop = value.crop
    const region = crop.x === undefined
      ? `whole ${String(video.width)}x${String(video.height)} source frame`
      : `source crop x=${String(crop.x)} y=${String(crop.y)} ${String(crop.width)}x${String(crop.height)}`
    lines.push(
      `1 frame from a ${formatSeconds(video.durationSec)} video (${videoFacts(video)}).`,
      `frame 1 @ ${formatSeconds(crop.timeSec)}; ${region}, ${String(crop.zoom)}× zoom, ${String(crop.outputWidth)} px wide. `
      + 'Cropping uses source pixels, so fine print stays sharp.',
    )
    for (const notice of notices ?? []) lines.push(notice)
    lines.push(`This is a point sample at ${formatSeconds(crop.timeSec)}; nothing beyond it was sampled.`)
  } else if (value.sheet !== undefined) {
    const { sheet } = value
    const tileWidth = sheet.attachment === undefined
      ? value.frameWidth
      : Math.max(1, Math.round(sheet.attachment.width / Math.max(1, sheet.cols)))
    const tileCount = sheet.tiles.length
    lines.push(
      `One contact sheet with ${String(tileCount)} tile${tileCount === 1 ? '' : 's'} from a ${formatSeconds(video.durationSec)} video `
      + `(${videoFacts(video)}).`,
      `Tiles are ${String(sheet.cols)} per row at ${String(tileWidth)} px each, read left-to-right then top-to-bottom.`,
    )
    for (const notice of notices ?? []) lines.push(notice)
    lines.push(sheet.tiles.map((tile, index) => `tile ${String(index + 1)} @ ${formatSeconds(tile.timeSec)}`).join('; '))
    lines.push(...coverageLines(value))
  } else {
    const width = value.frames[0]?.attachment?.width ?? value.frameWidth
    const count = value.frames.length
    lines.push(
      `${String(count)} JPEG frame${count === 1 ? '' : 's'} from a ${formatSeconds(video.durationSec)} video (${videoFacts(video)}).`,
      `Frames every ${String(window.intervalSec)} s, ${String(width)} px wide; `
      + `first frame ${formatSeconds(window.startSec)}, last frame ${formatSeconds(value.window.coveredEndSec)}.`,
    )
    for (const notice of notices ?? []) lines.push(notice)
    const listing = value.frames.map((frame, index) => `frame ${String(index + 1)} @ ${formatSeconds(frame.timeSec)}`)
    if (listing.length <= 24) {
      lines.push(listing.join('; '))
    } else {
      lines.push(
        `${listing.slice(0, 12).join('; ')}; …; ${listing.slice(-6).join('; ')}`,
        `The other ${String(listing.length - 18)} frames follow the same sampling; every saved file name carries its timestamp.`,
      )
    }
    lines.push(...coverageLines(value))
  }
  lines.push(...savedLines(value))
  if (value.imagesOmitted === true) {
    lines.push('No images are attached to this result (send_images=false); use the saved files above or ask again with images.')
  }
  lines.push('</content>')
  return lines.join('\n')
}

/**
 * Project one durable reference into an image block.
 * @param {object} attachment - durable image reference carried by the value.
 * @returns {object} the image content block.
 */
function imageBlock(attachment) {
  return {
    type: 'image',
    attachment: {
      attachmentId: attachment.attachmentId,
      mediaType: attachment.mediaType,
      bytes: attachment.bytes,
      width: attachment.width,
      height: attachment.height,
      ...(attachment.name === undefined ? {} : { name: attachment.name }),
    },
  }
}

/**
 * Project the result's durable image references into image content blocks.
 * @param {object} value - validated tool result value.
 * @returns {object[]} image blocks carrying the attachment references.
 */
export function imageBlocksFromValue(value) {
  if (value.sheet !== undefined) return value.sheet.attachment === undefined ? [] : [imageBlock(value.sheet.attachment)]
  return value.frames
    .filter(frame => frame.attachment !== undefined)
    .map(frame => imageBlock(frame.attachment))
}

/**
 * Render the complete tool result: envelope text followed by the images.
 * @param {object} value - validated tool result value.
 * @returns {object[]} content blocks for the model.
 */
export function renderResult(value) {
  return [{ type: 'text', text: buildEnvelopeText(value) }, ...imageBlocksFromValue(value)]
}
