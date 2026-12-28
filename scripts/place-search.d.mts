import type { DecodedGraph } from './graph-codec.mjs'
import type { LonLat } from './route-lib.mjs'

export type PlaceKind = 'area' | 'lock' | 'marina' | 'facility' | 'winding' | 'bridge'

export type Place = {
  id: number
  kind: PlaceKind
  name: string
  detail: string
  coord: LonLat
  search: string
  nameSearch: string
}

export declare const LANDMARKS: { name: string; detail: string; near: LonLat }[]

export declare function normalise(text: string): string
export declare function buildPlaces(graph: DecodedGraph): Place[]
export declare function searchPlaces(places: Place[], query: string, limit?: number): Place[]
export declare function nearestPlace(places: Place[], coord: LonLat, maxM?: number): Place | null
