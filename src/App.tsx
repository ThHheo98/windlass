import { useEffect, useMemo, useRef, useState } from 'react'
import {
  LngLatBounds,
  Map,
  Marker,
  Popup,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
} from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import graphJson from '../data/graph/graph.compact.json?raw'
import { decodeGraph, type DecodedGraph, type FacilityService } from '../scripts/graph-codec.mjs'
import regionBoundary from '../data/region/london-mvp.geojson?raw'
import {
  DEFAULT_SPEED_KMH,
  LOCK_MINUTES,
  MAX_SNAP_DISTANCE_M,
  RouteError,
  findRoute,
  snapToNetwork,
  type LockSpeed,
  type LonLat,
  type Route,
  type Snap,
} from '../scripts/route-lib.mjs'
import { buildPlaces, nearestPlace } from '../scripts/place-search.mjs'
import { FACILITY_ICONS, addMapIcons, iconSize, iconUrl, type IconName } from './mapIcons'
import { useMyPosition, type PositionState } from './useMyPosition'
import { endpointLabel, type Endpoint } from './endpoint'
import { PlaceInput } from './PlaceInput'
import './App.css'

type PickTarget = 'start' | 'finish'

const LOCK_SPEEDS: { value: LockSpeed; label: string }[] = [
  { value: 'slow', label: 'Slow' },
  { value: 'medium', label: 'Medium' },
  { value: 'fast', label: 'Fast' },
]

const OFF_NETWORK_MESSAGE = `That point is more than ${MAX_SNAP_DISTANCE_M} m from a canal on the map. Tap closer to a waterway.`

function formatDuration(minutes: number) {
  const rounded = Math.round(minutes)
  const hours = Math.floor(rounded / 60)
  const mins = rounded % 60
  if (hours === 0) return `${mins} min`
  return mins === 0 ? `${hours} h` : `${hours} h ${mins} min`
}

function routeErrorMessage(error: unknown) {
  if (error instanceof RouteError) {
    if (error.code === 'start-off-network' || error.code === 'finish-off-network') {
      return OFF_NETWORK_MESSAGE
    }
    if (error.code === 'no-route') return 'No route connects these two points.'
  }
  return error instanceof Error ? error.message : String(error)
}

function routeFeatures(route: Route | null) {
  return {
    line: {
      type: 'FeatureCollection' as const,
      features: route
        ? [
            {
              type: 'Feature' as const,
              properties: {},
              geometry: { type: 'LineString' as const, coordinates: route.coords },
            },
          ]
        : [],
    },
    locks: {
      type: 'FeatureCollection' as const,
      features: (route?.locks ?? []).map((lock, index) => ({
        type: 'Feature' as const,
        properties: { name: lock.name, order: index + 1 },
        geometry: { type: 'Point' as const, coordinates: lock.coord },
      })),
    },
  }
}

/** A polygon approximating a circle of `radiusM` metres around a point. */
function circlePolygon([lon, lat]: LonLat, radiusM: number, steps = 48): LonLat[] {
  const metresPerDegreeLon = 111_320 * Math.cos((lat * Math.PI) / 180)
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = (i / steps) * 2 * Math.PI
    return [
      lon + (Math.cos(angle) * radiusM) / metresPerDegreeLon,
      lat + (Math.sin(angle) * radiusM) / 110_540,
    ] as LonLat
  })
}

type PositionFeature = {
  type: 'Feature'
  properties: Record<string, string | boolean>
  geometry: { type: 'Polygon'; coordinates: LonLat[][] } | { type: 'Point'; coordinates: LonLat }
}

/** The snapped position dot and the raw GPS accuracy circle. */
function positionFeatures(state: PositionState) {
  const features: PositionFeature[] = []
  if ('raw' in state) {
    features.push({
      type: 'Feature',
      properties: { kind: 'accuracy' },
      geometry: { type: 'Polygon', coordinates: [circlePolygon(state.raw.coord, state.raw.accuracyM)] },
    })
    // Off the canal, the dot is drawn grey at the raw fix.
    features.push({
      type: 'Feature',
      properties: {
        kind: 'dot',
        onCanal: Boolean(state.coord) && (state.status === 'tracking' || state.status === 'held'),
      },
      geometry: { type: 'Point', coordinates: state.coord ?? state.raw.coord },
    })
  }
  return { type: 'FeatureCollection' as const, features }
}

/** Phone-width screens, where the panel would cover most of the map. */
const isPhoneWidth = () => window.matchMedia('(max-width: 540px)').matches

function describePosition(state: PositionState): { text: string; tone: 'ok' | 'wait' | 'problem' } | null {
  const accuracy = 'raw' in state ? Math.round(state.raw.accuracyM) : 0
  switch (state.status) {
    case 'off':
      return null
    case 'locating':
      return { text: 'Finding your position…', tone: 'wait' }
    case 'searching':
      return { text: 'You’re not near a canal on the map yet.', tone: 'problem' }
    case 'tracking':
      return { text: `On the canal · GPS ±${accuracy} m`, tone: 'ok' }
    case 'held':
      return { text: 'Checking an unexpected GPS jump…', tone: 'wait' }
    case 'off-canal':
      return { text: 'You’re away from the canal. Showing your last position on it.', tone: 'problem' }
    case 'off-route':
      return { text: 'You’re away from the planned route. Showing your last position on it.', tone: 'problem' }
    case 'low-accuracy':
      return { text: `Waiting for a better GPS signal (±${accuracy} m)…`, tone: 'wait' }
    case 'denied':
      return {
        text: 'Location is blocked for this site. Allow it in your browser’s site settings, then try again.',
        tone: 'problem',
      }
    case 'unavailable':
      return { text: state.reason, tone: 'problem' }
  }
}

type GraphData = DecodedGraph
type GraphEdge = GraphData['edges'][number]

type FeatureProperties = Record<string, string | number | boolean | null>

setWorkerUrl(workerUrl)

const graph: GraphData = decodeGraph(JSON.parse(graphJson))
const boundary = JSON.parse(regionBoundary)
const earthRadiusM = 6_371_008.8
const routeBounds: [[number, number], [number, number]] = graph.edges.reduce(
  (bounds, edge) => {
    for (const [longitude, latitude] of edge.coords) {
      bounds[0][0] = Math.min(bounds[0][0], longitude)
      bounds[0][1] = Math.min(bounds[0][1], latitude)
      bounds[1][0] = Math.max(bounds[1][0], longitude)
      bounds[1][1] = Math.max(bounds[1][1], latitude)
    }
    return bounds
  },
  [
    [Infinity, Infinity],
    [-Infinity, -Infinity],
  ],
)

