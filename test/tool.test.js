/** End-to-end tool execution: real ffmpeg, real planning, and the seam doubles. */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { createToolDefinition, OUTPUT_SCHEMA } from '../index.js'
import { createFakeCtx, createRampVideo, createTestVideo, FFMPEG_BIN } from './support/doubles.mjs'

const TEST_ROOT = new URL('../.test-tmp/', import.meta.url).pathname

/** Promise-friendly `stat` for saved-frame checks. */
const statFile = path => stat(path)

/** Build the tool definition over one fake context and config. */
function buildTool(config = {}, contextOptions = {}) {
  const world = createFakeCtx(contextOptions)
  const definition = createToolDefinition(world.ctx, { ffmpegPath: FFMPEG_BIN, ...config })
  return { definition, ...world }
}

/** One execution identity whose agent route is resolvable. */
function execWithRoute(model = 'test-model') {
  return {
    signal: undefined,
    agent: {
      options: { provider: 'test', model },
      session: { requestHeader: () => undefined },
    },
  }
}

test.before(async () => {
  await mkdir(TEST_ROOT, { recursive: true })
})

test.after(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true })
})

test('one call returns durable JPEG frames, coverage, and a renderable envelope', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'frames-'))
  const video = await createTestVideo(dir, { seconds: 6 })
  const { definition, attachments } = buildTool()

  const value = await definition.execute(
    { file_path: video, max_frames: 4, interval_sec: 1 },
    execWithRoute(),
  )

  assert.equal(value.frames.length, 4)
  assert.deepEqual(value.frames.map(frame => frame.timeSec), [0, 1, 2, 3])
  assert.equal(value.video.durationSec, 6)
  assert.equal(value.video.width, 320)
  assert.equal(value.video.height, 240)
  assert.equal(value.video.codec, 'h264')
  assert.equal(value.video.hasAudio, false)
  assert.equal(typeof value.video.bytes, 'number')
  assert.ok(value.video.bytes > 0, 'the file size is reported without another probe')
  assert.ok(value.video.bitrateKbps > 0, 'the container bitrate is reported')
  assert.equal(value.window.intervalSec, 1)
  assert.equal(value.window.coveredEndSec, 3)
  assert.equal(value.window.remainingSec, 2)
  assert.equal(value.window.nextStartSec, 4)
  assert.equal(value.frameWidth, 320)
  assert.deepEqual(value.notices, [])
  assert.deepEqual(validateJsonSchemaValue(OUTPUT_SCHEMA, value, ''), [])

  assert.equal(attachments.saved.length, 4)
  for (const frame of attachments.saved) {
    assert.equal(frame.mediaType, 'image/jpeg')
    assert.equal(frame.data[0], 0xff)
    assert.equal(frame.data[1], 0xd8)
  }

  const blocks = definition.output.render({}, value)
  assert.equal(blocks.length, 5)
  assert.equal(blocks[0].type, 'text')
  assert.match(blocks[0].text, /^<path>.*<\/path>\n<type>video-frames<\/type>/u)
  assert.match(blocks[0].text, /4 JPEG frames from a 00:06\.0 video \(320x240, 10 fps, h264, \d+ kb\/s, [\d.]+ KB, audio: no\)/u)
  assert.match(blocks[0].text, /Frames every 1 s, 320 px wide; first frame 00:00\.0, last frame 00:03\.0/u)
  assert.match(blocks[0].text, /frame 1 @ 00:00\.0; frame 2 @ 00:01\.0; frame 3 @ 00:02\.0; frame 4 @ 00:03\.0/u)
  assert.match(blocks[0].text, /Frames cover 00:00\.0–00:04\.0 \(last sample 00:03\.0\); 00:02\.0 remains/u)
  assert.match(blocks[0].text, /start=4, interval_sec=1, max_frames=4/u)
  assert.ok(!/approximate/u.test(blocks[0].text), 'exact showinfo timestamps must not be called approximate')
  for (const block of blocks.slice(1)) {
    assert.equal(block.type, 'image')
    assert.equal(block.attachment.mediaType, 'image/jpeg')
    assert.equal(block.attachment.width, 320)
  }
})

