const ROUTE_WATERWAY_NAME =
  /^(?:grand union canal(?: - slough arm| \(paddington (?:branch|arm)\))?|regent.?s canal|islington tunnel \(regent.?s canal\)|hertford union canal|limehouse cut|(?:river )?lee navigation(?: \(hackney cut\))?|river lee)$/i
const ANCHOR_NAME = /packet boat marina|pickett.?s lock|alfie.?s lock/i
const EXCLUDED_LOCK_NAME = /thames|limehouse basin lock|bow creek|prescott/i
const SCOPE_LIMIT_LOCK_NAME = /uxbridge lock|pickett.?s lock|alfie.?s lock/i
const CRT_LOCK_CHAMBER = '010'
const CRT_MATCH_M = 40
// CRT lock chambers beside the route that are deliberately left out (SCOPE.md).
const OUT_OF_SCOPE_CRT_LOCKS = new Map([
  ['LN-001-003', 'Bow Locks lead to tidal Bow Creek'],
  ['LN-001-004', 'Bow Locks lead to tidal Bow Creek'],
  ['LB-001-007', 'Limehouse Ship Lock leads to the tidal Thames'],
])
const MARINA_ROUTE_M = 150
// CRT boater facilities further than this from the route are on other waterways.
const FACILITY_ROUTE_M = 100
// CRT assets this close together are one site: a sanitary station and the tap
// and bins at the same moorings. Their icons would overlap otherwise.
const FACILITY_SITE_M = 75
export const FACILITY_SERVICES = ['water', 'elsan', 'pumpout', 'rubbish', 'toilet', 'shower']
const FACILITY_FIELDS = {
  water: ['WATER_POINT'],
  elsan: ['ELSAN_POINT'],
  pumpout: ['PUMP_OUT_USER_OPERATED', 'PUMP_OUT_STAFF_OPERATED'],
  rubbish: ['REFUSE_DISPOSAL'],
  toilet: ['TOILET'],
  shower: ['SHOWER'],
}
const EARTH_RADIUS_M = 6_371_008.8

export function haversineM([lon1, lat1], [lon2, lat2]) {
  const radians = Math.PI / 180
  const deltaLat = (lat2 - lat1) * radians
  const deltaLon = (lon2 - lon1) * radians
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1 * radians) *
      Math.cos(lat2 * radians) *
      Math.sin(deltaLon / 2) ** 2

  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function geometryCoordinates(element) {
  if (element.type === 'node' && Number.isFinite(element.lon) && Number.isFinite(element.lat)) {
    return [[element.lon, element.lat]]
  }

  return (element.geometry ?? [])
    .filter((point) => Number.isFinite(point.lon) && Number.isFinite(point.lat))
    .map((point) => [point.lon, point.lat])
}

// Prefer OSM lock_name; some locks only carry their name in lock_ref.
function lockNameOf(way) {
  const tags = way.tags ?? {}
  if (tags.lock_name) return tags.lock_name
  return /lock/i.test(tags.lock_ref ?? '') ? tags.lock_ref : undefined
}

function isLockWay(way) {
  return way.tags?.lock === 'yes' || way.tags?.waterway === 'lock'
}

function isExcludedLock(way) {
  return (
    isLockWay(way) &&
    (EXCLUDED_LOCK_NAME.test(way.tags?.name ?? '') ||
      EXCLUDED_LOCK_NAME.test(way.tags?.lock_name ?? ''))
  )
}

function isNavigable(way) {
  return way.tags?.boat !== 'no' && way.tags?.motorboat !== 'no'
}

function isRouteWaterway(way) {
  const waterway = way.tags?.waterway
  const name = way.tags?.name ?? ''
  return (
    isNavigable(way) &&
    !isExcludedLock(way) &&
    ['canal', 'river'].includes(waterway) &&
    ROUTE_WATERWAY_NAME.test(name) &&
    (!/^river lee$/i.test(name) || waterway === 'canal')
  )
}

