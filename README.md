# Windlass

Windlass is a map and canal-routing project for the London waterways listed in
[`SCOPE.md`](./SCOPE.md).

## Requirements

- Node.js 20.19+ or 22.12+
- npm

## Run the map

```sh
npm install
npm run dev
```

### Load performance

Cold load (empty cache) of the gzipped production build, on a phone-sized
screen. Median of three runs:

| Network | Panel appears | Canals on the map | Background map fully drawn |
| --- | --- | --- | --- |
| No throttling | 0.4 s | 0.7 s | 3.0 s |
| Fast 4G (9 Mbps, 60 ms latency) | **1.0 s** | **1.15 s** | 3.6 s |
| Slow 4G (1.6 Mbps, 150 ms latency) | 2.6 s | 2.8 s | 6.8 s |

- **Panel appears:** the route planner can be used. These were measured
  before the Google Maps style layout; the planner's button is now the search
  card.
- **Canals on the map:** the canal network, locks and marinas are drawn and
  can be clicked. Facilities are now drawn at the same time.
- **Background map fully drawn:** every OSM background tile has loaded.

#### How it got there

On Fast 4G:

| Step | Panel | Canals | Fully drawn | Background tiles |
| --- | --- | --- | --- | --- |
| Starting point | 1.05 s | 2.80 s | 5.35 s | 1.3 MB |
| Canal layers don't wait for tiles; map opens on the canal network | 1.06 s | 1.34 s | 3.61 s | 0.4 MB |
| Compact graph format | 1.00 s | 1.15 s | 3.59 s | 0.4 MB |

- **Canal layers don't wait for background tiles.** They're added on MapLibre's
  `style.load` event, which fires as soon as the map's style is ready. They used
  to be added on `load`, which also waits for the first OSM background tiles to
  download, so the canals appeared over a second later than they needed to.
- **The map opens on the canal network.** It's created with the network's
  bounds. It used to open on a zoom-10 view of London and then jump to the canals
  once loaded, so the first batch of tiles was downloaded and thrown away. This
  cut background tile downloads from 1.3 MB to 0.4 MB.