test('frame labels match the real sampled timestamps, not period starts', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'ramp-'))
  const ramp = await createRampVideo(dir, { seconds: 12 })
  const { definition } = buildTool()

  const value = await definition.execute(
    { file_path: ramp, interval_sec: 2, max_frames: 3 },
    execWithRoute(),
  )

  // `fps`-based sampling would return frames at ~1, 3, 5 s while labelling them 0, 2, 4.
  assert.deepEqual(value.frames.map(frame => frame.timeSec), [0, 2, 4])
  assert.equal(value.window.startSec, 0)
  assert.equal(value.window.coveredEndSec, 4)
  assert.equal(value.window.remainingSec, 6)
  assert.equal(value.window.nextStartSec, 6)
  assert.deepEqual(value.notices, [])
})

test('a non-zero start labels frames with absolute media times', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'seek-'))
  const ramp = await createRampVideo(dir, { seconds: 12 })
  const { definition } = buildTool()

  const value = await definition.execute(
    { file_path: ramp, start: 4, interval_sec: 2, max_frames: 3 },
    execWithRoute(),
  )

  // `-ss 4` makes ffmpeg report 0/2/4; the labels must be the absolute 4/6/8 seconds.
  assert.deepEqual(value.frames.map(frame => frame.timeSec), [4, 6, 8])
  assert.equal(value.window.startSec, 4)
  assert.equal(value.window.coveredEndSec, 8)
  assert.equal(value.window.remainingSec, 2)
  assert.equal(value.window.nextStartSec, 10)
})

test('a whole short video is covered in one call with no remainder', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'whole-'))
  const video = await createTestVideo(dir, { seconds: 2 })
  const { definition } = buildTool()

  const value = await definition.execute({ file_path: video, max_frames: 4 }, execWithRoute())
  assert.equal(value.frames.length, 4)
  assert.deepEqual(value.frames.map(frame => frame.timeSec), [0, 0.5, 1, 1.5])
  assert.equal(value.window.remainingSec, 0)
  assert.equal(value.window.nextStartSec, undefined)
  assert.match(
    definition.output.render({}, value)[0].text,
    /Frames cover the whole requested range 00:00\.0–00:02\.0 \(last sample 00:01\.5\)/u,
  )
})

test('the interval never exceeds the deployment ceiling for a long video', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'long-'))
  const video = await createTestVideo(dir, { seconds: 40, size: '160x120', rate: 5 })
  const { definition } = buildTool({ maxIntervalSec: 5 })

  const value = await definition.execute(
    { file_path: video, max_frames: 3, interval_sec: 60 },
    execWithRoute(),
  )
  assert.equal(value.window.intervalSec, 5)
  assert.deepEqual(value.frames.map(frame => frame.timeSec), [0, 5, 10])
  assert.equal(value.window.remainingSec, 25)
  assert.equal(value.notices.length, 1)
  assert.match(value.notices[0], /exceeds this deployment's 5 s maximum/u)
})

test('a single frame is called out instead of claiming full coverage', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'single-'))
  const video = await createTestVideo(dir, { seconds: 6 })
  const { definition } = buildTool()

  const value = await definition.execute(
    { file_path: video, interval_sec: 10, max_frames: 1 },
    execWithRoute(),
  )
  assert.equal(value.frames.length, 1)
  assert.equal(value.window.coveredEndSec, 0)
  assert.ok(value.notices.some(notice => /one frame represents/u.test(notice)))
  assert.match(definition.output.render({}, value)[0].text, /1 JPEG frame from a 00:06\.0 video/u)
})

test('the continuation hint keeps the requested end, interval, and frame budget', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'hint-'))
  const video = await createTestVideo(dir, { seconds: 6 })
  const { definition } = buildTool()

  const value = await definition.execute(
    { file_path: video, end: 5, interval_sec: 1, max_frames: 4 },
    execWithRoute(),
  )
  const text = definition.output.render({}, value)[0].text
  assert.equal(value.window.endSec, 5)
  assert.equal(value.window.remainingSec, 1)
  assert.match(text, /to continue the same file call video_frames with file_path="[^"]+" and start=4, end=5, interval_sec=1, max_frames=4/u)
  assert.match(text, /Frames cover 00:00\.0–00:04\.0 \(last sample 00:03\.0\); 00:01\.0 remains/u)
})