function lineIntersectionParameter(a, b, c, d) {
  const abX = b[0] - a[0]
  const abY = b[1] - a[1]
  const cdX = d[0] - c[0]
  const cdY = d[1] - c[1]
  const denominator = abX * cdY - abY * cdX

  if (Math.abs(denominator) < 1e-12) return null

  const acX = c[0] - a[0]
  const acY = c[1] - a[1]
  const t = (acX * cdY - acY * cdX) / denominator
  const u = (acX * abY - acY * abX) / denominator
  const epsilon = 1e-8

  return t > epsilon && t < 1 - epsilon && u > epsilon && u < 1 - epsilon
    ? t
    : null
}

function getBridges(edge, bridgeWays) {
  const bridges = []
  let alongM = 0

  for (let i = 1; i < edge.coords.length; i += 1) {
    const waterA = edge.coords[i - 1]
    const waterB = edge.coords[i]
    const segmentLengthM = haversineM(waterA, waterB)

    for (const bridge of bridgeWays) {
      for (let j = 1; j < bridge.coords.length; j += 1) {
        const t = lineIntersectionParameter(
          waterA,
          waterB,
          bridge.coords[j - 1],
          bridge.coords[j],
        )
        if (t === null) continue

        const atM = alongM + segmentLengthM * t
        const existing = bridges.find((item) => Math.abs(item.atM - atM) < 3)
        if (!existing) {
          bridges.push({ atM, name: bridge.name })
        } else if (!existing.name && bridge.name) {
          existing.name = bridge.name
        }
      }
    }
    alongM += segmentLengthM
  }

  return bridges.sort((a, b) => a.atM - b.atM)
}

function collectAnchors(elements) {
  return elements
    .filter((element) => ANCHOR_NAME.test(element.tags?.name ?? ''))
    .flatMap((element) =>
      geometryCoordinates(element).map((coords) => ({
        name: element.tags.name,
        coords,
      })),
    )
}

function findAnchor(pattern, candidates, nodes) {
  const matches = candidates.filter((candidate) => pattern.test(candidate.name))
  let closest = null

  for (const candidate of matches) {
    for (const node of nodes) {
      const distanceM = haversineM(candidate.coords, [node.lon, node.lat])
      if (!closest || distanceM < closest.distanceM) {
        closest = {
          feature: candidate.name,
          vertexId: node.id,
          distanceM,
        }
      }
    }
  }

  return closest && closest.distanceM <= 1_500 ? closest : null
}

function reachableFrom(edges, startId) {
  const adjacency = new Map()
  for (const edge of edges) {
    if (!adjacency.has(edge.a)) adjacency.set(edge.a, [])
    if (!adjacency.has(edge.b)) adjacency.set(edge.b, [])
    adjacency.get(edge.a).push(edge.b)
    adjacency.get(edge.b).push(edge.a)
  }

  const seen = new Set([startId])
  const queue = [startId]
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i]
    for (const next of adjacency.get(id) ?? []) {
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return seen
}

