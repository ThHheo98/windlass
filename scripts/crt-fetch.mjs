import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Canal & River Trust open data (data-canalrivertrust.opendata.arcgis.com).
const SERVICES = 'https://services.arcgis.com/DknzyjEEie5tEW0u/arcgis/rest/services'
const DATASETS = [
  {
    label: 'locks',
    layer: 'Canal_And_River_Trust_Locks_View',
    fields: ['sap_func_loc', 'sap_description', 'sap_object_type', 'waterway_name'],
    orderBy: 'sap_func_loc',
    output: 'data/crt/locks.geojson',
    summary: (features) => {
      const chambers = features.filter((feature) => feature.properties.sap_object_type === '010')
      return `${features.length} CRT lock assets (${chambers.length} lock chambers)`
    },
  },
  {
    label: 'boater facilities',
    // Water points, Elsan points, pump-outs, rubbish disposal and sanitary stations.
    layer: 'Customer_Service_Facilities_View_Public',
    fields: [
      'SAP_FUNC_LOC',
      'SAP_DESCRIPTION',
      'SAP_OBJECT_TYPE',
      'WATER_POINT',
      'ELSAN_POINT',
      'PUMP_OUT_USER_OPERATED',
      'PUMP_OUT_STAFF_OPERATED',
      'REFUSE_DISPOSAL',
      'TOILET',
      'SHOWER',
    ],
    orderBy: 'SAP_FUNC_LOC',
    output: 'data/crt/facilities.geojson',
    summary: (features) => `${features.length} CRT boater facilities`,
  },
]

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const polygonPath = resolve(root, 'data/region/london-mvp.geojson')

async function fetchDataset(dataset, bbox) {
  const params = new URLSearchParams({
    where: '1=1',
    geometry: bbox.join(','),
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: dataset.fields.join(','),
    outSR: '4326',
    orderByFields: dataset.orderBy,
    f: 'geojson',
  })

  console.log(`Fetching Canal & River Trust ${dataset.label}`)
  const response = await fetch(`${SERVICES}/${dataset.layer}/FeatureServer/0/query?${params}`, {
    headers: { 'user-agent': 'Windlass canal graph pipeline', accept: 'application/geo+json' },
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`)

  const data = await response.json()
  if (!Array.isArray(data.features) || data.features.length === 0) {
    throw new Error(`CRT returned no ${dataset.label}; refusing to write an empty file`)
  }
  if (data.properties?.exceededTransferLimit || data.exceededTransferLimit) {
    throw new Error(`CRT ${dataset.label} response was truncated; page the query before using it`)
  }

  const output = {
    type: 'FeatureCollection',
    source: `Canal & River Trust open data: ${dataset.layer}`,
    attribution:
      '© Canal & River Trust copyright and database rights reserved. © Crown copyright and database rights, Ordnance Survey 100022432.',
    licence:
      'Contains public sector information licensed under the Open Government Licence v3.0 (https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).',
    fetchedAt: new Date().toISOString(),
    features: data.features.map(({ type, geometry, properties }) => ({
      type,
      geometry,
      properties: Object.fromEntries(dataset.fields.map((field) => [field, properties[field] ?? null])),
    })),
  }
  const outputPath = resolve(root, dataset.output)
  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`)
  console.log(`Saved ${dataset.summary(output.features)} to ${dataset.output}.`)
}

async function main() {
  const region = JSON.parse(await readFile(polygonPath, 'utf8'))
  const ring = region.features?.find((feature) => feature.geometry?.type === 'Polygon')
    ?.geometry.coordinates[0]
  if (!ring) throw new Error(`${polygonPath} must contain a GeoJSON Polygon`)

  const lons = ring.map(([lon]) => lon)
  const lats = ring.map(([, lat]) => lat)
  const bbox = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]
  for (const dataset of DATASETS) await fetchDataset(dataset, bbox)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