test('sheet mode returns one contact sheet with the timestamp of every tile', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'sheet-'))
  const video = await createTestVideo(dir, { seconds: 6 })
  const { definition, attachments } = buildTool()

  const value = await definition.execute(
    { file_path: video, mode: 'sheet', interval_sec: 2, max_frames: 6 },
    execWithRoute(),
  )

  assert.deepEqual(value.frames, [])
  assert.ok(value.sheet !== undefined)
  assert.deepEqual(value.sheet.tiles.map(tile => tile.timeSec), [0, 2, 4])
  assert.equal(value.sheet.cols, 3)
  assert.equal(value.sheet.rows, 1)
  assert.equal(value.sheet.attachment.mediaType, 'image/jpeg')
  assert.equal(attachments.saved.length, 1)
  assert.deepEqual(validateJsonSchemaValue(OUTPUT_SCHEMA, value, ''), [])

  const blocks = definition.output.render({}, value)
  assert.equal(blocks.length, 2)
  assert.match(blocks[0].text, /One contact sheet with 3 tiles from a 00:06\.0 video/u)
  assert.match(blocks[0].text, /Tiles are 3 per row at 320 px each, read left-to-right then top-to-bottom/u)
  assert.match(blocks[0].text, /tile 1 @ 00:00\.0; tile 2 @ 00:02\.0; tile 3 @ 00:04\.0/u)
  assert.match(blocks[0].text, /Tiles cover 00:00\.0–00:06\.0 \(last sample 00:04\.0\); 00:00\.0 remains|Tiles cover the whole requested range/u)
  assert.equal(blocks[1].type, 'image')

  const meta = definition.output.presentationMeta({}, value)
  assert.equal(meta.sheet, true)
  assert.equal(meta.images, 1)
  assert.equal(meta.tiles, 3)
  assert.equal(meta.durationSec, 6)
})

test('frames mode presentation metadata describes the returned images', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'meta-'))
  const video = await createTestVideo(dir, { seconds: 4 })
  const { definition } = buildTool()
  const value = await definition.execute({ file_path: video, max_frames: 3, interval_sec: 1 }, execWithRoute())
  const meta = definition.output.presentationMeta({}, value)
  assert.deepEqual(meta, {
    path: value.path,
    durationSec: 4,
    width: 320,
    height: 240,
    images: 3,
    sheet: false,
    saved: 0,
    cropped: false,
    startSec: 0,
    coveredEndSec: 2,
    intervalSec: 1,
    remainingSec: 1,
  })
})

test('save_to writes writable timestamped files beside the returned images', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'save-'))
  const video = await createTestVideo(dir, { seconds: 4 })
  const { definition, attachments } = buildTool({}, { cwd: TEST_ROOT })

  const value = await definition.execute(
    { file_path: video, max_frames: 3, interval_sec: 1, save_to: 'saved-frames' },
    execWithRoute(),
  )

  assert.equal(value.savedFiles.length, 3)
  assert.equal(value.savedDir, join(TEST_ROOT, 'saved-frames'))
  assert.deepEqual(value.savedFiles.map(path => path.slice(path.lastIndexOf('/') + 1)), [
    'frame_001_t00.0.jpg', 'frame_002_t01.0.jpg', 'frame_003_t02.0.jpg',
  ])
  for (const [index, path] of value.savedFiles.entries()) {
    const stat = await statFile(path)
    assert.equal(stat.mode & 0o777, 0o644, 'saved frames are ordinary writable files')
    const bytes = await readFile(path)
    assert.equal(bytes[0], 0xff)
    assert.equal(bytes[1], 0xd8)
    assert.equal(value.frames[index].path, path, 'each frame carries its saved path')
  }
  assert.equal(attachments.saved.length, 3, 'images are still attached by default')
  const text = definition.output.render({}, value)[0].text
  assert.match(text, /Saved 3 files to ".*saved-frames": frame_001_t00\.0\.jpg, frame_002_t01\.0\.jpg, frame_003_t02\.0\.jpg/u)
})

