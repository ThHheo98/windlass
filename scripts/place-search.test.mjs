import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { decodeGraph } from './graph-codec.mjs'
import { LANDMARKS, buildPlaces, nearestPlace, normalise, searchPlaces } from './place-search.mjs'
import { snapToNetwork } from './route-lib.mjs'

const graph = decodeGraph(
  JSON.parse(readFileSync(new URL('../data/graph/graph.compact.json', import.meta.url), 'utf8')),
)
const places = buildPlaces(graph)
const names = (query) => searchPlaces(places, query).map((place) => place.name)

test('normalise drops case, apostrophes and punctuation', () => {
  assert.equal(normalise("  Acton's  Lock, (Regent’s) "), 'actons lock regents')
})

test('buildPlaces lists each lock once, with twin chambers merged', () => {
  const locks = places.filter((place) => place.kind === 'lock')
  assert.equal(new Set(locks.map((place) => `${place.name}|${place.detail}`)).size, locks.length)
  assert.equal(
    locks.find((place) => place.name === 'Hampstead Road Lock')?.detail,
    "Camden Lock · Locks 1A & 1B · Regent's Canal",
  )
  assert.ok(locks.length > 10)
  assert.ok(places.every((place) => Number.isFinite(place.coord[0]) && Number.isFinite(place.coord[1])))
})

test('every landmark is within 300 m of the canal network', () => {
  for (const landmark of LANDMARKS) {
    const snap = snapToNetwork(graph, landmark.near, 300)
    assert.ok(snap, `${landmark.name} is more than 300 m from a canal`)
  }
  assert.equal(places.filter((place) => place.kind === 'area').length, LANDMARKS.length)
})

test('searchPlaces finds well-known places and lock aliases', () => {
  assert.equal(names('little venice')[0], 'Little Venice')
  assert.equal(names('camden lock')[0], 'Hampstead Road Lock')
  assert.equal(names('bulls')[0], 'Bulls Bridge Junction')
  // Bridges match by name only, not by the waterway they cross.
  assert.ok(searchPlaces(places, 'limehouse').every((place) => place.kind !== 'bridge'))
})

test('searchPlaces matches word prefixes, ignoring apostrophes', () => {
  assert.equal(names('actons')[0], "Acton's Lock")
  assert.equal(names("acton's l")[0], "Acton's Lock")
  assert.ok(names('little ven').some((name) => /little venice/i.test(name)))
  assert.deepEqual(names(''), [])
  assert.deepEqual(names('zzzz'), [])
})

test('searchPlaces puts name matches before detail-only matches', () => {
  // "Packet Boat Marina" is named so; marinas whose detail says "Marina" come after.
  assert.equal(names('marina')[0].toLowerCase().includes('marina'), true)
  const results = searchPlaces(places, 'water point')
  assert.ok(results.length > 0)
  assert.ok(results.every((place) => place.kind === 'facility'))
})

test('nearestPlace finds the closest place within range, other than a facility', () => {
  const lock = places.find((place) => place.name === "Acton's Lock")
  assert.ok(lock)
  assert.equal(nearestPlace(places, lock.coord)?.name, "Acton's Lock")
  const water = places.find((place) => place.kind === 'facility')
  assert.notEqual(nearestPlace(places, water.coord)?.kind, 'facility')
  assert.equal(nearestPlace(places, [1.5, 52], 400), null)
})