function countComponents(edges) {
  const adjacency = new Map()
  for (const edge of edges) {
    if (!adjacency.has(edge.a)) adjacency.set(edge.a, [])
    if (!adjacency.has(edge.b)) adjacency.set(edge.b, [])
    adjacency.get(edge.a).push(edge.b)
    adjacency.get(edge.b).push(edge.a)
  }

  const seen = new Set()
  let components = 0
  for (const id of adjacency.keys()) {
    if (seen.has(id)) continue
    components += 1
    const queue = [id]
    seen.add(id)
    for (let index = 0; index < queue.length; index += 1) {
      for (const next of adjacency.get(queue[index]) ?? []) {
        if (!seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
  }
  return components
}

/** Shortest distance from a point to any edge, using a local flat projection. */
function distanceToEdgesM(point, edges) {
  const kx = Math.cos((point[1] * Math.PI) / 180)
  let best = Infinity
  for (const edge of edges) {
    for (let i = 1; i < edge.coords.length; i += 1) {
      const a = edge.coords[i - 1]
      const b = edge.coords[i]
      const abX = (b[0] - a[0]) * kx
      const abY = b[1] - a[1]
      const lengthSq = abX * abX + abY * abY
      const t =
        lengthSq === 0
          ? 0
          : Math.max(
              0,
              Math.min(1, (((point[0] - a[0]) * kx) * abX + (point[1] - a[1]) * abY) / lengthSq),
            )
      best = Math.min(
        best,
        haversineM(point, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]),
      )
    }
  }
  return best
}

/** "Lock 17, Tottenham Lock, Eastern Side" -> { number: '17', name: 'Tottenham Lock' } */
export function parseCrtLockName(description) {
  const text = (description ?? '').trim()
  const match = /^Lock\s+(\d+[A-Z]?)\s*,\s*(.+)$/i.exec(text)
  if (!match) return { number: null, name: text }
  return { number: match[1], name: match[2].replace(/,\s*[^,]*\bside$/i, '').trim() }
}

/** CRT drops apostrophes ("Actons Lock"); borrow them back from the OSM name. */
function restoreApostrophes(crtName, osmName) {
  const osmWords = (osmName ?? '').split(/\s+/).filter((word) => /['’]/.test(word))
  return crtName
    .split(/\s+/)
    .map(
      (word) =>
        osmWords.find(
          (osmWord) =>
            osmWord.replace(/['’]/g, '').toLowerCase() === word.toLowerCase(),
        )?.replace('’', "'") ?? word,
    )
    .join(' ')
}

/**
 * Match lock edges to CRT lock chambers, closest pairs first, so twin chambers
 * pair up one to one. Matched edges take the CRT name, number and asset id.
 */
function applyCrtLocks(edges, crtLocks) {
  const chambers = (crtLocks?.features ?? []).filter(
    (feature) =>
      feature.properties?.sap_object_type === CRT_LOCK_CHAMBER &&
      feature.geometry?.type === 'Point',
  )
  const lockEdges = edges.filter((edge) => edge.lock)
  const pairs = []
  for (const edge of lockEdges) {
    const midpoint = edge.coords[Math.floor(edge.coords.length / 2)]
    for (const chamber of chambers) {
      const distanceM = haversineM(midpoint, chamber.geometry.coordinates)
      if (distanceM <= CRT_MATCH_M) pairs.push({ edge, chamber, distanceM })
    }
  }
  pairs.sort((a, b) => a.distanceM - b.distanceM)

  const matchedEdges = new Set()
  const matchedChambers = new Set()
  for (const { edge, chamber } of pairs) {
    if (matchedEdges.has(edge) || matchedChambers.has(chamber)) continue
    matchedEdges.add(edge)
    matchedChambers.add(chamber)
    const { number, name } = parseCrtLockName(chamber.properties.sap_description)
    edge.lockName = restoreApostrophes(name, edge.lockName ?? edge.name)
    if (number) edge.lockNumber = number
    edge.crtId = chamber.properties.sap_func_loc
    edge.waterwayName = chamber.properties.waterway_name
  }

  const missing = []
  const outOfScope = []
  for (const chamber of chambers) {
    if (matchedChambers.has(chamber)) continue
    if (distanceToEdgesM(chamber.geometry.coordinates, edges) > CRT_MATCH_M) continue
    const entry = {
      crtId: chamber.properties.sap_func_loc,
      description: chamber.properties.sap_description,
      waterway: chamber.properties.waterway_name,
    }
    const reason = OUT_OF_SCOPE_CRT_LOCKS.get(entry.crtId)
    if (reason) outOfScope.push({ ...entry, reason })
    else missing.push(entry)
  }

  return {
    matched: matchedEdges.size,
    lockEdges: lockEdges.length,
    unmatchedGraphLocks: lockEdges
      .filter((edge) => !matchedEdges.has(edge))
      .map((edge) => ({ id: edge.id, name: edge.lockName ?? edge.name ?? null })),
    missingCrtLocks: missing,
    outOfScopeCrtLocks: outOfScope,
  }
}

function collectMarinas(elements, edges) {
  return elements
    .filter((element) => element.tags?.leisure === 'marina' && element.tags?.name)
    .flatMap((element) => {
      const coords = geometryCoordinates(element)
      if (coords.length === 0) return []
      const nearestM = Math.min(...coords.map((point) => distanceToEdgesM(point, edges)))
      if (nearestM > MARINA_ROUTE_M) return []
      const lon = coords.reduce((sum, point) => sum + point[0], 0) / coords.length
      const lat = coords.reduce((sum, point) => sum + point[1], 0) / coords.length
      return [{ id: `${element.type}/${element.id}`, name: element.tags.name, lon, lat }]
    })
    .sort((a, b) => a.lon - b.lon)
}

// CRT descriptions are asset register names: "Water Point , Coppermill Lk".
function facilityName(description) {
  return String(description ?? '')
    .replace(/\s+,/g, ',')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Boater facilities from CRT open data that lie beside the route. Assets
 * within FACILITY_SITE_M of each other are merged into one site whose
 * services are the union of theirs; it is named and placed after the asset
 * with the most services (usually the sanitary station).
 */
export function collectFacilities(crtFacilities, edges) {
  const assets = (crtFacilities?.features ?? []).flatMap((feature) => {
    const coordinates = feature.geometry?.type === 'Point' ? feature.geometry.coordinates : null
    if (!coordinates || !Number.isFinite(coordinates[0]) || !Number.isFinite(coordinates[1])) return []
    const props = feature.properties ?? {}
    const services = FACILITY_SERVICES.filter((service) =>
      FACILITY_FIELDS[service].some((field) => props[field] === 'Yes'),
    )
    if (services.length === 0) return []
    if (distanceToEdgesM(coordinates, edges) > FACILITY_ROUTE_M) return []
    return [
      {
        crtId: props.SAP_FUNC_LOC ?? null,
        name: facilityName(props.SAP_DESCRIPTION),
        lon: coordinates[0],
        lat: coordinates[1],
        services,
      },
    ]
  })

  // Single-link grouping: an asset joins every site it is near.
  const sites = []
  for (const asset of assets) {
    const near = sites.filter((site) =>
      site.some((other) => haversineM([asset.lon, asset.lat], [other.lon, other.lat]) <= FACILITY_SITE_M),
    )
    const merged = [asset, ...near.flat()]
    for (const site of near) sites.splice(sites.indexOf(site), 1)
    sites.push(merged)
  }

  return sites
    .map((site) => {
      const members = site.toSorted((a, b) => String(a.crtId).localeCompare(String(b.crtId)))
      const main = members.reduce((best, asset) =>
        asset.services.length > best.services.length ? asset : best,
      )
      return {
        id: members.map((asset) => asset.crtId).join(','),
        name: main.name,
        lon: main.lon,
        lat: main.lat,
        services: FACILITY_SERVICES.filter((service) =>
          members.some((asset) => asset.services.includes(service)),
        ),
        crtIds: members.map((asset) => asset.crtId).filter(Boolean),
      }
    })
    .sort((a, b) => a.lon - b.lon)
}

export function buildGraph(raw, { crtLocks = null, crtFacilities = null } = {}) {
  if (!Array.isArray(raw.elements)) {
    throw new Error('OSM snapshot must contain an elements array')
  }

  const elements = raw.elements
  const allWaterways = elements.filter(
    (element) => element.type === 'way' && element.tags?.waterway,
  )
  const routeWays = allWaterways.filter(isRouteWaterway)
  const routeNodeIds = new Set(
    routeWays.flatMap((way) => (way.nodes ?? []).map(String)),
  )
  const lockWays = allWaterways.filter(
    (way) =>
      isLockWay(way) &&
      isNavigable(way) &&
      !isExcludedLock(way) &&
      (way.nodes ?? []).some((id) => routeNodeIds.has(String(id))),
  )
  const lockGateWays = allWaterways.filter(
    (way) =>
      way.tags?.waterway === 'lock_gate' &&
      (way.nodes ?? []).some((id) => routeNodeIds.has(String(id))),
  )
  const lockGateNodeIds = new Set(
    lockGateWays.flatMap((way) => (way.nodes ?? []).map(String)),
  )
  const ways = [
    ...new Map([...routeWays, ...lockWays].map((way) => [way.id, way])).values(),
  ]
  const taggedNodes = new Map(
    elements
      .filter((element) => element.type === 'node' && element.tags)
      .map((node) => [String(node.id), node]),
  )
  const wayOccurrences = new Map()
  const wayPoints = new Map()
  const vertexMeta = new Map()
  const edges = []

  for (const way of ways) {
    const coords = geometryCoordinates(way)
    if (coords.length < 2) continue

    const refs = way.nodes ?? []
    const points = coords.map((position, index) => ({
      id: refs[index] ?? `way:${way.id}:point:${index}`,
      position,
      index,
    }))
    wayPoints.set(way.id, points)
    for (const point of points) {
      const key = String(point.id)
      if (!wayOccurrences.has(key)) wayOccurrences.set(key, new Set())
      wayOccurrences.get(key).add(way.id)
    }
  }

  for (const way of ways) {
    const points = wayPoints.get(way.id)
    if (!points) continue

    const isLockChamber = way.tags?.lock === 'yes' || way.tags?.waterway === 'lock'
    const splitIndices = []
    for (const point of points) {
      const node = taggedNodes.get(String(point.id))
      const tags = node?.tags ?? {}
      const isEndpoint =
        point.index === 0 || point.index === points.length - 1
      const isLockGate =
        tags.waterway === 'lock_gate' ||
        tags.lock === 'yes' ||
        lockGateNodeIds.has(String(point.id))
      const isWinding = tags.waterway === 'turning_point'
      const isShared = (wayOccurrences.get(String(point.id))?.size ?? 0) > 1

      if (
        isEndpoint ||
        isShared ||
        isLockGate ||
        isWinding ||
        (isLockChamber && isEndpoint)
      ) {
        splitIndices.push(point.index)
        const key = String(point.id)
        const meta = vertexMeta.get(key) ?? {
          id: point.id,
          lon: point.position[0],
          lat: point.position[1],
          name: tags.name ?? way.tags?.name,
          lockGate: false,
          lockChamber: false,
          winding: false,
          shared: false,
        }
        meta.lockGate ||= isLockGate
        meta.lockChamber ||= isLockChamber && isEndpoint
        meta.winding ||= isWinding
        meta.shared ||= isShared
        meta.name ||= tags.name ?? way.tags?.name
        vertexMeta.set(key, meta)
      }
    }

    for (let index = 1; index < splitIndices.length; index += 1) {
      const startIndex = splitIndices[index - 1]
      const finishIndex = splitIndices[index]
      if (startIndex === finishIndex) continue

      const segment = points.slice(startIndex, finishIndex + 1)
      const edgeCoords = segment.map((point) => point.position)
      const edge = {
        id: `${way.id}:${startIndex}-${finishIndex}`,
        a: segment[0].id,
        b: segment.at(-1).id,
        lengthM: edgeCoords.slice(1).reduce(
          (total, position, i) =>
            total + haversineM(edgeCoords[i], position),
          0,
        ),
        lock: isLockChamber,
        ...(isLockChamber && lockNameOf(way) ? { lockName: lockNameOf(way) } : {}),
        name: way.tags?.name,
        way: way.id,
        coords: edgeCoords,
        bridges: [],
      }
      edges.push(edge)
    }
  }

  const paddingtonWayNames = /^grand union canal \(paddington (?:branch|arm)\)$/i
  const mainCanalName = /^grand union canal$/i
  const wayById = new Map(ways.map((way) => [String(way.id), way]))
  const bullsBridgeNodeIds = new Set()
  for (const way of ways.filter((candidate) =>
    paddingtonWayNames.test(candidate.tags?.name ?? ''),
  )) {
    for (const point of wayPoints.get(way.id) ?? []) {
      const sharedWays = [...(wayOccurrences.get(String(point.id)) ?? [])]
      if (
        sharedWays.some((id) =>
          mainCanalName.test(wayById.get(String(id))?.tags?.name ?? ''),
        )
      ) {
        bullsBridgeNodeIds.add(point.id)
      }
    }
  }

  const anchors = collectAnchors(elements)
  const provisionalNodes = [...vertexMeta.values()]
  const start = findAnchor(/packet boat marina/i, anchors, provisionalNodes)
  const finish = findAnchor(/pickett.?s lock|alfie.?s lock/i, anchors, provisionalNodes)
  let routeEdges = [...edges]

  // At Bulls Bridge, keep the Grand Union continuation needed to connect both endpoints.
  for (const bullsNodeId of bullsBridgeNodeIds) {
    const junctionEdges = routeEdges.filter(
      (edge) =>
        mainCanalName.test(edge.name ?? '') &&
        (String(edge.a) === String(bullsNodeId) ||
          String(edge.b) === String(bullsNodeId)),
    )

    for (const edge of junctionEdges) {
      const candidateEdges = routeEdges.filter(
        (candidate) => candidate.id !== edge.id,
      )
      const startComponent = start
        ? reachableFrom(candidateEdges, start.vertexId)
        : new Set()
      if (!finish || !startComponent.has(finish.vertexId)) continue

      routeEdges = candidateEdges
      const oppositeEnd =
        String(edge.a) === String(bullsNodeId) ? edge.b : edge.a
      if (!startComponent.has(oppositeEnd)) {
        const outsideBranch = reachableFrom(routeEdges, oppositeEnd)
        if (!outsideBranch.has(bullsNodeId)) {
          routeEdges = routeEdges.filter(
            (candidate) =>
              !outsideBranch.has(candidate.a) &&
              !outsideBranch.has(candidate.b),
          )
        }
      }
    }
  }

  // SCOPE.md ends the route at Uxbridge Lock and Pickett's Lock: keep each lock
  // and drop the waterway beyond it (Denham Deep, the Lee above Pickett's), as
  // long as both endpoints stay connected.
  if (start && finish) {
    for (const scopeLock of routeEdges.filter(
      (edge) =>
        edge.lock && SCOPE_LIMIT_LOCK_NAME.test(edge.lockName ?? edge.name ?? ''),
    )) {
      const withoutLock = routeEdges.filter((edge) => edge.id !== scopeLock.id)
      const startSide = reachableFrom(withoutLock, start.vertexId)
      const farEnd = [scopeLock.a, scopeLock.b].find((id) => !startSide.has(id))
      if (farEnd === undefined) continue

      const beyond = reachableFrom(withoutLock, farEnd)
      const trimmed = routeEdges.filter(
        (edge) =>
          edge.id === scopeLock.id || (!beyond.has(edge.a) && !beyond.has(edge.b)),
      )
      if (reachableFrom(trimmed, start.vertexId).has(finish.vertexId)) {
        routeEdges = trimmed
      }
    }
  }

  // Exclusions can leave stubs cut off from the route (such as the Thames side
  // of Limehouse Ship Lock). Keep the endpoints' network and report the rest.
  let droppedEdges = []
  if (start && finish) {
    const routeComponent = reachableFrom(routeEdges, start.vertexId)
    if (routeComponent.has(finish.vertexId)) {
      droppedEdges = routeEdges.filter((edge) => !routeComponent.has(edge.a))
      routeEdges = routeEdges.filter((edge) => routeComponent.has(edge.a))
    }
  }

  const crt = crtLocks ? applyCrtLocks(routeEdges, crtLocks) : null

  const degree = new Map()
  for (const edge of routeEdges) {
    degree.set(edge.a, (degree.get(edge.a) ?? 0) + 1)
    degree.set(edge.b, (degree.get(edge.b) ?? 0) + 1)
  }
  const retainedLockNodeIds = new Set(
    routeEdges
      .filter((edge) => edge.lock)
      .flatMap((edge) => [String(edge.a), String(edge.b)]),
  )

  const nodes = [...vertexMeta.values()]
    .filter((node) => degree.has(node.id))
    .map((node) => {
    const count = degree.get(node.id) ?? 0
    const isLock =
      node.lockGate ||
      (node.lockChamber && retainedLockNodeIds.has(String(node.id)))
    let type = 'join'
    if (isLock) type = 'lock'
    else if (node.winding) type = 'winding'
    else if (count >= 3) type = 'junction'
    else if (count <= 1) type = 'end'

    return {
      id: node.id,
      lon: node.lon,
      lat: node.lat,
      type,
      ...(node.name ? { name: node.name } : {}),
    }
  })

  const bridgeWays = elements
    .filter(
      (element) =>
        element.type === 'way' &&
        (Boolean(element.tags?.bridge && element.tags.bridge !== 'no') ||
          element.tags?.man_made === 'bridge'),
    )
    .map((way) => ({
      name: way.tags?.name,
      coords: geometryCoordinates(way),
    }))
    .filter((way) => way.coords.length >= 2)

  for (const edge of routeEdges) {
    edge.bridges = getBridges(edge, bridgeWays)
  }

  const routeNodeIdsForGraph = new Set(
    routeEdges.flatMap((edge) => [String(edge.a), String(edge.b)]),
  )
  const offLineWindings = elements
    .filter(
      (element) =>
        element.type === 'node' &&
        element.tags?.waterway === 'turning_point' &&
        !routeNodeIdsForGraph.has(String(element.id)),
    )
    .map((node) => ({
      id: node.id,
      lon: node.lon,
      lat: node.lat,
      ...(node.tags?.name ? { name: node.tags.name } : {}),
    }))
  const startComponent = start
    ? reachableFrom(routeEdges, start.vertexId)
    : new Set()
  const connected =
    start !== null &&
    finish !== null &&
    startComponent.has(finish.vertexId)
  const componentCount = countComponents(routeEdges)
  let gap = null
  if (start && finish && !connected) {
    const finishComponent = reachableFrom(routeEdges, finish.vertexId)
    let closestDistanceM = Infinity
    for (const fromId of startComponent) {
      const fromNode = nodes.find((node) => node.id === fromId)
      if (!fromNode) continue
      for (const toId of finishComponent) {
        const toNode = nodes.find((node) => node.id === toId)
        if (!toNode) continue
        const distanceM = haversineM(
          [fromNode.lon, fromNode.lat],
          [toNode.lon, toNode.lat],
        )
        if (distanceM < closestDistanceM) {
          closestDistanceM = distanceM
          gap = { from: fromNode, to: toNode, distanceM }
        }
      }
    }
  }

  return {
    graph: {
      nodes,
      edges: routeEdges,
      anchors: { start, finish },
      connected,
      componentCount,
      gap,
      offLineWindings,
      marinas: collectMarinas(elements, routeEdges),
      facilities: collectFacilities(crtFacilities, routeEdges),
    },
    summary: {
      rawWaterwayWays: allWaterways.length,
      includedWaterwayWays: new Set(routeEdges.map((edge) => String(edge.way)))
        .size,
      excludedWaterwayWays:
        allWaterways.length -
        new Set(routeEdges.map((edge) => String(edge.way))).size,
      nodesByType: Object.fromEntries(
        ['lock', 'junction', 'winding', 'end', 'join'].map((type) => [
          type,
          nodes.filter((node) => node.type === type).length,
        ]),
      ),
      edgeCount: routeEdges.length,
      componentCount,
      bridgeCount: routeEdges.reduce(
        (count, edge) => count + edge.bridges.length,
        0,
      ),
      offLineWindingCount: offLineWindings.length,
      droppedEdges: droppedEdges.map((edge) => ({
        id: edge.id,
        name: edge.name ?? null,
        lengthM: edge.lengthM,
      })),
      crt,
      start,
      finish,
      connected,
      gap,
    },
  }
}