test('send_images=false keeps images out of the result and returns files only', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'nofiles-'))
  const video = await createTestVideo(dir, { seconds: 3 })
  const { definition, attachments } = buildTool({}, { cwd: TEST_ROOT })

  const value = await definition.execute(
    { file_path: video, max_frames: 2, interval_sec: 1, save_to: 'only-files', send_images: false },
    execWithRoute(),
  )

  assert.equal(value.imagesOmitted, true)
  assert.equal(attachments.saved.length, 0, 'no attachment is stored when images are omitted')
  assert.equal(value.frames.length, 2)
  for (const frame of value.frames) {
    assert.equal(frame.attachment, undefined)
    assert.ok(frame.path.endsWith('.jpg'))
  }
  const blocks = definition.output.render({}, value)
  assert.equal(blocks.length, 1, 'the result is text only')
  assert.match(blocks[0].text, /No images are attached to this result/u)
  assert.match(blocks[0].text, /Saved 2 files/u)
})

test('time, crop and zoom render one sharp source-pixel crop', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'crop-'))
  const ramp = await createRampVideo(dir, { seconds: 12 })
  const { definition } = buildTool()

  const value = await definition.execute(
    { file_path: ramp, time: 4, crop: '8,8,32,24', zoom: 2 },
    execWithRoute(),
  )

  assert.deepEqual(value.crop, { timeSec: 4, zoom: 2, x: 8, y: 8, width: 32, height: 24, outputWidth: 64 })
  assert.equal(value.frames.length, 1)
  assert.equal(value.frames[0].timeSec, 4)
  assert.equal(value.frames[0].attachment.width, 64, 'crop then zoom determines the output width')
  assert.equal(value.window.intervalSec, 0)
  const text = definition.output.render({}, value)[0].text
  assert.match(text, /1 frame from a 00:12\.0 video/u)
  assert.match(text, /frame 1 @ 00:04\.0; source crop x=8 y=8 32x24, 2× zoom, 64 px wide/u)
  assert.match(text, /This is a point sample at 00:04\.0/u)
})

test('a 10x zoom on a small region is honored and an excessive zoom is clamped', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'zoom-'))
  const ramp = await createRampVideo(dir, { seconds: 12 })
  const { definition } = buildTool()

  const sharp = await definition.execute(
    { file_path: ramp, time: 4, crop: '20,20,40,40', zoom: 10 },
    execWithRoute(),
  )
  assert.equal(sharp.crop.zoom, 10, 'a 10x zoom no longer clamps at 8')
  assert.equal(sharp.crop.outputWidth, 400)
  assert.ok(!sharp.notices.some(notice => /clamped/u.test(notice)), 'no clamp notice for a supported zoom')

  const excessive = await definition.execute(
    { file_path: ramp, time: 4, crop: '20,20,40,40', zoom: 40 },
    execWithRoute(),
  )
  assert.equal(excessive.crop.zoom, 12, 'the ceiling is now 12x')
  assert.ok(excessive.notices.some(notice => /zoom=40 was clamped to 12/u.test(notice)))
})

test('crop bounds, argument pairing, and workspace scope are enforced', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'croprefuse-'))
  const video = await createTestVideo(dir, { seconds: 4, size: '64x48' })
  const { definition } = buildTool({}, { cwd: TEST_ROOT })

  await assert.rejects(
    definition.execute({ file_path: video, crop: '10,10,20,20' }, execWithRoute()),
    error => error.code === 'INVALID_ARGS' && /crop and zoom need time/u.test(error.message),
  )
  await assert.rejects(
    definition.execute({ file_path: video, time: 1, crop: '50,10,20,20' }, execWithRoute()),
    error => error.code === 'VIDEO_CROP_OUT_OF_BOUNDS' && /exceeds the 64x48 source frame/u.test(error.message),
  )
  await assert.rejects(
    definition.execute({ file_path: video, send_images: false, interval_sec: 1 }, execWithRoute()),
    error => error.code === 'INVALID_ARGS' && /send_images=false needs save_to/u.test(error.message),
  )
  await assert.rejects(
    definition.execute({ file_path: video, save_to: '../outside' }, execWithRoute()),
    error => error.code === 'VIDEO_SAVE_OUTSIDE_WORKSPACE',
  )
  await assert.rejects(
    definition.execute({ file_path: video, time: 99 }, execWithRoute()),
    error => error.code === 'VIDEO_TIME_INVALID',
  )
  await assert.rejects(
    definition.execute({ file_path: video, time: 1, mode: 'sheet' }, execWithRoute()),
    error => error.code === 'INVALID_ARGS' && /cannot be combined with time/u.test(error.message),
  )
})