function distanceM(a: [number, number], b: [number, number]) {
  const radians = Math.PI / 180
  const deltaLat = (b[1] - a[1]) * radians
  const deltaLon = (b[0] - a[0]) * radians
  const value =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(a[1] * radians) *
      Math.cos(b[1] * radians) *
      Math.sin(deltaLon / 2) ** 2

  return 2 * earthRadiusM * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
}

// `atM` is measured on the surveyed edge length; the shipped line is simplified
// and a little shorter, so scale the distance onto it.
function pointAlongEdge(edge: GraphEdge, atM: number): [number, number] {
  let lineM = 0
  for (let index = 1; index < edge.coords.length; index += 1) {
    lineM += distanceM(edge.coords[index - 1], edge.coords[index])
  }
  if (edge.lengthM > 0) atM *= lineM / edge.lengthM
  let distanceSoFar = 0

  for (let index = 1; index < edge.coords.length; index += 1) {
    const start = edge.coords[index - 1]
    const end = edge.coords[index]
    const segmentLength = distanceM(start, end)

    if (distanceSoFar + segmentLength >= atM) {
      const fraction = (atM - distanceSoFar) / segmentLength
      return [
        start[0] + (end[0] - start[0]) * fraction,
        start[1] + (end[1] - start[1]) * fraction,
      ]
    }
    distanceSoFar += segmentLength
  }

  return edge.coords.at(-1) ?? [0, 0]
}

const edgeFeatures = graph.edges
  .filter((edge) => edge.coords.length > 1)
  .map((edge) => ({
    type: 'Feature' as const,
    properties: {
      id: edge.id,
      name: edge.lockName ?? edge.name ?? 'Unnamed waterway',
      lock: edge.lock,
      lengthM: edge.lengthM,
    },
    geometry: {
      type: 'LineString' as const,
      coordinates: edge.coords,
    },
  }))

function featureCollection<T>(features: T[]) {
  return { type: 'FeatureCollection' as const, features }
}

/** Compass bearing of an edge from its first to its last point, in degrees. */
function edgeBearing(edge: GraphEdge) {
  const [from, to] = [edge.coords[0], edge.coords.at(-1) ?? edge.coords[0]]
  const dx = (to[0] - from[0]) * Math.cos((from[1] * Math.PI) / 180)
  const dy = to[1] - from[1]
  return (Math.atan2(dx, dy) * 180) / Math.PI
}

// One symbol per lock chamber, turned to lie along the canal. The icon is
// drawn east-west (bearing 90), hence the offset.
const lockFeatures = graph.edges
  .filter((edge) => edge.lock)
  .map((edge) => {
    const name = edge.lockName ?? edge.name ?? 'Unnamed lock'
    return {
      type: 'Feature' as const,
      properties: {
        name,
        number: edge.lockNumber ?? '',
        label: edge.lockNumber ? `${edge.lockNumber} · ${name}` : name,
        waterway: edge.waterwayName ?? '',
        crtId: edge.crtId ?? '',
        rotate: edgeBearing(edge) - 90,
      },
      geometry: {
        type: 'Point' as const,
        coordinates: pointAlongEdge(edge, edge.lengthM / 2),
      },
    }
  })

const marinaFeatures = (graph.marinas ?? []).map((marina) => ({
  type: 'Feature' as const,
  properties: { id: marina.id, name: marina.name },
  geometry: { type: 'Point' as const, coordinates: [marina.lon, marina.lat] },
}))

// The services that can be shown on the map, in icon order. Toilets and
// showers only appear in a site's details.
type MapFacility = (typeof FACILITY_ICONS)[number][0]
const FACILITY_TOGGLES: { service: MapFacility; label: string }[] = [
  { service: 'water', label: 'Water points' },
  { service: 'elsan', label: 'Elsan points' },
  { service: 'pumpout', label: 'Pump-outs' },
  { service: 'rubbish', label: 'Rubbish' },
]
const FACILITY_LABELS: Record<FacilityService, string> = {
  water: 'Water',
  elsan: 'Elsan',
  pumpout: 'Pump-out',
  rubbish: 'Rubbish',
  toilet: 'Toilets',
  shower: 'Showers',
}

const facilityFeatures = (graph.facilities ?? []).map((site) => ({
  type: 'Feature' as const,
  properties: {
    id: site.id,
    name: site.name,
    services: site.services.map((service) => FACILITY_LABELS[service]).join(' · '),
    crtIds: site.crtIds.join(', '),
    ...Object.fromEntries(
      FACILITY_TOGGLES.map(({ service }) => [service, site.services.includes(service)]),
    ),
  },
  geometry: { type: 'Point' as const, coordinates: [site.lon, site.lat] },
}))

const facilityCounts = Object.fromEntries(
  FACILITY_TOGGLES.map(({ service }) => [
    service,
    (graph.facilities ?? []).filter((site) => site.services.includes(service)).length,
  ]),
) as Record<MapFacility, number>

/** Show sites with any shown service, drawn with an icon for each shown service. */
function facilityStyle(shown: Record<MapFacility, boolean>): {
  filter: ExpressionSpecification
  icon: ExpressionSpecification
} {
  const has = (service: MapFacility): ExpressionSpecification => ['==', ['get', service], true]
  return {
    filter: ['any', ...FACILITY_ICONS.filter(([service]) => shown[service]).map(([service]) => has(service))],
    icon: [
      'concat',
      'icon-facility-',
      ...FACILITY_ICONS.map(([service, key]): ExpressionSpecification | string =>
        shown[service] ? ['case', has(service), key, ''] : '',
      ),
    ],
  }
}

const CLICKABLE_LAYERS = [
  'facilities',
  'graph-locks',
  'marinas',
  'graph-nodes',
  'graph-ends',
  'graph-bridges',
  'graph-edges',
] as const

