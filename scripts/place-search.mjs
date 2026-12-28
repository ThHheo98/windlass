import { haversineM } from './graph-lib.mjs'
import { snapToNetwork } from './route-lib.mjs'

// Ranked first when two places match a query equally well.
const KIND_ORDER = ['area', 'lock', 'marina', 'facility', 'winding', 'bridge']

const FACILITY_LABELS = {
  water: 'Water',
  elsan: 'Elsan',
  pumpout: 'Pump-out',
  rubbish: 'Rubbish',
  toilet: 'Toilets',
  shower: 'Showers',
}

// Well-known canal places that no single graph feature is named after. Each is
// snapped onto the nearest canal. Junctions and basins use the graph node
// where the waterways meet or end; areas are a point on the canal beside them.
// The tests check that every one lands within 300 m of the network.
export const LANDMARKS = [
  { name: 'Little Venice', detail: "Paddington Arm meets Regent's Canal", near: [-0.18283, 51.52133] },
  { name: 'Paddington Basin', detail: 'Grand Union Canal (Paddington Arm)', near: [-0.17196, 51.51868] },
  { name: 'Bulls Bridge Junction', detail: 'Grand Union main line meets Paddington Arm', near: [-0.40681, 51.49976] },
  { name: 'Cowley Peachey Junction', detail: 'Grand Union main line meets Slough Arm', near: [-0.47992, 51.51765] },
  { name: 'Slough Basin', detail: 'End of the Slough Arm', near: [-0.58864, 51.5171] },
  { name: 'Kensal Green', detail: 'Grand Union Canal (Paddington Arm)', near: [-0.2152, 51.5285] },
  { name: 'Alperton', detail: 'Grand Union Canal (Paddington Arm)', near: [-0.2995, 51.5405] },
  { name: 'Southall', detail: 'Grand Union Canal (Paddington Arm)', near: [-0.3770, 51.5195] },
  { name: 'Camden Town', detail: "Regent's Canal", near: [-0.1440, 51.5410] },
  { name: "King's Cross", detail: "Regent's Canal at Granary Square", near: [-0.1250, 51.5352] },
  { name: 'Islington Tunnel', detail: "Regent's Canal", near: [-0.1080, 51.5338] },
  { name: 'Broadway Market', detail: "Regent's Canal", near: [-0.0617, 51.5355] },
  { name: 'Victoria Park', detail: "Regent's Canal meets Hertford Union Canal", near: [-0.04369, 51.53149] },
  { name: 'Hackney Wick', detail: 'Hertford Union Canal meets Lee Navigation', near: [-0.02113, 51.542] },
  { name: 'Limehouse Basin', detail: "Regent's Canal and Limehouse Cut", near: [-0.03516, 51.51127] },
  { name: 'Tottenham Hale', detail: 'Lee Navigation', near: [-0.0560, 51.5880] },
]

// Other names people know a lock by.
const LOCK_ALIASES = { 'hampstead road lock': 'Camden Lock' }