test('two saves into one directory do not overwrite earlier frames', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'twice-'))
  const video = await createTestVideo(dir, { seconds: 3 })
  const { definition } = buildTool({}, { cwd: TEST_ROOT })

  const first = await definition.execute({ file_path: video, max_frames: 2, interval_sec: 1, save_to: 'twice' }, execWithRoute())
  const second = await definition.execute({ file_path: video, max_frames: 2, interval_sec: 1, save_to: 'twice' }, execWithRoute())
  assert.equal(new Set([...first.savedFiles, ...second.savedFiles]).size, 4, 'all four files are distinct')
  for (const path of [...first.savedFiles, ...second.savedFiles]) {
    assert.equal((await statFile(path)).mode & 0o777, 0o644)
  }
})

test('an image-bearing call still clamps max_frames to the attachment cap', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'cap-'))
  const video = await createTestVideo(dir, { seconds: 40, size: '64x48', rate: 5 })
  const { definition } = buildTool()

  const value = await definition.execute(
    { file_path: video, interval_sec: 1, max_frames: 60 },
    execWithRoute(),
  )
  assert.equal(value.frames.length, 12, 'the default maxFrames caps an image-bearing result')
  assert.ok(
    value.notices.some(notice => /max_frames=60 was reduced to 12/u.test(notice) && /send_images=false/u.test(notice)),
    'the clamp is reported with the file-mode hint',
  )
})

test('a file-only call decodes past 20 frames in batches and writes them all', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'bulk-'))
  const video = await createTestVideo(dir, { seconds: 30, size: '64x48', rate: 10 })
  const { definition, attachments } = buildTool({}, { cwd: TEST_ROOT })

  const value = await definition.execute(
    { file_path: video, interval_sec: 0.5, max_frames: 40, save_to: 'bulk-frames', send_images: false },
    execWithRoute(),
  )

  assert.equal(value.frames.length, 40)
  assert.equal(value.savedFiles.length, 40)
  assert.equal(attachments.saved.length, 0, 'no attachment is stored in file-only mode')
  assert.equal(value.frames[0].timeSec, 0)
  assert.equal(value.frames[19].timeSec, 9.5, 'the first batch ends at its own last sample')
  assert.equal(value.frames[20].timeSec, 10, 'the second batch continues the timeline seamlessly')
  assert.equal(value.frames[39].timeSec, 19.5)
  assert.equal(value.savedFiles[20].slice(value.savedFiles[20].lastIndexOf('/') + 1), 'frame_021_t10.0.jpg')
  for (const path of value.savedFiles) {
    assert.equal((await statFile(path)).mode & 0o777, 0o644)
  }
  const blocks = definition.output.render({}, value)
  assert.equal(blocks.length, 1, 'file-only mode attaches no images')
  assert.match(blocks[0].text, /40 JPEG frames from a 00:30\.0 video/u)
  assert.match(blocks[0].text, /…;/u, 'a long frame list is bounded')
  assert.match(blocks[0].text, /The other 22 frames follow the same sampling/u)
})

test('a text-only route may still cut files because no image reaches it', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'textfiles-'))
  const video = await createTestVideo(dir, { seconds: 3 })
  const { definition, attachments } = buildTool({}, { cwd: TEST_ROOT, modalities: ['text'] })

  const value = await definition.execute(
    { file_path: video, interval_sec: 1, max_frames: 2, save_to: 'text-files', send_images: false },
    execWithRoute(),
  )
  assert.equal(value.imagesOmitted, true)
  assert.equal(attachments.saved.length, 0)
  assert.equal(value.savedFiles.length, 2)
})

test('a text-only model route is refused with a message the model can relay', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'textonly-'))
  const video = await createTestVideo(dir, { seconds: 2 })
  const { definition } = buildTool({}, { modalities: ['text'] })
  await assert.rejects(
    definition.execute({ file_path: video }, execWithRoute()),
    error => error.code === 'VIDEO_UNSUPPORTED_MODEL' && /tell the user to switch to an image-capable model/u.test(error.message),
  )
})