function describeFeature(
  layer: (typeof CLICKABLE_LAYERS)[number],
  properties: FeatureProperties,
) {
  const text = (key: string) => String(properties[key] ?? '')
  switch (layer) {
    case 'graph-locks':
      return {
        title: text('number') ? `Lock ${text('number')}: ${text('name')}` : text('name'),
        details: [
          text('waterway'),
          text('crtId') ? `CRT asset ${text('crtId')}` : 'Not matched to CRT data',
        ]
          .filter(Boolean)
          .join(' · '),
      }
    case 'marinas':
      return { title: text('name'), details: 'Marina' }
    case 'facilities':
      return {
        title: text('name'),
        details: [
          text('services'),
          text('crtIds')
            ? `CRT asset${text('crtIds').includes(',') ? 's' : ''} ${text('crtIds')}`
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
      }
    case 'graph-nodes':
      return {
        title: `${text('type') === 'winding' ? 'Winding hole' : 'Junction'}: ${text('name') || text('id')}`,
        details: `Graph node ${text('id')}`,
      }
    case 'graph-ends':
      return {
        title: `End of navigation: ${text('name') || text('id')}`,
        details: `Graph node ${text('id')}`,
      }
    case 'graph-bridges':
      return {
        title: `Bridge: ${text('name')}`,
        details: `Crosses ${text('edge')}${properties.atM ? ` · ${Math.round(Number(properties.atM))} m along` : ''}`,
      }
    case 'graph-edges':
      return {
        title: text('name'),
        details: `${(Number(properties.lengthM) / 1000).toFixed(2)} km${properties.lock ? ' · lock chamber' : ''}`,
      }
  }
}

function LegendIcon({ name }: { name: IconName }) {
  const { width, height } = iconSize(name)
  return <img alt="" className="legend-icon" height={height} src={iconUrl(name)} width={width} />
}

const nodeFeatures = graph.nodes.map((node) => ({
  type: 'Feature' as const,
  properties: {
    id: String(node.id),
    type: node.type,
    name: node.name ?? '',
  },
  geometry: {
    type: 'Point' as const,
    coordinates: [node.lon, node.lat],
  },
}))

const bridgeFeatures = graph.edges.flatMap((edge) =>
  edge.bridges.map((bridge, index) => ({
    type: 'Feature' as const,
    properties: {
      id: `${edge.id}:bridge:${index}`,
      name: bridge.name ?? 'Unnamed bridge',
      edge: edge.name ?? 'Unnamed waterway',
      atM: bridge.atM,
    },
    geometry: {
      type: 'Point' as const,
      coordinates: pointAlongEdge(edge, bridge.atM),
    },
  })),
)

const anchorFeatures = (
  [
    [graph.anchors.start, 'Start'],
    [graph.anchors.finish, 'Finish'],
  ] as const
).flatMap(([anchor, role]) => {
  // Node ids are their index in graph.nodes.
  const node = anchor ? graph.nodes[anchor.vertexId] : undefined
  return anchor && node
    ? [
        {
          type: 'Feature' as const,
          properties: { name: anchor.feature, role },
          geometry: { type: 'Point' as const, coordinates: [node.lon, node.lat] },
        },
      ]
    : []
})

const places = buildPlaces(graph)

/** A name for a point on the canal: the nearest place, or the waterway. */
function pointLabel(snap: Snap) {
  const near = nearestPlace(places, snap.coord, 300)
  if (near) return `Near ${near.name}`
  return snap.edge.name ?? 'Dropped pin'
}

// The network's bounds grown by about 5 km: a first fix outside this is too far
// away to be worth flying the map to.
const NEARBY_MARGIN_DEG = 0.05
function isNearNetwork([lon, lat]: LonLat) {
  return (
    lon >= routeBounds[0][0] - NEARBY_MARGIN_DEG * 1.6 &&
    lon <= routeBounds[1][0] + NEARBY_MARGIN_DEG * 1.6 &&
    lat >= routeBounds[0][1] - NEARBY_MARGIN_DEG &&
    lat <= routeBounds[1][1] + NEARBY_MARGIN_DEG
  )
}

/** Why a trip from (or to) your location can't be planned yet, if it can't. */
function myLocationProblem(state: PositionState): { text: string; tone: 'wait' | 'problem' } {
  switch (state.status) {
    case 'locating':
    case 'low-accuracy':
    case 'held':
      return { text: 'Finding your location…', tone: 'wait' }
    case 'searching':
    case 'off-canal':
    case 'off-route':
      return {
        text: `You’re more than ${MAX_SNAP_DISTANCE_M} m from a canal on the map. Choose a starting point instead.`,
        tone: 'problem',
      }
    case 'denied':
      return {
        text: 'Location is blocked for this site, so choose a starting point. To use your location, allow it in your browser’s site settings.',
        tone: 'problem',
      }
    case 'unavailable':
      return { text: `${state.reason} Choose a starting point instead.`, tone: 'problem' }
    default:
      return { text: 'Turn on your location, or choose a starting point.', tone: 'problem' }
  }
}

const graphCounts = {
  nodes: graph.nodes.length,
  edges: graph.edges.length,
  bridges: bridgeFeatures.length,
}

function App() {
  const mapContainer = useRef<HTMLDivElement>(null)
  const mapRef = useRef<Map | null>(null)
  const searchRef = useRef<HTMLElement>(null)
  const tripRef = useRef<HTMLElement>(null)
  const layersRef = useRef<HTMLDivElement>(null)
  const [showNodes, setShowNodes] = useState(true)
  const [showBridges, setShowBridges] = useState(false)
  const [showBoundary, setShowBoundary] = useState(true)
  const [showMarinas, setShowMarinas] = useState(true)
  const [showFacilities, setShowFacilities] = useState<Record<MapFacility, boolean>>({
    water: true,
    elsan: true,
    pumpout: true,
    rubbish: true,
  })
  const [mapReady, setMapReady] = useState(false)
  const [layersOpen, setLayersOpen] = useState(false)
  const [lockSpeed, setLockSpeed] = useState<LockSpeed>('medium')
  // Like a satnav, a trip starts where you are until you choose otherwise.
  const [from, setFrom] = useState<Endpoint | null>({ kind: 'me' })
  const [to, setTo] = useState<Endpoint | null>(null)
  // Your position when the trip was set up. The route isn't re-planned on every
  // GPS fix; progress along it is tracked instead.
  const [myTripCoord, setMyTripCoord] = useState<LonLat | null>(null)
  // Location starts by itself on load; its problems are only worth showing
  // once you've asked for it, or while the trip relies on it.
  const [askedForLocation, setAskedForLocation] = useState(false)
  const [picking, setPicking] = useState<PickTarget | null>(null)
  const [pickError, setPickError] = useState<string | null>(null)
  const pickingRef = useRef<PickTarget | null>(null)
  const markersRef = useRef<{ start: Marker | null; finish: Marker | null }>({
    start: null,
    finish: null,
  })
  const fittedRouteKey = useRef<string | null>(null)
  const [following, setFollowing] = useState(true)
  const followingRef = useRef(following)
  const zoomToPosition = useRef(true)
  useEffect(() => {
    followingRef.current = following
  }, [following])

  const beginPicking = (target: PickTarget | null) => {
    pickingRef.current = target
    setPicking(target)
  }

  const usesMyLocation = from?.kind === 'me' || to?.kind === 'me'
  const resolve = (endpoint: Endpoint | null) =>
    endpoint?.kind === 'me' ? myTripCoord : (endpoint?.coord ?? null)
  const start = resolve(from)
  const finish = resolve(to)
  const sameEnds = from?.kind === 'me' && to?.kind === 'me'

  const routeResult = useMemo(() => {
    if (!start || !finish || sameEnds) return null
    try {
      return { route: findRoute(graph, start, finish, { lockSpeed }), error: null }
    } catch (error) {
      return { route: null, error: routeErrorMessage(error) }
    }
  }, [start, finish, sameEnds, lockSpeed])
  const route = routeResult?.route ?? null

  // Without a planned route, a simulation replays the whole network route.
  const fallbackRoute = useMemo(() => {
    const { start: anchorStart, finish: anchorFinish } = graph.anchors
    if (!anchorStart || !anchorFinish) return null
    const [a, b] = [graph.nodes[anchorStart.vertexId], graph.nodes[anchorFinish.vertexId]]
    try {
      return findRoute(graph, [a.lon, a.lat], [b.lon, b.lat], { lockSpeed })
    } catch {
      return null
    }
  }, [lockSpeed])
  const position = useMyPosition({ graph, route, fallbackRoute, lockSpeed })
  const offCanal = ['searching', 'off-canal'].includes(position.state.status)
  const positionMessage =
    offCanal && (from?.kind === 'me' || to?.kind === 'me')
      ? ({ text: 'You’re off the canal, so the trip uses the nearest point on it.', tone: 'wait' } as const)
      : describePosition(position.state)
  const myCoord = 'coord' in position.state ? position.state.coord : null
  const rawCoord = 'raw' in position.state ? position.state.raw.coord : null
  const progress = 'progress' in position.state ? position.state.progress : undefined
  // Where a trip from your location starts: your tracked spot on the canal, or
  // the nearest canal within MAX_SNAP_DISTANCE_M if you're on the bank or at
  // home, as when tapping the map.
  const myTripStart = useMemo(
    () => myCoord ?? (rawCoord ? (snapToNetwork(graph, rawCoord)?.coord ?? null) : null),
    [myCoord, rawCoord],
  )
  const myTripStartRef = useRef(myTripStart)
  useEffect(() => {
    myTripStartRef.current = myTripStart
  }, [myTripStart])

  // A trip using your location takes your position once there is one.
  // Set during render (not in an effect) so the route appears in the same pass.
  if (usesMyLocation && !myTripCoord && myTripStart) setMyTripCoord(myTripStart)

  // Only uses setters and refs, so the map's own handlers can call it.
  const setEndpoint = (target: PickTarget, endpoint: Endpoint | null) => {
    setPickError(null)
    if (target === 'start') setFrom(endpoint)
    else setTo(endpoint)
    // A new trip from your location starts from where you are now.
    setMyTripCoord(myTripStartRef.current)
  }

  // Ask for your position straight away, so the map can open where you are.
  // Only on first load (the ref survives StrictMode's second run); later starts
  // come from the location button.
  const startPosition = position.start
  const autoStarted = useRef(false)
  useEffect(() => {
    if (autoStarted.current) return
    autoStarted.current = true
    startPosition()
  }, [startPosition])

  // Map padding that keeps a point or route clear of the cards: beside them on
  // wide screens, between the search box and the trip sheet on a phone.
  const clearOfPanel = () => {
    const container = mapRef.current?.getContainer().getBoundingClientRect()
    const padding = { top: 48, bottom: 48, left: 48, right: 80 }
    if (!container) return padding
    const search = searchRef.current?.getBoundingClientRect()
    const trip = tripRef.current?.getBoundingClientRect()
    if (isPhoneWidth()) {
      const top = (search?.bottom ?? 0) - container.top + 16
      const bottom = trip && trip.height > 0 ? container.bottom - trip.top + 16 : 48
      // Leave at least a third of the map for the route itself.
      const scale = Math.min(1, (container.height * 0.66) / (top + bottom))
      return { top: top * scale, bottom: bottom * scale, left: 24, right: 24 }
    }
    const right = Math.max(search?.right ?? 0, trip && trip.height > 0 ? trip.right : 0)
    return { ...padding, left: right - container.left + 32 }
  }

  useEffect(() => {
    if (!mapContainer.current) return

    const map = new Map({
      container: mapContainer.current,
      style: {
        version: 8,
        glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            // OSM data is ODbL; CRT lock and facility data is Open Government Licence v3.0.
            attribution:
              '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> (ODbL) · ' +
              'Lock and facility data &copy; Canal &amp; River Trust, &copy; Crown copyright and database rights, Ordnance Survey 100022432. ' +
              'Contains public sector information licensed under the ' +
              '<a href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/">Open Government Licence v3.0</a>',
          },
        },
        layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
      },
      // Start on the canal network so the first tiles fetched are the ones shown.
      bounds: routeBounds,
      fitBoundsOptions: { padding: 48 },
    })
    mapRef.current = map

    // 'style.load' fires once our inline style is parsed. 'load' would also wait
    // for the first background tiles, holding back the canal layers.
    map.once('style.load', async () => {
      await addMapIcons(map)
      // React StrictMode may have torn this map down while the icons loaded.
      if (mapRef.current !== map) return

      map.addSource('region-boundary', { type: 'geojson', data: boundary })
      map.addLayer({
        id: 'region-fill',
        type: 'fill',
        source: 'region-boundary',
        paint: {
          'fill-color': '#176b87',
          'fill-opacity': 0.1,
        },
        layout: { visibility: 'visible' },
      })
      map.addLayer({
        id: 'region-outline',
        type: 'line',
        source: 'region-boundary',
        paint: {
          'line-color': '#07516a',
          'line-width': 2,
          'line-dasharray': [2, 2],
        },
        layout: { visibility: 'visible' },
      })

      map.addSource('graph-edges', { type: 'geojson', data: featureCollection(edgeFeatures) })
      map.addLayer({
        id: 'graph-edges',
        type: 'line',
        source: 'graph-edges',
        paint: {
          'line-color': '#006d77',
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2, 13, 5],
          'line-opacity': 0.92,
        },
        layout: { 'line-cap': 'round', 'line-join': 'round' },
      })

      const emptyRoute = routeFeatures(null)
      map.addSource('route-line', { type: 'geojson', data: emptyRoute.line })
      map.addLayer({
        id: 'route-casing',
        type: 'line',
        source: 'route-line',
        paint: {
          'line-color': '#fff',
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 7, 13, 13],
          'line-opacity': 0.95,
        },
        layout: { 'line-cap': 'round', 'line-join': 'round' },
      })
      map.addLayer({
        id: 'route-line',
        type: 'line',
        source: 'route-line',
        paint: {
          'line-color': '#1c4fd6',
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 4, 13, 8],
        },
        layout: { 'line-cap': 'round', 'line-join': 'round' },
      })

      // A blue ring under each lock symbol the route passes through.
      map.addSource('route-locks', { type: 'geojson', data: emptyRoute.locks })
      map.addLayer({
        id: 'route-locks',
        type: 'circle',
        source: 'route-locks',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 9, 14, 15],
          'circle-color': 'rgba(28, 79, 214, 0.18)',
          'circle-stroke-color': '#1c4fd6',
          'circle-stroke-width': 2.5,
        },
      })

      map.addSource('graph-nodes', { type: 'geojson', data: featureCollection(nodeFeatures) })
      map.addLayer({
        id: 'graph-ends',
        type: 'circle',
        source: 'graph-nodes',
        filter: ['==', ['get', 'type'], 'end'],
        paint: {
          'circle-radius': 4,
          'circle-color': '#172a3a',
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 1.5,
        },
      })

      map.addSource('graph-bridges', { type: 'geojson', data: featureCollection(bridgeFeatures) })
      map.addLayer({
        id: 'graph-bridges',
        type: 'symbol',
        source: 'graph-bridges',
        minzoom: 11,
        layout: {
          'icon-image': 'icon-bridge',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.7, 15, 1.1],
          'icon-allow-overlap': true,
          visibility: 'none',
        },
      })

      map.addLayer({
        id: 'graph-nodes',
        type: 'symbol',
        source: 'graph-nodes',
        filter: ['in', ['get', 'type'], ['literal', ['junction', 'winding']]],
        layout: {
          'icon-image': ['concat', 'icon-', ['get', 'type']],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 14, 1.1],
          'icon-allow-overlap': true,
        },
      })

      map.addSource('graph-locks', { type: 'geojson', data: featureCollection(lockFeatures) })
      map.addLayer({
        id: 'graph-locks',
        type: 'symbol',
        source: 'graph-locks',
        layout: {
          'icon-image': 'icon-lock',
          'icon-rotate': ['get', 'rotate'],
          'icon-rotation-alignment': 'map',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 14, 1.2],
          'icon-allow-overlap': true,
          'text-field': ['step', ['zoom'], '', 13, ['get', 'label']],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          'text-offset': [0, 1.3],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': '#7a2414',
          'text-halo-color': '#fff',
          'text-halo-width': 1.5,
        },
      })

      map.addSource('marinas', { type: 'geojson', data: featureCollection(marinaFeatures) })
      map.addLayer({
        id: 'marinas',
        type: 'symbol',
        source: 'marinas',
        layout: {
          'icon-image': 'icon-marina',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.75, 14, 1.15],
          'icon-allow-overlap': true,
          'text-field': ['step', ['zoom'], '', 12, ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          'text-offset': [0, 1.2],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': '#123d73',
          'text-halo-color': '#fff',
          'text-halo-width': 1.5,
        },
      })

      map.addSource('facilities', { type: 'geojson', data: featureCollection(facilityFeatures) })
      map.addLayer({
        id: 'facilities',
        type: 'symbol',
        source: 'facilities',
        layout: {
          'icon-image': 'icon-facility-w',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.75, 14, 1.1],
          'icon-allow-overlap': true,
          // Beside the canal rather than on it, clear of lock symbols.
          'icon-anchor': 'left',
          'icon-offset': [6, 0],
        },
      })

      map.addSource('graph-anchors', { type: 'geojson', data: featureCollection(anchorFeatures) })
      map.addLayer({
        id: 'graph-anchor-labels',
        type: 'symbol',
        source: 'graph-anchors',
        layout: {
          'text-field': ['get', 'name'],
          'text-size': 12,
          'text-offset': [0, 1.6],
          'text-anchor': 'top',
          'text-font': ['Noto Sans Regular'],
        },
        paint: {
          'text-color': '#172a3a',
          'text-halo-color': '#fff',
          'text-halo-width': 1.5,
        },
      })

      map.addSource('my-position', { type: 'geojson', data: positionFeatures({ status: 'off' }) })
      map.addLayer({
        id: 'my-accuracy',
        type: 'fill',
        source: 'my-position',
        filter: ['==', ['get', 'kind'], 'accuracy'],
        paint: { 'fill-color': '#228be6', 'fill-opacity': 0.12 },
      })
      map.addLayer({
        id: 'my-accuracy-outline',
        type: 'line',
        source: 'my-position',
        filter: ['==', ['get', 'kind'], 'accuracy'],
        paint: { 'line-color': '#228be6', 'line-opacity': 0.45, 'line-width': 1 },
      })
      map.addLayer({
        id: 'my-position',
        type: 'circle',
        source: 'my-position',
        filter: ['==', ['get', 'kind'], 'dot'],
        paint: {
          'circle-radius': 8,
          'circle-color': ['case', ['boolean', ['get', 'onCanal'], false], '#228be6', '#868e96'],
          'circle-stroke-color': '#fff',
          'circle-stroke-width': 3,
        },
      })
      // Panning the map stops it following your position.
      map.on('dragstart', () => {
        if (followingRef.current) setFollowing(false)
      })

      // One handler for every clickable layer, so only the top-most feature under
      // the pointer (a lock symbol rather than the canal beneath it) opens a popup.
      // The popup is closed here rather than with closeOnClick, whose own click
      // listener would otherwise close a popup this handler has just reopened.
      const popup = new Popup({ closeButton: true, closeOnClick: false })

      // On touch screens MapLibre cancels the browser's tap-to-click, so 'click'
      // never fires and tapping the map would do nothing. Turn a quick, still,
      // one-finger tap into a map click. Some browsers still send their own click
      // afterwards; that one is ignored so a single tap can't count twice.
      let tapStart: { x: number; y: number; time: number } | null = null
      let ignoreNativeClicksUntil = 0
      map.on('touchstart', (event) => {
        tapStart =
          event.points.length === 1
            ? { x: event.point.x, y: event.point.y, time: performance.now() }
            : null
      })
      map.on('touchmove', (event) => {
        if (tapStart && Math.hypot(event.point.x - tapStart.x, event.point.y - tapStart.y) > 10) {
          tapStart = null
        }
      })
      map.on('touchend', (event) => {
        const begun = tapStart
        tapStart = null
        if (!begun || event.originalEvent.touches.length > 0) return
        const still = Math.hypot(event.point.x - begun.x, event.point.y - begun.y) <= 10
        if (!still || performance.now() - begun.time > 500) return
        ignoreNativeClicksUntil = performance.now() + 700
        map.fire('click', {
          point: event.point,
          lngLat: event.lngLat,
          originalEvent: event.originalEvent,
        })
      })
      const isDuplicateClick = (event: { originalEvent?: Event }) =>
        event.originalEvent instanceof MouseEvent && performance.now() < ignoreNativeClicksUntil

      const clickable = CLICKABLE_LAYERS.filter((layer) => map.getLayer(layer))
      map.on('click', (event) => {
        if (isDuplicateClick(event)) return
        if (pickingRef.current) {
          popup.remove()
          return
        }
        const [feature] = map.queryRenderedFeatures(event.point, { layers: clickable })
        const properties = feature?.properties as FeatureProperties | undefined
        if (!feature || !properties) {
          popup.remove()
          return
        }
        const layer = feature.layer.id as (typeof CLICKABLE_LAYERS)[number]
        const { title, details } = describeFeature(layer, properties)
        const coordinates =
          feature.geometry.type === 'Point'
            ? (feature.geometry.coordinates as [number, number])
            : event.lngLat
        popup
          .setLngLat(coordinates)
          .setHTML(`<strong>${escapeHtml(title)}</strong><br>${escapeHtml(details)}`)
          .addTo(map)
      })
      for (const layer of clickable) {
        map.on('mouseenter', layer, () => {
          if (!pickingRef.current) map.getCanvas().style.cursor = 'pointer'
        })
        map.on('mouseleave', layer, () => {
          map.getCanvas().style.cursor = ''
        })
      }

      // Registered after the layer handlers so they still see picking mode on the
      // click that sets a point, and skip their popups.
      map.on('click', (event) => {
        if (isDuplicateClick(event)) return
        const target = pickingRef.current
        if (!target) return
        const snapped = snapToNetwork(graph, [event.lngLat.lng, event.lngLat.lat])
        if (!snapped) {
          setPickError(OFF_NETWORK_MESSAGE)
          return
        }
        pickingRef.current = null
        setPicking(null)
        setEndpoint(target, { kind: 'point', label: pointLabel(snapped), coord: snapped.coord })
      })

      setMapReady(true)
    })


    map.on('error', (event) => console.error('MapLibre error:', event.error))
    // Zoom and location buttons are our own. Without a compass button there'd be
    // no way back to north up, so the map doesn't rotate.
    map.dragRotate.disable()
    map.touchZoomRotate.disableRotation()
    map.keyboard.disableRotation()

    // On narrow screens MapLibre shows the credits expanded until the map is
    // dragged, which covers a lot of a phone's map. Show them for a few
    // seconds, then fold them behind the (i) button, which still opens them.
    const foldCredits = window.setTimeout(() => {
      map
        .getContainer()
        .querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show')
        ?.classList.remove('maplibregl-compact-show')
    }, 5000)

    const markers = markersRef.current
    return () => {
      window.clearTimeout(foldCredits)
      markers.start?.remove()
      markers.finish?.remove()
      markers.start = null
      markers.finish = null
      mapRef.current = null
      setMapReady(false)
      map.remove()
    }
  }, [])

  // Keep the start and finish markers in sync with the trip. Dragging one
  // snaps it onto the canal, or back to where it was if it's too far away.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return

    const sync = (target: PickTarget, point: LonLat | null) => {
      const markers = markersRef.current
      if (!point) {
        markers[target]?.remove()
        markers[target] = null
        return
      }
      let marker = markers[target]
      if (!marker) {
        if (target === 'start') {
          const element = document.createElement('div')
          element.className = 'trip-start-marker'
          marker = new Marker({ element, draggable: true })
        } else {
          marker = new Marker({ color: '#d93025', draggable: true })
        }
        marker.setLngLat(point).addTo(map)
        marker.getElement().setAttribute('aria-label', target === 'start' ? 'Trip start' : 'Destination')
        const created = marker
        marker.on('dragend', () => {
          const { lng, lat } = created.getLngLat()
          const snapped = snapToNetwork(graph, [lng, lat])
          if (!snapped) {
            setPickError(OFF_NETWORK_MESSAGE)
            created.setLngLat(point)
            return
          }
          setEndpoint(target, { kind: 'point', label: pointLabel(snapped), coord: snapped.coord })
        })
        markers[target] = marker
      }
      marker.setLngLat(point)
    }

    // Drop and re-create markers so a drag handler never holds an old point.
    for (const target of ['start', 'finish'] as const) {
      markersRef.current[target]?.remove()
      markersRef.current[target] = null
    }
    // Your own start is the blue dot until there's a route to mark it on.
    sync('start', from?.kind === 'point' || route ? start : null)
    sync('finish', finish)
    // setEndpoint only uses setters and refs.
  }, [start, finish, from?.kind, route, mapReady])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return

    const features = routeFeatures(route)
    ;(map.getSource('route-line') as GeoJSONSource | undefined)?.setData(features.line)
    ;(map.getSource('route-locks') as GeoJSONSource | undefined)?.setData(features.locks)

    // Zoom to a route when its end points change, not when only the pace does.
    const key = route && start && finish ? `${start}|${finish}` : null
    if (route && key !== fittedRouteKey.current) {
      const bounds = route.coords.reduce(
        (box, coord) => box.extend(coord),
        new LngLatBounds(route.coords[0], route.coords[0]),
      )
      // Showing the whole route stops the map following your position.
      setFollowing(false)
      map.fitBounds(bounds, { padding: clearOfPanel(), maxZoom: 15 })
    }
    fittedRouteKey.current = key
  }, [route, start, finish, mapReady])

  // Draw your position, and keep it in view while following. Off the canal the
  // raw fix is followed instead, unless it's nowhere near the network.
  const [viewLon, viewLat] = myCoord ?? (rawCoord && isNearNetwork(rawCoord) ? rawCoord : [])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    ;(map.getSource('my-position') as GeoJSONSource | undefined)?.setData(
      positionFeatures(position.state),
    )
    if (following && viewLon !== undefined && viewLat !== undefined) {
      const zoom = zoomToPosition.current ? Math.max(map.getZoom(), 15) : map.getZoom()
      zoomToPosition.current = false
      map.easeTo({ center: [viewLon, viewLat], zoom, padding: clearOfPanel(), duration: 400 })
    }
    // clearOfPanel only reads refs, so it isn't a dependency.
  }, [position.state, viewLon, viewLat, following, mapReady])

  useEffect(() => {
    if (!picking && !layersOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      pickingRef.current = null
      setPicking(null)
      setLayersOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [picking, layersOpen])

  // Close the layers menu when you click or tap anywhere else.
  useEffect(() => {
    if (!layersOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (!layersRef.current?.contains(event.target as Node)) setLayersOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [layersOpen])

  // The location button: turn location on, then re-centre, then turn it off.
  const onLocate = () => {
    zoomToPosition.current = true
    setAskedForLocation(true)
    if (!locationOn) {
      setFollowing(true)
      position.start()
    } else if (!following) {
      setFollowing(true)
    } else {
      position.stop()
    }
  }

  // Location was asked for but the browser or device won't give it.
  const locationBlocked = position.state.status === 'denied' || position.state.status === 'unavailable'
  const locationOn = position.active && !locationBlocked

  // Choosing "Your location" turns location on if it's off.
  const chooseEndpoint = (target: PickTarget, endpoint: Endpoint | null) => {
    if (endpoint?.kind === 'me') {
      setAskedForLocation(true)
      if (!position.active) {
        setFollowing(true)
        position.start()
      }
    }
    setEndpoint(target, endpoint)
  }
  // A blocked location leaves the box empty rather than claiming to use it.
  const shownEndpoint = (endpoint: Endpoint | null) =>
    endpoint?.kind === 'me' && locationBlocked ? null : endpoint

  const locateLabel = !locationOn
    ? 'Show your location'
    : following
      ? 'Stop showing your location'
      : 'Centre on your location'

  const chooseOnMap = (target: PickTarget) => {
    setPickError(null)
    beginPicking(target)
  }

  const swapEnds = () => {
    setFrom(to)
    setTo(from)
    setPickError(null)
  }

  // Plan from where you are now: replaces the start, keeping the destination.
  const planFromHere = () => {
    setEndpoint('start', { kind: 'me' })
  }

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return

    const groups: [string[], boolean][] = [
      [['graph-locks', 'graph-nodes', 'graph-ends'], showNodes],
      [['graph-bridges'], showBridges],
      [['marinas'], showMarinas],
      [['region-fill', 'region-outline'], showBoundary],
    ]
    for (const [layers, visible] of groups) {
      for (const layer of layers) {
        if (map.getLayer(layer)) {
          map.setLayoutProperty(layer, 'visibility', visible ? 'visible' : 'none')
        }
      }
    }
  }, [showNodes, showBridges, showMarinas, showBoundary, mapReady])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !map.getLayer('facilities')) return
    const { filter, icon } = facilityStyle(showFacilities)
    map.setFilter('facilities', filter)
    map.setLayoutProperty('facilities', 'icon-image', icon)
  }, [showFacilities, mapReady])

  // What the trip card says, most pressing first.
  const waitingForMe = usesMyLocation && !myTripCoord && Boolean(from && to) && !sameEnds
  const tripProblem = picking
    ? null
    : (pickError ??
      (sameEnds ? 'Choose a different start or destination.' : null) ??
      routeResult?.error ??
      null)
  const meProblem = waitingForMe ? myLocationProblem(position.state) : null
  const showPositionStatus =
    positionMessage &&
    !meProblem &&
    // The blue dot already says you're on the canal.
    position.state.status !== 'tracking' &&
    (usesMyLocation || askedForLocation)
  const tripCardVisible = Boolean(
    picking || tripProblem || meProblem || route || progress || showPositionStatus || position.simulated,
  )

  return (
    <main className="map-shell">
      <div
        className={`map${picking ? ' is-picking' : ''}`}
        ref={mapContainer}
        aria-label="Canal map"
      />
      <div className="map-overlay">
        <section aria-label="Plan a trip" className="search-card" ref={searchRef}>
          <div className="trip-fields">
            <div aria-hidden="true" className="trip-rail">
              <span className="rail-start" />
              <span className="rail-dots" />
              <svg className="rail-finish" viewBox="0 0 20 20" width="18" height="18">
                <path d="M10 1.8a6 6 0 0 0-6 6c0 4.3 6 10.4 6 10.4s6-6.1 6-10.4a6 6 0 0 0-6-6zm0 8.3a2.3 2.3 0 1 1 0-4.6 2.3 2.3 0 0 1 0 4.6z" fill="currentColor" />
              </svg>
            </div>
            <div className="trip-inputs">
              <PlaceInput
                label="Start"
                offerMyLocation
                onChange={(endpoint) => chooseEndpoint('start', endpoint)}
                onChooseOnMap={() => chooseOnMap('start')}
                places={places}
                placeholder="Choose starting point"
                value={shownEndpoint(from)}
              />
              <PlaceInput
                label="Destination"
                offerMyLocation
                onChange={(endpoint) => chooseEndpoint('finish', endpoint)}
                onChooseOnMap={() => chooseOnMap('finish')}
                places={places}
                placeholder="Where to?"
                value={shownEndpoint(to)}
              />
            </div>
            <button
              aria-label="Swap start and destination"
              className="icon-button swap-button"
              disabled={!from && !to}
              onClick={swapEnds}
              title="Swap start and destination"
              type="button"
            >
              <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20">
                <path
                  d="M7 3.5v12M7 3.5 4 6.5M7 3.5l3 3M13 16.5v-12M13 16.5l-3-3M13 16.5l3-3"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.7"
                />
              </svg>
            </button>
          </div>
          <fieldset className="pace-chips">
            <legend>Locks</legend>
            {LOCK_SPEEDS.map(({ value, label }) => (
              <label key={value} className={lockSpeed === value ? 'is-selected' : ''}>
                <input
                  checked={lockSpeed === value}
                  name="lock-pace"
                  onChange={() => setLockSpeed(value)}
                  type="radio"
                  value={value}
                />
                {label} <small>{LOCK_MINUTES[value]} min</small>
              </label>
            ))}
          </fieldset>
        </section>

        <section
          aria-label="Trip"
          aria-live="polite"
          className="trip-card"
          hidden={!tripCardVisible}
          ref={tripRef}
        >
          {picking && (
            <div className="trip-hint">
              <p>
                Tap the map to choose {picking === 'start' ? 'the start' : 'your destination'}.
              </p>
              <button className="text-button" onClick={() => beginPicking(null)} type="button">
                Cancel
              </button>
            </div>
          )}
          {picking && pickError && <p className="trip-message is-problem">{pickError}</p>}
          {tripProblem && (
            <p className="trip-message is-problem" role="alert">
              {tripProblem}
            </p>
          )}
          {meProblem && <p className={`trip-message is-${meProblem.tone}`}>{meProblem.text}</p>}
          {route && (
            <div className="trip-summary">
              <p className="trip-time">
                {formatDuration(route.totalMinutes)}
                <span>
                  {(route.distanceM / 1000).toFixed(1)} km · {route.locks.length}{' '}
                  {route.locks.length === 1 ? 'lock' : 'locks'}
                </span>
              </p>
              <p className="trip-detail">
                {endpointLabel(from)} to {endpointLabel(to)}
              </p>
              <p className="trip-detail">
                Cruising {formatDuration(route.cruiseMinutes)}
                {route.locks.length > 0 && <> · locks {formatDuration(route.lockMinutes)}</>} · fastest
                at {lockSpeed} lock working, {DEFAULT_SPEED_KMH} km/h
              </p>
              {route.locks.length > 0 && (
                <details className="trip-locks">
                  <summary>Locks in order</summary>
                  <ol>
                    {route.locks.map((lock, index) => (
                      <li key={`${index}-${lock.name}`}>{lock.name}</li>
                    ))}
                  </ol>
                </details>
              )}
            </div>
          )}
          {progress && route && (
            <p className="trip-progress">
              {progress.arrived ? (
                <strong>You’ve arrived.</strong>
              ) : (
                <>
                  <strong>{formatDuration(progress.remainingMinutes)}</strong> to go ·{' '}
                  {(progress.remainingM / 1000).toFixed(1)} km · {progress.locksLeft}{' '}
                  {progress.locksLeft === 1 ? 'lock' : 'locks'} left
                  {progress.nextLock && (
                    <span>
                      {progress.nextLock.inM < 15
                        ? `At ${progress.nextLock.name}`
                        : `Next: ${progress.nextLock.name} in ${
                            progress.nextLock.inM < 1000
                              ? `${Math.round(progress.nextLock.inM / 10) * 10} m`
                              : `${(progress.nextLock.inM / 1000).toFixed(1)} km`
                          }`}
                    </span>
                  )}
                </>
              )}
            </p>
          )}
          {showPositionStatus && positionMessage && (
            <p className={`trip-message is-${positionMessage.tone}`} role="status">
              {positionMessage.text}
            </p>
          )}
          {(position.simulated || (myTripStart && route && !picking)) && (
            <div className="trip-actions">
              {position.simulated && <span className="simulated-badge">Simulated GPS</span>}
              {myTripStart && route && !picking && (
                <button className="text-button" onClick={planFromHere} type="button">
                  {from?.kind === 'me' ? 'Re-plan from here' : 'Start from your location'}
                </button>
              )}
            </div>
          )}
        </section>

        <div className="map-buttons">
          <div className="layers" ref={layersRef}>
            <button
              aria-controls="layers-menu"
              aria-expanded={layersOpen}
              aria-label="Map layers"
              className={`icon-button map-button${layersOpen ? ' is-active' : ''}`}
              onClick={() => setLayersOpen((open) => !open)}
              title="Map layers"
              type="button"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22">
                <path
                  d="M12 3.5 2.8 8.5 12 13.5l9.2-5zM4.6 12.2 2.8 13.2 12 18.2l9.2-5-1.8-1M4.6 16.6l-1.8 1 9.2 5 9.2-5-1.8-1"
                  fill="none"
                  stroke="currentColor"
                  strokeLinejoin="round"
                  strokeWidth="1.7"
                />
              </svg>
            </button>
            <div className="layers-menu" hidden={!layersOpen} id="layers-menu">
              <h2>Map details</h2>
              <div className="map-toggles">
                <label className="map-toggle-wide">
                  <input
                    checked={showNodes}
                    onChange={(event) => setShowNodes(event.target.checked)}
                    type="checkbox"
                  />
                  <span className="legend-icons">
                    <LegendIcon name="lock" />
                    <LegendIcon name="junction" />
                    <LegendIcon name="winding" />
                  </span>
                  Locks, junctions &amp; winding holes
                </label>
                <label>
                  <input
                    checked={showMarinas}
                    onChange={(event) => setShowMarinas(event.target.checked)}
                    type="checkbox"
                  />
                  <LegendIcon name="marina" />
                  Marinas ({marinaFeatures.length})
                </label>
                <label>
                  <input
                    checked={showBridges}
                    onChange={(event) => setShowBridges(event.target.checked)}
                    type="checkbox"
                  />
                  <LegendIcon name="bridge" />
                  Bridges ({graphCounts.bridges})
                </label>
                {FACILITY_TOGGLES.map(({ service, label }) => (
                  <label key={service}>
                    <input
                      checked={showFacilities[service]}
                      onChange={(event) =>
                        setShowFacilities((shown) => ({ ...shown, [service]: event.target.checked }))
                      }
                      type="checkbox"
                    />
                    <LegendIcon name={service} />
                    {label} ({facilityCounts[service]})
                  </label>
                ))}
                <label>
                  <input
                    checked={showBoundary}
                    onChange={(event) => setShowBoundary(event.target.checked)}
                    type="checkbox"
                  />
                  <span className="legend-boundary" />
                  Area covered
                </label>
              </div>
              <button
                className="text-button"
                onClick={() => {
                  setFollowing(false)
                  setLayersOpen(false)
                  mapRef.current?.fitBounds(routeBounds, { padding: clearOfPanel() })
                }}
                type="button"
              >
                Show the whole network
              </button>
              <p className="map-help">
                Tap a symbol or canal for its details. Lock names and numbers and boater facilities
                come from Canal &amp; River Trust open data; check the Trust's notices before
                relying on a facility.
              </p>
              <p className="map-help">
                {graph.edges.length} canal sections ·{' '}
                {graph.connected && graph.componentCount === 1
                  ? 'one connected network'
                  : `${graph.componentCount} separate pieces`}
              </p>
            </div>
          </div>
          <button
            aria-label={locateLabel}
            aria-pressed={locationOn}
            className={`icon-button map-button locate-button${locationOn ? ' is-on' : ''}${
              locationOn && following ? ' is-following' : ''
            }`}
            onClick={onLocate}
            title={locateLabel}
            type="button"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22">
              <circle cx="12" cy="12" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
              <circle className="locate-dot" cx="12" cy="12" r="3" fill="currentColor" />
              <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
            </svg>
          </button>
          <div className="zoom-buttons">
            <button
              aria-label="Zoom in"
              className="icon-button"
              onClick={() => mapRef.current?.zoomIn()}
              title="Zoom in"
              type="button"
            >
              <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20">
                <path d="M10 4v12M4 10h12" stroke="currentColor" strokeLinecap="round" strokeWidth="1.9" />
              </svg>
            </button>
            <button
              aria-label="Zoom out"
              className="icon-button"
              onClick={() => mapRef.current?.zoomOut()}
              title="Zoom out"
              type="button"
            >
              <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20">
                <path d="M4 10h12" stroke="currentColor" strokeLinecap="round" strokeWidth="1.9" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </main>
  )
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }
    return entities[character]
  })
}

export default App
