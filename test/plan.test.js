/** Sampling planning: the interval ceiling, window coverage, and range refusals. */

import assert from 'node:assert/strict'
import test from 'node:test'
import { extractionSpanSec, formatSeconds, planWindow, VideoRangeError } from '../src/plan.js'

test('a long video is covered by a dense window with the remainder reported', () => {
  const plan = planWindow({ durationSec: 900, maxFrames: 12, maxIntervalSec: 10 })
  assert.equal(plan.intervalSec, 10)
  assert.equal(plan.frameCount, 12)
  assert.equal(plan.startSec, 0)
  assert.equal(plan.coveredEndSec, 120)
  assert.equal(plan.remainingSec, 780)
  assert.deepEqual(plan.notices, [])
  assert.equal(extractionSpanSec(plan), 120)
})

test('a short video is sampled denser than the ceiling and fully covered', () => {
  const plan = planWindow({ durationSec: 60, maxFrames: 12, maxIntervalSec: 10 })
  assert.equal(plan.intervalSec, 5)
  assert.equal(plan.frameCount, 12)
  assert.equal(plan.coveredEndSec, 60)
  assert.equal(plan.remainingSec, 0)
})

test('a tiny video hits the half-second floor and returns fewer frames instead of duplicates', () => {
  const plan = planWindow({ durationSec: 5, maxFrames: 12, maxIntervalSec: 10 })
  assert.equal(plan.intervalSec, 0.5)
  assert.equal(plan.frameCount, 10)
  assert.equal(plan.coveredEndSec, 5)
  assert.equal(plan.remainingSec, 0)
})

test('an explicit dense interval narrows the covered window', () => {
  const plan = planWindow({ durationSec: 30, maxFrames: 12, maxIntervalSec: 10, requestedIntervalSec: 0.5 })
  assert.equal(plan.intervalSec, 0.5)
  assert.equal(plan.frameCount, 12)
  assert.equal(plan.coveredEndSec, 6)
  assert.equal(plan.remainingSec, 24)
})

test('an interval above the deployment ceiling is clamped with a notice', () => {
  const plan = planWindow({ durationSec: 600, maxFrames: 12, maxIntervalSec: 10, requestedIntervalSec: 60 })
  assert.equal(plan.intervalSec, 10)
  assert.equal(plan.notices.length, 1)
  assert.match(plan.notices[0], /exceeds this deployment's 10 s maximum/u)
})

test('an interval below the floor is clamped with a notice', () => {
  const plan = planWindow({ durationSec: 20, maxFrames: 12, maxIntervalSec: 10, requestedIntervalSec: 0.1 })
  assert.equal(plan.intervalSec, 0.5)
  assert.equal(plan.notices.length, 1)
  assert.match(plan.notices[0], /below the 0.5 s minimum/u)
})

test('a start window keeps the requested end and fills it', () => {
  const plan = planWindow({ durationSec: 200, startSec: 80, endSec: 100, maxFrames: 12, maxIntervalSec: 10 })
  assert.equal(plan.startSec, 80)
  assert.equal(plan.endSec, 100)
  assert.equal(plan.coveredEndSec, 100)
  assert.equal(plan.remainingSec, 0)
})

test('a negative start is clamped to zero with a notice', () => {
  const plan = planWindow({ durationSec: 60, startSec: -5, maxFrames: 12, maxIntervalSec: 10 })
  assert.equal(plan.startSec, 0)
  assert.match(plan.notices[0], /start must be a non-negative/u)
})

test('a start at or past the duration is refused with the duration named', () => {
  assert.throws(
    () => planWindow({ durationSec: 60, startSec: 60, maxFrames: 12, maxIntervalSec: 10 }),
    error => error instanceof VideoRangeError && /at or past the end/u.test(error.message),
  )
})

test('an end at or before the start is refused', () => {
  assert.throws(
    () => planWindow({ durationSec: 60, startSec: 30, endSec: 10, maxFrames: 12, maxIntervalSec: 10 }),
    error => error instanceof VideoRangeError && /must be greater than start/u.test(error.message),
  )
})

test('times format with tenths and hours only when needed', () => {
  assert.equal(formatSeconds(0), '00:00.0')
  assert.equal(formatSeconds(6.66), '00:06.7')
  assert.equal(formatSeconds(83.25), '01:23.3')
  assert.equal(formatSeconds(3725.4), '1:02:05.4')
})