test('a missing file, a directory, and an image path are refused with distinct messages', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'refusals-'))
  const { definition } = buildTool()

  await assert.rejects(
    definition.execute({ file_path: join(dir, 'missing.mp4') }, execWithRoute()),
    error => error.code === 'VIDEO_NOT_FOUND'
      && /cannot read .*: not found/u.test(error.message)
      && /saved path from its handle text/u.test(error.message),
  )
  await assert.rejects(
    definition.execute({ file_path: dir }, execWithRoute()),
    error => error.code === 'VIDEO_NOT_A_FILE' && /not a regular file/u.test(error.message),
  )
  const image = join(dir, 'picture.png')
  await writeFile(image, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  await assert.rejects(
    definition.execute({ file_path: image }, execWithRoute()),
    error => error.code === 'VIDEO_IS_IMAGE' && /use read_image/u.test(error.message),
  )
})

test('a video above the duration limit is refused and names the limit', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'toolong-'))
  const video = await createTestVideo(dir, { seconds: 6 })
  const { definition } = buildTool({ maxDurationSec: 2 })
  await assert.rejects(
    definition.execute({ file_path: video }, execWithRoute()),
    error => error.code === 'VIDEO_TOO_LONG' && /above this deployment's 00:02\.0 limit/u.test(error.message),
  )
})

test('a range past the end of the video is refused', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'range-'))
  const video = await createTestVideo(dir, { seconds: 3 })
  const { definition } = buildTool()
  await assert.rejects(
    definition.execute({ file_path: video, start: 30 }, execWithRoute()),
    error => error.code === 'VIDEO_RANGE_INVALID' && /at or past the end/u.test(error.message),
  )
})

test('relative paths resolve against the session working directory', async () => {
  const dir = await mkdtemp(join(TEST_ROOT, 'cwd-'))
  const video = await createTestVideo(dir, { seconds: 2 })
  const { definition, fs } = buildTool({}, { cwd: dir })

  await definition.execute({ file_path: 'clip-2s.mp4', max_frames: 2, interval_sec: 1 }, execWithRoute())
  assert.equal(fs.calls[0].path, 'clip-2s.mp4')
  assert.equal(fs.calls[0].options.cwd, dir)
  assert.ok(video.endsWith('clip-2s.mp4'))
})

test('declared arguments are validated before execution', async () => {
  const { definition } = buildTool()
  await assert.rejects(
    definition.execute({}, execWithRoute()),
    error => error.code === 'INVALID_ARGS' && /file_path/u.test(error.message),
  )
  await assert.rejects(
    definition.execute({ file_path: '/tmp/a.mp4', unknown: 1 }, execWithRoute()),
    error => error.code === 'INVALID_ARGS' && /unknown argument "unknown"/u.test(error.message),
  )
  await assert.rejects(
    definition.execute({ file_path: '/tmp/a.mp4', max_frames: 1001 }, execWithRoute()),
    error => error.code === 'INVALID_ARGS' && /between 1 and 1000/u.test(error.message),
  )
  await assert.rejects(
    definition.execute({ file_path: '/tmp/a.mp4', start: 'ten' }, execWithRoute()),
    error => error.code === 'INVALID_ARGS' && /start must be a number/u.test(error.message),
  )
  await assert.rejects(
    definition.execute({ file_path: '/tmp/a.mp4', mode: 'grid' }, execWithRoute()),
    error => error.code === 'INVALID_ARGS' && /mode must be "frames"/u.test(error.message),
  )
})

test('the card summary argument is first and the schema survives projection', () => {
  const { definition } = buildTool()
  assert.deepEqual(
    Object.keys(definition.parameters.properties),
    ['file_path', 'start', 'end', 'max_frames', 'interval_sec', 'mode', 'time', 'crop', 'zoom', 'save_to', 'send_images'],
  )
  assert.deepEqual(definition.parameters.required, ['file_path'])
  assert.equal(definition.name, 'video_frames')
  assert.equal(definition.timeoutMs, 300000)
  assert.equal(definition.output.presentationMeta({}, { path: '/tmp/x.mp4' }).path, '/tmp/x.mp4')
})
