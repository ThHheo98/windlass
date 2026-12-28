import { useId, useMemo, useRef, useState } from 'react'
import { searchPlaces, type Place, type PlaceKind } from '../scripts/place-search.mjs'
import { MY_LOCATION_LABEL, endpointLabel, type Endpoint } from './endpoint'

type Option =
  | { type: 'me' }
  | { type: 'map' }
  | { type: 'place'; place: Place }

const KIND_ICONS: Record<PlaceKind, string> = {
  area: 'M10 2.5a5 5 0 0 0-5 5c0 3.6 5 10 5 10s5-6.4 5-10a5 5 0 0 0-5-5zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4z',
  lock: 'M4 6h12v8H4zM7 6v8M13 6v8',
  marina: 'M10 3.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM10 6.5V17M7 9h6M4.5 12a5.5 5.5 0 0 0 11 0',
  facility: 'M10 3.5c-2.4 3-3.8 5-3.8 6.8a3.8 3.8 0 0 0 7.6 0c0-1.8-1.4-3.8-3.8-6.8z',
  winding: 'M7 15V9a3 3 0 0 1 6 0v3M10.5 10.5 13 13.5l2.5-3',
  bridge: 'M3 14V8h14v6h-3a4 4 0 0 0-8 0z',
}

function Glyph({ path }: { path: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20">
      <path d={path} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" />
    </svg>
  )
}

const MY_LOCATION_PATH = 'M10 3v2.5M10 14.5V17M3 10h2.5M14.5 10H17M10 6a4 4 0 1 1 0 8 4 4 0 0 1 0-8z'
const MAP_PATH = 'M3 5.5l4.5-2 5 2 4.5-2v11l-4.5 2-5-2-4.5 2zM7.5 3.5v11M12.5 5.5v11'

/**
 * A search box for one end of the trip. Typing searches canal places; the
 * list also offers your location and picking a point on the map.
 */
export function PlaceInput({
  value,
  onChange,
  onChooseOnMap,
  places,
  placeholder,
  label,
  offerMyLocation,
}: {
  value: Endpoint | null
  onChange: (endpoint: Endpoint | null) => void
  onChooseOnMap: () => void
  places: Place[]
  placeholder: string
  label: string
  offerMyLocation: boolean
}) {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  // While editing, the box shows what you type rather than the chosen place.
  const [query, setQuery] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const editing = query !== null

  const results = useMemo(() => (query ? searchPlaces(places, query, 7) : []), [places, query])
  const options: Option[] = editing
    ? [
        ...(offerMyLocation && !query ? [{ type: 'me' } as const] : []),
        ...results.map((place) => ({ type: 'place', place }) as const),
        { type: 'map' } as const,
      ]
    : []
  const activeIndex = Math.min(active, options.length - 1)

  const finish = () => {
    setQuery(null)
    setActive(0)
  }

  const choose = (option: Option) => {
    finish()
    inputRef.current?.blur()
    if (option.type === 'me') onChange({ kind: 'me' })
    else if (option.type === 'map') onChooseOnMap()
    else onChange({ kind: 'point', label: option.place.name, coord: option.place.coord })
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!editing) setQuery('')
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((index) => (options.length ? (index + step + options.length) % options.length : 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const option = options[activeIndex]
      if (option) choose(option)
    } else if (event.key === 'Escape') {
      finish()
      inputRef.current?.blur()
    }
  }

  const showList = editing && (options.length > 0 || Boolean(query))

  return (
    <div className="place-input">
      <input
        aria-activedescendant={showList && options.length ? `${listId}-${activeIndex}` : undefined}
        aria-autocomplete="list"
        aria-controls={listId}
        aria-expanded={showList}
        aria-label={label}
        autoComplete="off"
        className={value?.kind === 'me' && !editing ? 'is-my-location' : undefined}
        enterKeyHint="search"
        onBlur={finish}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
        }}
        onFocus={() => setQuery('')}
        onKeyDown={onKeyDown}
        // While you type, the chosen place stays visible as the placeholder.
        placeholder={(editing && endpointLabel(value)) || placeholder}
        ref={inputRef}
        role="combobox"
        spellCheck={false}
        type="text"
        value={editing ? query : endpointLabel(value)}
      />
      {value && !editing && (
        <button
          aria-label={`Clear ${label.toLowerCase()}`}
          className="place-clear"
          onClick={() => {
            onChange(null)
            inputRef.current?.focus()
          }}
          type="button"
        >
          <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18">
            <path d="M6 6l8 8M14 6l-8 8" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
          </svg>
        </button>
      )}
      {showList && (
        <ul className="place-options" id={listId} role="listbox">
          {options.map((option, index) => (
            <li
              aria-selected={index === activeIndex}
              className={index === activeIndex ? 'is-active' : undefined}
              id={`${listId}-${index}`}
              key={option.type === 'place' ? option.place.id : option.type}
              // Pick on mousedown, before the input's blur closes the list.
              onMouseDown={(event) => {
                event.preventDefault()
                choose(option)
              }}
              onMouseEnter={() => setActive(index)}
              role="option"
            >
              {option.type === 'me' && (
                <>
                  <span className="place-option-icon is-me">
                    <Glyph path={MY_LOCATION_PATH} />
                  </span>
                  <span className="place-option-text">
                    <strong>{MY_LOCATION_LABEL}</strong>
                  </span>
                </>
              )}
              {option.type === 'map' && (
                <>
                  <span className="place-option-icon">
                    <Glyph path={MAP_PATH} />
                  </span>
                  <span className="place-option-text">
                    <strong>Choose on map</strong>
                  </span>
                </>
              )}
              {option.type === 'place' && (
                <>
                  <span className={`place-option-icon is-${option.place.kind}`}>
                    <Glyph path={KIND_ICONS[option.place.kind]} />
                  </span>
                  <span className="place-option-text">
                    <strong>{option.place.name}</strong>
                    <small>{option.place.detail}</small>
                  </span>
                </>
              )}
            </li>
          ))}
          {query && results.length === 0 && (
            <li className="place-empty" role="presentation">
              No canal places match “{query}”. Try a lock, marina, bridge or area, or choose on the
              map.
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
