import type { LonLat } from '../scripts/route-lib.mjs'

/** One end of a trip: wherever you are, or a fixed point on the canal. */
export type Endpoint = { kind: 'me' } | { kind: 'point'; label: string; coord: LonLat }

export const MY_LOCATION_LABEL = 'Your location'

export function endpointLabel(endpoint: Endpoint | null) {
  if (!endpoint) return ''
  return endpoint.kind === 'me' ? MY_LOCATION_LABEL : endpoint.label
}