/** Lowercase words without apostrophes or punctuation: "Acton's Lock" -> "actons lock". */
export function normalise(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** The point `atM` along an edge, measured on its surveyed length. */
function pointAlong(edge, atM) {
  const lineM = edge.coords.slice(1).reduce((sum, coord, i) => sum + haversineM(edge.coords[i], coord), 0)
  let remaining = edge.lengthM > 0 ? (atM * lineM) / edge.lengthM : atM
  for (let i = 1; i < edge.coords.length; i += 1) {
    const segmentM = haversineM(edge.coords[i - 1], edge.coords[i])
    if (segmentM > 0 && remaining <= segmentM) {
      const t = remaining / segmentM
      const [a, b] = [edge.coords[i - 1], edge.coords[i]]
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }
    remaining -= segmentM
  }
  return edge.coords.at(-1)
}

function midpoint(coords) {
  const first = coords[0]
  const last = coords.at(-1) ?? first
  return [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2]
}

/**
 * Every place on the decoded graph that can be searched for: well-known canal
 * places, locks (twin chambers once), marinas, boater facilities, named
 * winding holes and named bridges. Junctions and ends of navigation are left
 * out because they are only named after their waterway.
 */
export function buildPlaces(graph) {
  const places = []
  const add = ({ aliases = '', nameOnly = false, ...place }) => {
    if (!place.name) return
    const search = normalise(nameOnly ? `${place.name} ${aliases}` : `${place.name} ${aliases} ${place.detail}`)
    places.push({ ...place, id: places.length, search, nameSearch: normalise(`${place.name} ${aliases}`) })
  }

  for (const landmark of LANDMARKS) {
    const snap = snapToNetwork(graph, landmark.near, 300)
    if (snap) add({ kind: 'area', name: landmark.name, detail: landmark.detail, coord: snap.coord })
  }

  // Twin chambers share a name and waterway; list them once with both numbers.
  const locks = new Map()
  for (const edge of graph.edges) {
    if (!edge.lock || edge.coords.length === 0) continue
    const name = edge.lockName ?? edge.name
    const waterway = edge.waterwayName ?? edge.name ?? ''
    const key = `${normalise(name)}|${normalise(waterway)}`
    const lock = locks.get(key) ?? { name, waterway, numbers: [], coords: [] }
    if (edge.lockNumber) lock.numbers.push(edge.lockNumber)
    lock.coords.push(midpoint(edge.coords))
    locks.set(key, lock)
  }
  for (const lock of locks.values()) {
    const numbers = lock.numbers.toSorted()
    const alias = LOCK_ALIASES[normalise(lock.name)]
    add({
      kind: 'lock',
      name: lock.name,
      aliases: alias ?? '',
      detail: [
        alias,
        numbers.length === 0 ? 'Lock' : `Lock${numbers.length > 1 ? 's' : ''} ${numbers.join(' & ')}`,
        lock.waterway,
      ]
        .filter(Boolean)
        .join(' · '),
      coord: midpoint(lock.coords),
    })
  }
  for (const marina of graph.marinas ?? []) {
    add({ kind: 'marina', name: marina.name, detail: 'Marina', coord: [marina.lon, marina.lat] })
  }
  for (const site of graph.facilities ?? []) {
    add({
      kind: 'facility',
      name: site.name,
      detail: site.services.map((service) => FACILITY_LABELS[service] ?? service).join(' · '),
      coord: [site.lon, site.lat],
    })
  }
  for (const node of graph.nodes) {
    if (node.type === 'winding' && node.name) {
      add({ kind: 'winding', name: node.name, detail: 'Winding hole', coord: [node.lon, node.lat] })
    }
  }
  // A road crossing the canal twice is one bridge per waterway, listed once.
  const bridges = new Set()
  for (const edge of graph.edges) {
    for (const bridge of edge.bridges ?? []) {
      const key = `${normalise(bridge.name)}|${normalise(edge.name)}`
      if (!bridge.name || bridges.has(key)) continue
      bridges.add(key)
      add({
        kind: 'bridge',
        name: bridge.name,
        // Matched by name only, so "limehouse" doesn't list every bridge on the Limehouse Cut.
        nameOnly: true,
        detail: ['Bridge', edge.name].filter(Boolean).join(' · '),
        coord: pointAlong(edge, bridge.atM),
      })
    }
  }
  return places
}

/**
 * Places matching `query`, best first. Every word of the query must start a
 * word of the place's name or detail. Matches in the name rank above matches
 * that need the detail (such as a lock number or waterway).
 */
export function searchPlaces(places, query, limit = 8) {
  const words = normalise(query).split(' ').filter(Boolean)
  if (words.length === 0) return []
  const phrase = words.join(' ')

  const scored = []
  for (const place of places) {
    const nameText = normalise(place.name)
    const nameWords = place.nameSearch.split(' ')
    const allWords = place.search.split(' ')
    if (!words.every((word) => allWords.some((candidate) => candidate.startsWith(word)))) continue
    const inName = words.every((word) => nameWords.some((candidate) => candidate.startsWith(word)))
    const score =
      nameText === phrase || place.nameSearch === phrase
        ? 0
        : nameText.startsWith(phrase) || place.nameSearch.includes(phrase)
          ? 1
          : inName
            ? 2
            : 3
    scored.push({ place, score })
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      KIND_ORDER.indexOf(a.place.kind) - KIND_ORDER.indexOf(b.place.kind) ||
      a.place.name.length - b.place.name.length ||
      a.place.name.localeCompare(b.place.name),
  )
  return scored.slice(0, limit).map(({ place }) => place)
}

/**
 * The nearest place to `coord` within `maxM` metres, to name a point on the
 * map by. Facilities are left out: "Near Water Point, Paddington" reads oddly.
 */
export function nearestPlace(places, coord, maxM = 400) {
  let best = null
  let bestM = maxM
  for (const place of places) {
    if (place.kind === 'facility') continue
    const distanceM = haversineM(coord, place.coord)
    if (distanceM <= bestM) {
      best = place
      bestM = distanceM
    }
  }
  return best
}
