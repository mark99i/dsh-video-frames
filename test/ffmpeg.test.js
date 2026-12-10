/** ffmpeg probe parsing, argument building, executable resolution, and MJPEG framing. */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildExtractArgs,
  buildSingleFrameArgs,
  FfmpegUnavailableError,
  parseProbeOutput,
  parseShowinfoTimes,
  resolveFfmpegBin,
  splitJpegFrames,
} from '../src/ffmpeg.js'

const PROBE_NO_AUDIO = `ffmpeg version 7.0.2-static Copyright (c) 2000-2024 the FFmpeg developers
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '/tmp/clip.mp4':
  Metadata:
    major_brand     : isom
  Duration: 00:00:03.00, start: 0.000000, bitrate: 43 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 320x240 [SAR 1:1 DAR 4:3], 34 kb/s, 10 fps, 10 tbr, 10240 tbn (default)
At least one output file must be specified
`

const PROBE_WITH_AUDIO = `  Duration: 00:01:23.45, start: 0.000000, bitrate: 1200 kb/s
  Stream #0:0(und): Video: hevc (Main) (hvc1 / 0x31637668), yuv420p, 1920x1080, 29.970 fps, 29.97 tbr, 90k tbn (default)
  Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s (default)
`

test('probe parsing reads duration, size, fps, codec, and audio', () => {
  const facts = parseProbeOutput(PROBE_NO_AUDIO)
  assert.deepEqual(facts, {
    durationSec: 3,
    width: 320,
    height: 240,
    fps: 10,
    codec: 'h264',
    hasAudio: false,
    bitrateKbps: 43,
  })
})

test('probe parsing handles hour-long files, hevc, and an audio track', () => {
  const facts = parseProbeOutput(PROBE_WITH_AUDIO)
  assert.equal(facts.durationSec, 83.45)
  assert.equal(facts.width, 1920)
  assert.equal(facts.height, 1080)
  assert.equal(facts.fps, 29.97)
  assert.equal(facts.codec, 'hevc')
  assert.equal(facts.hasAudio, true)
  assert.equal(facts.bitrateKbps, 1200)
})

test('a stream without a video stream is not a video', () => {
  assert.equal(parseProbeOutput('  Duration: 00:00:10.00\n  Stream #0:0: Audio: mp3\n'), null)
  assert.equal(parseProbeOutput(''), null)
})

test('extraction arguments sample the requested window into an MJPEG pipe', () => {
  const args = buildExtractArgs({
    filePath: '/tmp/clip.mp4',
    startSec: 12,
    spanSec: 24,
    intervalSec: 2,
    width: 640,
    maxFrames: 12,
    quality: 3,
  })
  assert.equal(args[0], '-hide_banner')
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 2), ['-ss', '12'])
  assert.deepEqual(args.slice(args.indexOf('-t'), args.indexOf('-t') + 2), ['-t', '24'])
  const filter = args[args.indexOf('-vf') + 1]
  assert.match(filter, /^select='isnan\(prev_selected_t\)\+gte\(t-prev_selected_t\\,2\)',showinfo,scale=640:-2$/u)
  assert.deepEqual(args.slice(args.indexOf('-fps_mode'), args.indexOf('-fps_mode') + 2), ['-fps_mode', 'vfr'])
  assert.deepEqual(args.slice(args.indexOf('-loglevel'), args.indexOf('-loglevel') + 2), ['-loglevel', 'info'])
  assert.deepEqual(args.slice(args.indexOf('-frames:v'), args.indexOf('-frames:v') + 2), ['-frames:v', '12'])
  assert.deepEqual(args.slice(-5), ['-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'])
})

test('showinfo timestamps are read in stream order', () => {
  const stderr = 'Input #0, mov,mp4,m4a,3gp,3g2,mj2\n'
    + '[Parsed_showinfo_1 @ 0x1] n:   0 pts:      0 pts_time:0.000000\n'
    + '[Parsed_showinfo_1 @ 0x1] n:   1 pts:   2560 pts_time:2.000000\n'
    + '[Parsed_showinfo_1 @ 0x1] n:   2 pts:   5120 pts_time:4.040000\n'
  assert.deepEqual(parseShowinfoTimes(stderr), [0, 2, 4.04])
  assert.deepEqual(parseShowinfoTimes('nothing here'), [])
})

test('a single-frame command crops source pixels before scaling', () => {
  const args = buildSingleFrameArgs({
    filePath: '/tmp/clip.mp4',
    timeSec: 5.4,
    crop: { x: 448, y: 232, width: 320, height: 200 },
    zoom: 2,
    sourceWidth: 854,
    maxOutputWidth: 2048,
    quality: 3,
  })
  const filter = args[args.indexOf('-vf') + 1]
  assert.equal(filter, 'showinfo,crop=320:200:448:232,scale=640:-2')
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 2), ['-ss', '5.4'])
  assert.deepEqual(args.slice(args.indexOf('-frames:v'), args.indexOf('-frames:v') + 2), ['-frames:v', '1'])
  assert.equal(args.at(-1), 'pipe:1')
})

test('a zoom without crop scales the whole source frame up to the cap', () => {
  const args = buildSingleFrameArgs({
    filePath: '/tmp/clip.mp4',
    timeSec: 1,
    crop: undefined,
    zoom: 4,
    sourceWidth: 1920,
    maxOutputWidth: 2048,
    quality: 3,
  })
  assert.equal(args[args.indexOf('-vf') + 1], 'showinfo,scale=2048:-2')
})

test('MJPEG framing splits concatenated JPEGs and keeps the end marker', () => {
  const first = Uint8Array.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9])
  const second = Uint8Array.from([0xff, 0xd8, 0x03, 0xff, 0xd9])
  const buffer = Uint8Array.from([...first, ...second])
  const frames = splitJpegFrames(buffer)
  assert.equal(frames.length, 2)
  assert.deepEqual([...frames[0]], [...first])
  assert.deepEqual([...frames[1]], [...second])
})

test('an incomplete JPEG stream yields no frames', () => {
  assert.deepEqual(splitJpegFrames(Uint8Array.from([0xff, 0xd8, 0x01])), [])
})

test('an explicit ffmpeg path that does not exist is refused', () => {
  assert.throws(
    () => resolveFfmpegBin({ ffmpegPath: '/nonexistent/ffmpeg' }, { exists: () => false, env: {} }),
    error => error instanceof FfmpegUnavailableError && error.code === 'FFMPEG_PATH_MISSING',
  )
})

test('a missing bundled binary names the build-script remedy', () => {
  assert.throws(
    () => resolveFfmpegBin({ ffmpegPath: '' }, { exists: () => false, env: {} }),
    error => error instanceof FfmpegUnavailableError
      && error.code === 'FFMPEG_BINARY_MISSING'
      && /ffmpeg-static build script/u.test(error.message),
  )
})

test('FFMPEG_BIN is honored when it points at an existing executable', () => {
  const resolved = resolveFfmpegBin({ ffmpegPath: '' }, { exists: path => path === '/opt/ffmpeg', env: { FFMPEG_BIN: '/opt/ffmpeg' } })
  assert.equal(resolved, '/opt/ffmpeg')
})