- **Compact graph.** The app loads `data/graph/graph.compact.json` (8.5 KB
  gzipped) instead of the indented `graph.json` (31.5 KB), cutting the main
  bundle from 396 KB to 371 KB gzipped. See
  [Build the OpenStreetMap graph](#build-the-openstreetmap-graph) for the format.

Tried and not kept:

- **Preloading the MapLibre web worker.** A worker doesn't reuse a module
  preloaded by the page, so the browser downloaded the 140 KB worker twice and
  the panel got slower.
- **A binary graph format.** It saved under 1 KB over the compact JSON once
  gzipped, which wasn't worth a harder-to-debug format.
- **Loading MapLibre separately and switching to vector tiles.** This brought
  the panel to 0.5 s on Fast 4G, but changed how the app loads and how the map
  looks, so it wasn't adopted.

Most of what remains is the single JavaScript bundle, which is mostly MapLibre,
and the OSM background tiles. The bundle was 371 KB gzipped when these were
measured and is now 380 KB, after boater facilities and place search were added.

#### How it was measured

The production build (`npm run build`) was served from a local server with
gzip, as a host would, and loaded in headless Chrome over the DevTools protocol:

- Cache cleared before every load.
- Phone screen: 390 × 844 at 3× pixel density.
- Network throttled to Chrome's Fast 4G profile, or to Lighthouse's Slow 4G
  mobile default.
- Times are from navigation start. "Panel appears" is when the planner's button
  is in the page, "Canals on the map" is when the lock layer exists, and "Fully
  drawn" is when MapLibre reports every tile loaded and the map idle.
- Each step was compared with the previous build in the same session.
  Separate sessions vary by about 0.1 s.

## Using the map

The map draws the waterways with symbols for features: a lock chamber turned
to lie along the canal (labelled with its CRT number and name from zoom 13),
junctions, winding holes, marinas (an anchor), bridges and boater facilities.
Each facility site shows a row of icons beside the canal, one for each service:
water (a drop), Elsan (E), pump-out (P) and rubbish (a bin).

The layers menu shows or hides:

- locks and other features
- bridges and marinas
- each facility service; with one turned off, sites that only offer it are
  hidden and the others drop its icon
- the area covered (the region boundary)

Click a symbol or line for its details. A lock shows its waterway and CRT asset
id. A facility lists all its services, including toilets and showers, and its
CRT asset ids. On touch screens a quick tap on the map acts as a click, because
MapLibre otherwise swallows it.

### Layout

The layout follows Google Maps:

- **Search card (top left; the top of the screen on a phone):** a start box
  and a "Where to?" box, a button to swap them, and chips for the lock working
  pace.
- **Trip card:** sits under the search card, or as a sheet along the bottom on a
  phone.
- **Map buttons (bottom right):**
  - **Layers** opens the map toggles, a button to show the whole network and
    the data notes.
  - **Location** turns your location on. While it's on, it re-centres on you if
    the map has moved away, and otherwise turns location off.
  - **Zoom in and out**, hidden on phones, where you pinch instead.

The map doesn't rotate, since there's no compass button to turn it back to
north.

The app icon is an original narrowboat drawing (`public/favicon.svg`), with PNG
versions and a web manifest, so **Add to Home Screen** on a phone shows the
boat and the name Windlass.

### Plan a trip

The app asks for your location when it opens. If you're within about 5 km of
the network, the map opens on you; otherwise it shows the whole network. The
start box says **Your location**, so typing a destination is enough to plan a
trip.

Typing in either box searches places on the canal (`scripts/place-search.mjs`):

- locks, including other names for them, such as Camden Lock for Hampstead
  Road Lock
- marinas, boater facilities, named winding holes and named bridges
- a short list of well-known canal places, such as Little Venice, Bulls Bridge
  Junction, Camden Town and Limehouse Basin

Every word you type must start a word of the place's name or details, so
"actons" finds Acton's Lock and "lock 7" finds it too. Matches on the name rank
above matches that need the details (a lock number or waterway). Bridges are
matched by name only, so "limehouse" doesn't list every bridge on the
Limehouse Cut. Search runs on the device, with no geocoding service.

The list also offers **Your location** and **Choose on map**. A point chosen on
the map, or a dragged marker, snaps to the nearest canal (rejected beyond
500 m). It's named after the nearest lock, bridge, marina, winding hole or
area within 300 m, otherwise after its waterway. Esc cancels choosing on the map.

**Your location** as an end:

- It takes your position when the trip is set up. If you're on the bank or at
  home, it uses the nearest point on a canal within 500 m.
- The route isn't re-planned on every GPS fix; progress along it is tracked
  instead.
- If location is blocked, the start box is left empty. If location is blocked
  or you're more than 500 m from a canal, the trip card asks you to choose a
  starting point.

The fastest route is drawn with its locks marked, with a ring at the start and
a red pin at the destination; drag either to adjust the trip. The trip card
shows:

- the total time, distance and number of locks
- the cruising time and lock time
- the locks in order

Changing the pace recalculates it straight away.

## Build the OpenStreetMap graph

Fetch the OSM snapshot and the Canal & River Trust lock and facility data for
the region polygon, then build and check the graph:

```sh
npm run osm:fetch
npm run crt:fetch
npm run graph
```

`osm:fetch` reads `data/region/london-mvp.geojson` and writes the full Overpass
response to `data/osm/raw.json`. It includes waterway ways, lock and winding
features, bridge ways, marinas, and the named start and finish landmarks. Set
`OVERPASS_URL` to use a specific Overpass API endpoint.

`crt:fetch` downloads the locks and boater facilities inside the region's
bounding box from the
[Canal & River Trust open data portal](https://data-canalrivertrust.opendata.arcgis.com).
Locks (`Canal_And_River_Trust_Locks_View`) go to `data/crt/locks.geojson`.
Facilities (`Customer_Service_Facilities_View_Public`: water points, Elsan
points, pump-outs, rubbish disposal and sanitary stations, with their toilets
and showers) go to `data/crt/facilities.geojson`.

`graph` reads that snapshot, keeps named canal and Lee waterway ways that match
the route in `SCOPE.md`, splits them into typed nodes and edges, measures edge
lengths, and adds bridge crossings. It writes `data/graph/graph.json` and prints
`CONNECTED` when Packet Boat Marina and Pickett's Lock snap to the same graph
component. At Bulls Bridge, it removes the Grand Union continuation beyond the
Paddington junction only when that edge is not needed to connect the endpoints.
It trims the route at the two ends of the scope, keeping Uxbridge Lock and
Pickett's Lock themselves but dropping the waterway beyond them (Denham Deep Lock
and the Lee above Pickett's). Waterways tagged `boat=no` or `motorboat=no`, such
as the disused chamber beside Acton's Lock, are left out so routes cannot bypass
a lock. Locks are also excluded by their OSM `lock_name`, which keeps out
Limehouse Ship Lock (to the tidal Thames) and Thames Lock at Brentford. Any
pieces left cut off from the route by these exclusions are dropped and listed
by name, so a real mapping gap is still visible.

When `data/crt/locks.geojson` is present, `graph` cross-checks every lock
against it. Each lock edge is matched to the nearest CRT lock chamber within
40 m, closest pairs first, so twin chambers pair up one to one. Matched edges
take the CRT name, lock number (such as `1A`), waterway and asset id
(`sap_func_loc`). CRT drops apostrophes (`Actons Lock`), so these are restored
from the OSM name. The build fails if a graph lock has no CRT match or if a
CRT lock chamber on the route is missing from the graph. Bow Locks and
Limehouse Ship Lock are listed as deliberately out of scope. Named OSM marinas
within 150 m of the route are written to `graph.json` for the map.

When `data/crt/facilities.geojson` is present, `graph` also writes the CRT
boater facilities within 100 m of the route to `graph.json`. Those further away
are on waterways outside the scope (the nearest dropped one is 1.7 km off).
Assets within 75 m of each other, such as a sanitary station and the tap and
bins at the same moorings, are merged into one site. The site offers all of
their services and takes the name and position of the asset with the most
services. The current data gives 16 sites from 29 CRT assets.

`graph` also writes `data/graph/graph.compact.json`, which is what the map
loads (`graph.json` stays as the full output for inspection). It keeps only
what routing and display need: node types and coordinates, edge lengths, lock
flags and names, bridges, marinas, facility sites and the two anchors. OSM ids
and tags are dropped. Nodes and edges are flat integer arrays referred to by
index, coordinates are rounded to 1e-5 degrees (about 1 m) and delta-encoded, lengths
are stored in decimetres, and edge lines are simplified with Douglas–Peucker to
2 m. The format is described in `scripts/graph-codec.mjs`. Travel times are not
stored, because they depend on the lock pace and speed chosen in the planner;
routing derives them from each edge's surveyed length and lock flag, so routes
match the full graph. This cut the shipped graph from 31.5 KB to 8.5 KB
gzipped; with the facility sites it is now 9.0 KB (`graph.json` is 33 KB). A
binary version was tried and saved under 1 KB more, so it was not adopted.

It also reports the number of graph components; more than one means there are
disconnected mapped sections to inspect. If the endpoint check fails, it reports
missing anchors or the closest vertices across the gap.

## Routing

`scripts/route-lib.mjs` finds the fastest route between two points on the
graph. `findRoute(graph, [lon, lat], [lon, lat], { lockSpeed, speedKmh })`
snaps each point to the nearest spot on any canal edge (up to 500 m away) and
returns the route line, distance, cruising and lock time, and the locks passed
in order.

### Cost model

The route minimises total travel time, not distance:

```
time = distance / cruising speed + locks passed × time per lock
```

| Setting | Value |
| --- | --- |
| Cruising speed | 6.4 km/h (4 mph, the Canal & River Trust speed limit), set with `speedKmh` |
| Lock time, `slow` | 30 minutes per lock |
| Lock time, `medium` (default) | 20 minutes per lock |
| Lock time, `fast` | 10 minutes per lock |

- Each lock costs the same fixed time, whatever its depth.
- A lock counts once it is passed through end to end. A start or finish point
  inside a lock chamber does not count that lock.
- Twin chambers are parallel edges, so a route only ever passes through one of them.
- The shortest path is found with Dijkstra's algorithm over edge times. Since
  lock time is part of the cost, the lock pace can change which way round the
  network is fastest. A short route with many locks can win at `fast` and lose
  at `slow` to a longer route with fewer locks.

For example, Packet Boat Marina to Pickett's Lock is 51.1 km with 14 locks. That
takes about 8 h of cruising, so roughly 15 h in total at `slow`, 12 h 40 m at
`medium` and 10 h 20 m at `fast`.

## Show my position

Location starts when the app opens; the location button turns it off and on.
The browser asks for permission the first time. Your position stays on your
device and isn't stored or sent anywhere.

- The blue dot is snapped onto the canal. Away from the canal it turns grey:
  at your last spot on the canal, or at the raw fix if you haven't been on it
  yet. A faint circle shows the raw GPS fix and its reported accuracy.
- When there's no trip, being on the canal needs no message: the blue dot says
  it.
- The map follows you until you pan it or a route is shown; the location
  button follows again.
- With a route planned, the trip card shows the time and distance left, the
  locks left and the next lock. **Re-plan from here** (or **Start from your
  location**) plans from where you are now.
- The trip card says when it's finding you, when GPS is weak, when you're away
  from the canal or route, and when location is blocked or unavailable. These
  messages only appear while the trip starts or ends at your location, or after
  you've pressed the location button or chosen **Your location**. With your own
  start and destination, a blocked location doesn't clutter the trip card.

Location only works on a secure page: `https://`, or `localhost` while
developing.

### Tracking

`scripts/track-lib.mjs` turns raw GPS fixes into the position shown:

- **With a planned route**, each fix is matched to the route line, close to
  where the boat was, so a fix can't match a far part of the route. Progress
  along it never goes backwards.
- **Without a route**, each fix is snapped onto the canal network, preferring
  the current canal and edges joined to it within 60 m along the canal.
- **Smoothing:** an alpha–beta filter tracks position and speed, so GPS noise
  doesn't make the dot jump about while a moving boat isn't left behind.
- **Junctions and locks:** the dot only moves onto another branch when a fix is
  clearly (8 m) nearer it, so one noisy fix near a side branch can't send it the
  wrong way. When it runs off the end of a short edge, such as a lock chamber,
  it carries on to the next one.
- **Glitches:** a fix with accuracy worse than 100 m is ignored. A fix that would
  need more than 15 km/h, or one on a canal not joined to the current one, is
  held until 3 fixes in a row agree.

### Simulated GPS

Add `?simulate` to the URL to replay a boat instead of using the device's GPS:
`?simulate` runs at 30× real time, `?simulate=60` at 60×. Until a route is
planned, the boat travels Packet Boat Marina to Pickett's Lock, so **Your
location** starts at Packet Boat Marina. Planning a route (or changing the pace)
restarts the boat at the start of the new route; clearing the route leaves it
on the one it's on. It cruises at 6.4 km/h, waits the lock time at each lock,
and has realistic GPS noise with an occasional glitch.

The tests run the same simulation over the whole Packet Boat Marina to
Pickett's Lock route, with and without a planned route, at every lock pace and
across several random seeds. They check that the dot never moves more than
30 m between 5-second fixes, never leaves the route, stays within 30 m of the
boat, and arrives with every lock passed. In a wider sweep (20 seeds, 6 m of GPS
noise) the largest step was 26 m. With poor GPS (10 m of noise) and no planned
route, a few steps of up to about 39 m remain, mostly at Little Venice junction.

## Deployment

`.github/workflows/deploy.yml` builds the site and publishes it to GitHub Pages
at **https://thhheo98.github.io/windlass/** on every push to `main`, after the
tests and lint pass. GitHub Pages serves over HTTPS, which location needs.
`vite.config.ts` sets the `/windlass/` base path for builds and
`npm run preview`; the dev server stays at `/`.

## Data licences

Details are in [`data/LICENSE.md`](data/LICENSE.md).

- **OpenStreetMap:** waterways, bridges, marinas and the background map tiles
  are © OpenStreetMap contributors, under the
  [Open Database License (ODbL)](https://www.openstreetmap.org/copyright). The
  graph files built from them are offered under the ODbL too.
- **Canal & River Trust:** lock and facility data is © Canal & River Trust
  copyright and database rights reserved, and © Crown copyright and database
  rights, Ordnance Survey 100022432. It contains public sector information licensed under the
  [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).

The map's attribution line credits both.

## Run the tests

```sh
npm test
npm run lint
```

`npm test` runs every `scripts/*.test.mjs`: the graph build, the compact
format, routing, place search and GPS tracking.
