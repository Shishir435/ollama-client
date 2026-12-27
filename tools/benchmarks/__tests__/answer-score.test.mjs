import assert from "node:assert/strict"
import test from "node:test"
import {
  chanceOfNoGain,
  interval,
  names,
  squash
} from "../answer-quality/score.ts"

test("finds an answer as whole words, whatever its case and articles", () => {
  assert.equal(names("It was the Denver Broncos.", ["denver broncos"]), true)
  assert.equal(names("In 1066, I think", ["1066"]), true)
  assert.equal(names("In 10660", ["1066"]), false)
  assert.equal(names("not found", ["the"]), false)
})

test("matches a passage across line breaks and punctuation", () => {
  assert.ok(squash("a gold-\nplated  Bowl!").includes(squash("gold plated")))
})

test("gives the range a share most likely lies in", () => {
  const [low, high] = interval(50, 100)
  assert.ok(Math.abs(low - 0.404) < 0.001)
  assert.ok(Math.abs(high - 0.596) < 0.001)
  assert.deepEqual(interval(0, 0), [0, 1])
})

test("calls a gap real only when enough questions changed sides", () => {
  const all = (value, count) => Array.from({ length: count }, () => value)
  assert.equal(chanceOfNoGain(all(true, 9), all(true, 9)), 1)
  const three = chanceOfNoGain(all(false, 3), all(true, 3))
  assert.ok(Math.abs(three - 0.25) < 1e-12)
  assert.ok(chanceOfNoGain(all(false, 12), all(true, 12)) < 0.001)
  assert.equal(chanceOfNoGain([true, false], [false, true]), 1)
})

test("weighs thousands of changed answers", () => {
  const trade = (gained, lost) => {
    const after = Array.from({ length: gained + lost }, (_, at) => at < gained)
    return chanceOfNoGain(
      after.map((hit) => !hit),
      after
    )
  }
  assert.equal(trade(600, 600), 1)
  assert.equal(trade(5000, 5000), 1)
  /** 40 more than even is 1.13 standard deviations: about one in four. */
  assert.ok(Math.abs(trade(640, 600) - 0.268) < 0.005)
  assert.ok(trade(800, 600) < 1e-6)
})
