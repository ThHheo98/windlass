import type { Map } from 'maplibre-gl'

// Each icon is drawn at display size in its viewBox and rasterised at 2x.
type Icon = { width: number; height: number; body: string }

const ICONS = {
  // A lock chamber with a gate at each end, drawn east-west and rotated on the
  // map to lie along the canal.
  lock: {
    width: 26,
    height: 14,
    body: `
      <rect x="1.5" y="1.5" width="23" height="11" rx="2.5" fill="#fff" stroke="#b4341f" stroke-width="2"/>
      <rect x="5" y="3.5" width="2.6" height="7" rx="0.8" fill="#b4341f"/>
      <rect x="18.4" y="3.5" width="2.6" height="7" rx="0.8" fill="#b4341f"/>
      <rect x="9.5" y="6.1" width="7" height="1.8" rx="0.9" fill="#e7a08f"/>`,
  },
  // A turning bay: a U-turn arrow in an amber disc.
  winding: {
    width: 20,
    height: 20,
    body: `
      <circle cx="10" cy="10" r="8.6" fill="#fff" stroke="#c27c00" stroke-width="1.8"/>
      <path d="M7 14.5V9a3 3 0 0 1 6 0v3" fill="none" stroke="#c27c00" stroke-width="1.9" stroke-linecap="round"/>
      <path d="M10.4 10.6 13 13.6l2.6-3" fill="none" stroke="#c27c00" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  // Three waterways meeting.
  junction: {
    width: 18,
    height: 18,
    body: `
      <circle cx="9" cy="9" r="7.8" fill="#6b4fa0" stroke="#fff" stroke-width="1.6"/>
      <path d="M9 9.6V14M9 9.6 5.2 5.6M9 9.6l3.8-4" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>`,
  },
  // An anchor on a navy badge.
  marina: {
    width: 22,
    height: 22,
    body: `
      <rect x="1" y="1" width="20" height="20" rx="5" fill="#123d73" stroke="#fff" stroke-width="1.6"/>
      <circle cx="11" cy="6.2" r="1.7" fill="none" stroke="#fff" stroke-width="1.5"/>
      <path d="M11 8v9M7.6 10.6h6.8M5.6 12.6a5.4 5.4 0 0 0 10.8 0" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>`,
  },
  // Boater facilities: one disc per service, combined into a strip per site.
  water: {
    width: 18,
    height: 18,
    body: `
      <circle cx="9" cy="9" r="8.1" fill="#1971c2" stroke="#fff" stroke-width="1.4"/>
      <path d="M9 3.8c-2.3 2.9-3.6 4.8-3.6 6.5a3.6 3.6 0 0 0 7.2 0c0-1.7-1.3-3.6-3.6-6.5z" fill="#fff"/>`,
  },
  // An "E" for an Elsan (chemical toilet) disposal point.
  elsan: {
    width: 18,
    height: 18,
    body: `
      <circle cx="9" cy="9" r="8.1" fill="#2b8a3e" stroke="#fff" stroke-width="1.4"/>
      <path d="M11.6 5H6.8v8h4.8M6.8 9h4.1" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  // A "P" for a pump-out.
  pumpout: {
    width: 18,
    height: 18,
    body: `
      <circle cx="9" cy="9" r="8.1" fill="#8c5a2b" stroke="#fff" stroke-width="1.4"/>
      <path d="M7 13.2V4.8h2.9a2.4 2.4 0 0 1 0 4.8H7" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  // A bin.
  rubbish: {
    width: 18,
    height: 18,
    body: `
      <circle cx="9" cy="9" r="8.1" fill="#495057" stroke="#fff" stroke-width="1.4"/>
      <path d="M5.2 6.2h7.6M7.7 6V4.7h2.6V6" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M6.2 7.4h5.6l-.6 6.2H6.8z" fill="#fff"/>`,
  },
  // A small arch.
  bridge: {
    width: 18,
    height: 12,
    body: `
      <path d="M1.5 10.5V4.2h15v6.3h-3.2a4.3 4.3 0 0 0-8.6 0z" fill="#4b5563" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/>`,
  },
} satisfies Record<string, Icon>

export type IconName = keyof typeof ICONS

// Order and one-letter keys of the facility strips, e.g. `icon-facility-wer`.
export const FACILITY_ICONS = [
  ['water', 'w'],
  ['elsan', 'e'],
  ['pumpout', 'p'],
  ['rubbish', 'r'],
] as const satisfies readonly (readonly [IconName, string])[]

const FACILITY_GAP = 1

/** Every non-empty combination of facility icons, side by side. */
function facilityStrips(): [string, Icon][] {
  const strips: [string, Icon][] = []
  for (let mask = 1; mask < 1 << FACILITY_ICONS.length; mask += 1) {
    const parts = FACILITY_ICONS.filter((_, bit) => mask & (1 << bit))
    let x = 0
    const bodies = parts.map(([name]) => {
      const body = `<g transform="translate(${x} 0)">${ICONS[name].body}</g>`
      x += ICONS[name].width + FACILITY_GAP
      return body
    })
    strips.push([
      `facility-${parts.map(([, key]) => key).join('')}`,
      { width: x - FACILITY_GAP, height: 18, body: bodies.join('') },
    ])
  }
  return strips
}

const PIXEL_RATIO = 2

function svgFor({ width, height, body }: Icon, scale = 1) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}">${body}</svg>`
}

/** Data URL for an icon at display size, for use in an <img>. */
export function iconUrl(name: IconName) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgFor(ICONS[name]))}`
}

export function iconSize(name: IconName) {
  return { width: ICONS[name].width, height: ICONS[name].height }
}

/**
 * Rasterise every icon and register it with the map as `icon-<name>`, plus
 * each facility strip as `icon-facility-<keys>`.
 */
export async function addMapIcons(map: Map) {
  const icons: [string, Icon][] = [...(Object.entries(ICONS) as [IconName, Icon][]), ...facilityStrips()]
  await Promise.all(
    icons.map(async ([name, icon]) => {
      const image = new Image(icon.width * PIXEL_RATIO, icon.height * PIXEL_RATIO)
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgFor(icon, PIXEL_RATIO))}`
      await image.decode()
      if (!map.hasImage(`icon-${name}`)) {
        map.addImage(`icon-${name}`, image, { pixelRatio: PIXEL_RATIO })
      }
    }),
  )
}
