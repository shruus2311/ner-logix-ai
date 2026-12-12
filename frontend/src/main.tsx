import {useEffect, useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider, useMutation, useQuery} from '@tanstack/react-query';
import maplibregl from 'maplibre-gl';
import type {Feature, FeatureCollection, MultiPolygon, Polygon} from 'geojson';
import {ArrowDownUp, ArrowUpRight, ChartNoAxesColumnIncreasing, Download, Layers, Link, Map, MapPin, Route, ScanLine, Search} from 'lucide-react';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import {Workspace} from './Workspace';
import './workspace.css';
import {apiHeaders} from './apiHeaders';

type State = Feature<MultiPolygon, {name: string; areaKm2: number}>;
type States = FeatureCollection<MultiPolygon, State['properties']>;
type District = {name: string; state: string};
type Area = Polygon | MultiPolygon;
type Districts = FeatureCollection<Area, District>;
type Point = {longitude: number; latitude: number};
const guwahati = {
  origin: {longitude: 91.745, latitude: 26.168},
  destination: {longitude: 91.758, latitude: 26.180},
};
type Pick = 'origin' | 'destination';
type Preference = 'DISTANCE' | 'TIME';
type RouteRequest = {origin: Point; destination: Point; preference: Preference; avoid?: Point};
const preferenceLabel = {DISTANCE: 'Shortest distance', TIME: 'Estimated fastest'};
type Snap = Point & {distanceMeters: number};
type RouteResult = {
  geometry: GeoJSON.LineString | GeoJSON.Point;
  distanceMeters: number; durationSeconds: number;
  origin: Snap; destination: Snap; segments: number; algorithm: string;
};
type Dataset = {
  datasetId: string; recordCount: number; processingDate: string;
};
type DistrictRoadProfile = {
  areaSquareKilometers: number;
  kilometers: number;
  kilometersPer100SquareKilometers: number;
  roadClasses: {name: string; segments: number; kilometers: number}[];
};
const metric = new Intl.NumberFormat('en-IN', {maximumFractionDigits: 1});

const region: maplibregl.LngLatBoundsLike = [[87.5, 21.7], [97.7, 30]];
const empty: States = {type: 'FeatureCollection', features: []};
const emptyDistricts: Districts = {type: 'FeatureCollection', features: []};
const emptyFeatures: FeatureCollection = {type: 'FeatureCollection', features: []};
const searchText = (value: string) => value.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

async function get<T>(path: string): Promise<T> {
  const response = await fetch(path, {headers:apiHeaders()});
  if (response.status === 503 || response.status === 504) {
    throw new Error('The map service is starting. Try again in a moment.');
  }
  if (!response.ok) throw new Error('The server returned HTTP ' + response.status);
  return response.json();
}

async function requestRoute(request: RouteRequest): Promise<RouteResult> {
  const response = await fetch('/api/routes', {
    method: 'POST', headers: {...apiHeaders(),'Content-Type': 'application/json'}, body: JSON.stringify(request),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.detail ?? 'Routing failed (HTTP ' + response.status + ').');
  }
  return response.json();
}

function readSharedRoute(): RouteRequest | undefined {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const parsePoint = (key: Pick | 'avoid') => {
    const parts = params.get(key)?.split(',') ?? [];
    if (parts.length !== 2 || parts.some(part => !part.trim())) return undefined;
    const [longitude, latitude] = parts.map(Number);
    if (longitude >= 87 && longitude <= 98 && latitude >= 21 && latitude <= 30.5) {
      return {longitude, latitude};
    }
    return undefined;
  };
  const origin = parsePoint('origin');
  const destination = parsePoint('destination');
  const preference = params.get('mode') === 'TIME' ? 'TIME' : 'DISTANCE';
  if (origin && destination) return {origin, destination, preference, avoid: parsePoint('avoid')};
}

function shareUrl(route: RouteRequest) {
  const url = new URL(window.location.href);
  url.searchParams.set('view','routes');
  const params = new URLSearchParams({
    origin: [route.origin.longitude, route.origin.latitude].join(','),
    destination: [route.destination.longitude, route.destination.latitude].join(','),
    mode: route.preference,
  });
  if (route.avoid) params.set('avoid', [route.avoid.longitude, route.avoid.latitude].join(','));
  url.hash = params.toString();
  return url.href;
}

function downloadRoute(primary: RouteResult, preference: Preference,
  alternative?: {route: RouteResult; preference: Preference}) {
  const toFeature = (result: RouteResult, mode: Preference): Feature => ({
    type: 'Feature',
    geometry: result.geometry,
    properties: {
      preference: mode,
      distanceMeters: result.distanceMeters,
      estimatedDurationSeconds: result.durationSeconds,
      attribution: '© OpenStreetMap contributors',
      license: 'https://www.openstreetmap.org/copyright',
    },
  });
  const features = [toFeature(primary, preference)];
  if (alternative) features.push(toFeature(alternative.route, alternative.preference));
  const file: FeatureCollection = {type: 'FeatureCollection', features};
  const objectUrl = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], {type: 'application/geo+json'}));
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = 'ner-logix-routes.geojson';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function fit(map: maplibregl.Map, feature?: Feature<Area>) {
  const bounds = new maplibregl.LngLatBounds();
  if (feature) {
    const geometry = feature.geometry;
    const positions = geometry.type === 'Polygon' ? geometry.coordinates.flat() : geometry.coordinates.flat(2);
    for (const [longitude, latitude] of positions) bounds.extend([longitude, latitude]);
  }
  map.fitBounds(feature ? bounds : region, {padding: 35, duration: 350, maxZoom: 9});
}

function ExplorerMap({data, districts, selected, activeDistrict, show, showDistricts, roadVersion, showRoads,
  picking, points, route, alternative, onSelect, onDistrict, onPick}: {
  data: States; districts: Districts; selected?: State;
  activeDistrict?: Feature<Area, District>; show: boolean; showDistricts: boolean;
  roadVersion?: string; showRoads: boolean; picking?: Pick;
  points: Partial<Record<Pick, Point>>; route?: RouteResult; alternative?: RouteResult; onSelect: (id: string) => void;
  onDistrict: (district: District) => void; onPick: (coordinate: Point) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [coordinates, setCoordinates] = useState('');
  const [error, setError] = useState(false);
  const actions = useRef({picking, onSelect, onDistrict, onPick});
  useEffect(() => {actions.current = {picking, onSelect, onDistrict, onPick};},
    [picking, onSelect, onDistrict, onPick]);

  useEffect(() => {
    if (!container.current) return;
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        transformRequest: url => url.startsWith(window.location.origin+'/api/')
          ? {url,headers:apiHeaders()} : {url},
        container: container.current, bounds: region,
        fitBoundsOptions: {padding: 35},
        style: {version: 8, sources: {}, layers: [
          {id: 'background', type: 'background', paint: {'background-color': '#101010'}},
        ]},
        attributionControl: false,
      });
    } catch {
      setError(true);
      return;
    }
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl(), 'top-right');
    map.addControl(new maplibregl.FullscreenControl(), 'top-right');
    map.addControl(new maplibregl.ScaleControl(), 'bottom-left');
    map.on('load', () => {
      map.addSource('states', {type: 'geojson', data: empty});
      map.addLayer({id: 'state-fill', type: 'fill', source: 'states', paint: {
        'fill-color': ['case', ['boolean', ['feature-state', 'selected'], false], '#e63946', '#34272a'],
        'fill-opacity': 0.8,
      }});
      map.addLayer({id: 'state-border', type: 'line', source: 'states', paint: {
        'line-color': '#8e6570', 'line-width': 1.3,
      }});
      map.addSource('districts', {type: 'geojson', data: emptyDistricts});
      map.addLayer({id: 'district-fill', type: 'fill', source: 'districts',
        paint: {'fill-color': '#8e6570', 'fill-opacity': 0.06}});
      map.addLayer({id: 'district-outline', type: 'line', source: 'districts',
        paint: {'line-color': '#9a8c90', 'line-width': 0.8, 'line-dasharray': [2, 2]}});
      map.addSource('route', {type: 'geojson', data: emptyFeatures});
      map.addLayer({id: 'route-line', type: 'line', source: 'route', filter: ['==', '$type', 'LineString'],
        paint: {'line-color': ['case', ['has', 'alternative'], '#d5d5d5', '#ff6573'], 'line-width': 5}});
      map.addLayer({id: 'route-points', type: 'circle', source: 'route', filter: ['==', '$type', 'Point'],
        paint: {'circle-radius': 6, 'circle-color': ['get', 'color'],
          'circle-stroke-color': '#101418', 'circle-stroke-width': 2}});
      map.on('click', event => {
        const current = actions.current;
        if (current.picking) {
          current.onPick({longitude: event.lngLat.lng, latitude: event.lngLat.lat});
          return;
        }
        const district = map.queryRenderedFeatures(event.point, {layers: ['district-fill']})[0];
        if (district) {
          current.onDistrict({name: district.properties.name, state: district.properties.state});
          return;
        }
        const state = map.queryRenderedFeatures(event.point, {layers: ['state-fill']})[0];
        if (state?.id !== undefined) current.onSelect(String(state.id));
      });
      setLoaded(true);
    });
    map.on('mousemove', event => setCoordinates(
      event.lngLat.lat.toFixed(4) + '° N · ' + event.lngLat.lng.toFixed(4) + '° E'
    ));
    const observer = new ResizeObserver(() => map.resize());
    observer.observe(container.current);
    return () => {observer.disconnect(); map.remove(); mapRef.current = null;};
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (loaded && map) (map.getSource('states') as maplibregl.GeoJSONSource).setData(data);
  }, [data, loaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map) return;
    map.removeFeatureState({source: 'states'});
    if (selected?.id !== undefined) {
      map.setFeatureState({source: 'states', id: selected.id}, {selected: true});
      fit(map, selected);
    }
  }, [selected, loaded]);

  useEffect(() => {
    if (!loaded) return;
    for (const layer of ['state-fill', 'state-border']) {
      mapRef.current?.setLayoutProperty(layer, 'visibility', show ? 'visible' : 'none');
    }
  }, [loaded, show]);

  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map) return;
    (map.getSource('districts') as maplibregl.GeoJSONSource).setData(districts);
    for (const layer of ['district-fill', 'district-outline']) {
      map.setLayoutProperty(layer, 'visibility', showDistricts ? 'visible' : 'none');
    }
  }, [loaded, districts, showDistricts]);

  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map) return;
    map.setPaintProperty('district-fill', 'fill-opacity', activeDistrict?.id === undefined
      ? 0.06 : ['case', ['==', ['id'], activeDistrict.id], 0.40, 0.06]);
    if (activeDistrict) fit(map, activeDistrict);
  }, [loaded, activeDistrict]);

  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map || !roadVersion) return;
    const template = window.location.origin + '/api/roads/{z}/{x}/{y}.mvt?v=' + encodeURIComponent(roadVersion);
    map.addSource('roads', {type: 'vector', tiles: [template], minzoom: 5, maxzoom: 14});
    map.addLayer({id: 'road-lines', type: 'line', source: 'roads', 'source-layer': 'roads',
      paint: {'line-color': '#c2976a', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.6, 13, 1.75],
        'line-opacity': 0.74}}, 'route-line');
    return () => {
      if (mapRef.current !== map) return;
      map.removeLayer('road-lines');
      map.removeSource('roads');
    };
  }, [loaded, roadVersion]);

  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer('road-lines')) map.setLayoutProperty('road-lines', 'visibility', showRoads ? 'visible' : 'none');
  }, [loaded, roadVersion, showRoads]);

  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map) return;
    map.getCanvas().style.cursor = picking ? 'crosshair' : '';
    const features: Feature[] = [];
    if (alternative?.geometry.type === 'LineString') {
      features.push({type: 'Feature', geometry: alternative.geometry, properties: {alternative: true}});
    }
    if (route?.geometry.type === 'LineString') {
      features.push({type: 'Feature', geometry: route.geometry, properties: {}});
    }
    for (const key of ['origin', 'destination'] as const) {
      const point = route?.[key] ?? points[key];
      if (!point) continue;
      features.push({type: 'Feature', properties: {color: key === 'origin' ? '#ffffff' : '#e63946'},
        geometry: {type: 'Point', coordinates: [point.longitude, point.latitude]}});
    }
    (map.getSource('route') as maplibregl.GeoJSONSource).setData({type: 'FeatureCollection', features});
  }, [loaded, picking, points, route, alternative]);

  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map || !route) return;
    if (route.geometry.type === 'Point') {
      map.easeTo({center: [route.origin.longitude, route.origin.latitude], zoom: 12});
      return;
    }
    const bounds = new maplibregl.LngLatBounds();
    for (const [x, y] of route.geometry.coordinates) bounds.extend([x, y]);
    if (alternative?.geometry.type === 'LineString') {
      for (const [x, y] of alternative.geometry.coordinates) bounds.extend([x, y]);
    }
    map.fitBounds(bounds, {padding: 45, maxZoom: 14, duration: 450});
  }, [loaded, route, alternative]);

  return <section className="map-frame" aria-label="Interactive state boundaries">
    <div className="map" ref={container} />
    {error && <p className="map-message" role="alert">Map rendering requires WebGL. State records remain available in the sidebar.</p>}
    <button className="fit" title="Fit Northeast India" aria-label="Fit Northeast India"
      disabled={!loaded} onClick={() => {if (mapRef.current) fit(mapRef.current);}}><ScanLine size={17}/></button>
    <div className="map-caption"><span>{coordinates || 'WGS 84'}</span>
      <a href="https://www.geoboundaries.org/">geoBoundaries</a>
      {roadVersion && <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>}
    </div>
  </section>;
}

function App({initialView = 'route'}: {initialView?: 'route' | 'district'}) {
  const [sharedRoute] = useState(readSharedRoute);
  const [search, setSearch] = useState('');
  const [searchLayer, setSearchLayer] = useState<'state' | 'district'>('state');
  const [coordinatesOpen, setCoordinatesOpen] = useState(false);
  const [simulationOpen, setSimulationOpen] = useState(!!sharedRoute?.avoid);
  const [sharedAvoid, setSharedAvoid] = useState(sharedRoute?.avoid);
  const [selectedId, setSelectedId] = useState<string>();
  const [selectedDistrict, setSelectedDistrict] = useState<District>();
  const [inspectorView, setInspectorView] = useState<'route' | 'district'>(initialView);
  const [referenceDistrict, setReferenceDistrict] = useState<{district: District; density: number}>();
  const [show, setShow] = useState(true);
  const [showDistricts, setShowDistricts] = useState(true);
  const [showRoads, setShowRoads] = useState(true);
  const [picking, setPicking] = useState<Pick>();
  const [points, setPoints] = useState<Partial<Record<Pick, Point>>>(sharedRoute ?? {});
  const [preference, setPreference] = useState<Preference>(sharedRoute?.preference ?? 'DISTANCE');
  const [shareStatus, setShareStatus] = useState<'copied' | 'manual'>();
  const states = useQuery({queryKey: ['states'], queryFn: () => get<States>('/api/states'), retry: 1});
  const datasets = useQuery({queryKey: ['datasets'], queryFn: () => get<Dataset[]>('/api/datasets'), retry: 1});
  const districts = useQuery({queryKey: ['districts'], queryFn: () => get<Districts>('/api/districts'), retry: 1});
  const roadVersion = datasets.data?.find(dataset => dataset.datasetId === 'osm-northeast-roads')?.processingDate;
  const routing = useMutation({mutationFn: requestRoute});
  const comparison = useMutation({mutationFn: requestRoute});
  const resetRoutes = () => {routing.reset(); comparison.reset(); setShareStatus(undefined);};
  const calculate = (request: RouteRequest) => {
    comparison.reset();
    setShareStatus(undefined);
    routing.mutate(request);
  };
  async function copyRoute() {
    if (!routing.variables) return;
    try {
      await navigator.clipboard.writeText(shareUrl(routing.variables));
      setShareStatus('copied');
    } catch {
      setShareStatus('manual');
    }
  }
  const data = states.data ?? empty;
  const filtered = useMemo(() => data.features.filter(state =>
    searchText(state.properties.name).includes(searchText(search))), [data, search]);
  const filteredDistricts = useMemo(() => (districts.data?.features ?? []).filter(feature =>
    searchText(feature.properties.name + ' ' + feature.properties.state).includes(searchText(search))
  ), [districts.data, search]);
  const selected = data.features.find(state => state.id === selectedId);
  const activeDistrict = districts.data?.features.find(({properties}) =>
    properties.name === selectedDistrict?.name && properties.state === selectedDistrict?.state);
  const districtId = activeDistrict?.id;
  const profile = useQuery({
    queryKey: ['district-road-profile', districtId, roadVersion],
    queryFn: () => get<DistrictRoadProfile>('/api/districts/' + encodeURIComponent(String(districtId)) + '/road-profile'),
    enabled: !!roadVersion && districtId !== undefined,
    staleTime: 15 * 60_000,
  });
  const selectState = (id: string) => {setSelectedDistrict(undefined); setSelectedId(id); setInspectorView('district');};
  const selectDistrict = (district: District) => {setSelectedId(undefined); setSelectedDistrict(district); setInspectorView('district');};
  const clearSelection = () => {setSelectedId(undefined); setSelectedDistrict(undefined);};
  const chooseDistrict = (district: District) => {
    selectDistrict(district);
    setShowDistricts(true);
  };
  function demoRoute() {
    setPicking(undefined);
    setShowRoads(true);
    setPoints(guwahati);
    setSharedAvoid(undefined);
    calculate({...guwahati, preference});
  }

  return <>
    <header><div className="brand"><span className="brand-mark"><Map size={21}/></span><strong>NER LOGIX <span>AI</span></strong></div>
      <span className="network-status" role="status" data-ready={!!roadVersion}>
        <span aria-hidden="true"/>{roadVersion ? 'Road network ready' : datasets.isError ? 'Road network unavailable' : 'Loading road network'}
      </span>
    </header>
    <section className="overview" aria-label="Regional overview">
      <div><p className="eyebrow"><MapPin size={14}/> Regional logistics intelligence</p><h1>Northeast India</h1>
        <p className="overview-copy">Compare driving routes and investigate district road access.</p></div>
      <dl className="metrics">
        <div><dt>States</dt><dd>{states.data ? data.features.length.toLocaleString('en-IN') : '—'}</dd></div>
        <div><dt>Districts</dt><dd>{districts.data ? districts.data.features.length.toLocaleString('en-IN') : '—'}</dd></div>
        <div><dt>Road segments</dt><dd>{datasets.data?.find(d => d.datasetId === 'osm-northeast-roads')?.recordCount.toLocaleString('en-IN') ?? '—'}</dd></div>
      </dl>
    </section>
    <main className="workspace">
      <aside className="panel layers">
        <h2><Layers size={16}/> Map layers</h2>
        <label className="layer"><input type="checkbox" checked={show} onChange={event => setShow(event.target.checked)}/> State boundaries</label>
        <label className="layer"><input type="checkbox" checked={showDistricts} onChange={event => setShowDistricts(event.target.checked)}/> District boundaries</label>
        {districts.isError && <p role="alert">District boundaries could not load. <button onClick={() => districts.refetch()}>Retry</button></p>}
        {districts.isSuccess && !districts.data.features.length && <p>District data is awaiting import.</p>}
        <label className="layer"><input type="checkbox" checked={showRoads} onChange={event => setShowRoads(event.target.checked)}/> OpenStreetMap roads</label>
        {datasets.isSuccess && !roadVersion && <p>Road data is awaiting import.</p>}
        {datasets.isError && <p role="alert">{datasets.error.message} <button onClick={() => datasets.refetch()}>Retry roads</button></p>}
        <h2>Find a place</h2>
        <div className="search-scope">
          <button aria-pressed={searchLayer === 'state'} onClick={() => setSearchLayer('state')}>States</button>
          <button aria-pressed={searchLayer === 'district'} onClick={() => setSearchLayer('district')}>Districts</button>
        </div>
        <label className="search"><Search size={16}/><input aria-label={'Find a ' + searchLayer} placeholder={'Find a ' + searchLayer} value={search} onChange={event => setSearch(event.target.value)}/></label>
        {states.isPending && <p role="status">Loading state boundaries…</p>}
        {states.isError && <p role="alert">Could not load boundaries. <button onClick={() => states.refetch()}>Retry</button></p>}
        {states.isSuccess && !data.features.length && <p>Import the boundary dataset to populate this map.</p>}
        {searchLayer === 'state' && data.features.length > 0 && !filtered.length && <p>No states match your search.</p>}
        {searchLayer === 'state' && <ul className="states">{filtered.map(state => <li key={state.id}>
          <button aria-pressed={state.id === selectedId} onClick={() => {selectState(String(state.id)); setShow(true);}}>
            {state.properties.name}
          </button>
        </li>)}</ul>}
        {searchLayer === 'district' && <ul className="states district-list">{filteredDistricts.map(feature => <li key={feature.id}>
          <button aria-pressed={selectedDistrict?.name === feature.properties.name && selectedDistrict.state === feature.properties.state}
            onClick={() => chooseDistrict(feature.properties)}>
            <span>{feature.properties.name}</span><small>{feature.properties.state}</small>
          </button>
        </li>)}</ul>}
        {searchLayer === 'district' && districts.data?.features.length && !filteredDistricts.length
          ? <p>No districts match your search.</p> : null}
      </aside>
      <ExplorerMap data={data} districts={districts.data ?? emptyDistricts} selected={selected} activeDistrict={activeDistrict} show={show}
        showDistricts={showDistricts} roadVersion={roadVersion} showRoads={showRoads} picking={picking}
        points={points} route={routing.data} alternative={comparison.data} onSelect={selectState} onDistrict={selectDistrict}
        onPick={coordinate => {
          if (!picking) return;
          resetRoutes();
          setSharedAvoid(undefined);
          setPoints(previous => ({...previous, [picking]: coordinate}));
          setPicking(undefined);
        }}/>
      <aside className="panel inspector">
        <div className="inspector-switch" role="group" aria-label="Analysis tools">
          <button aria-pressed={inspectorView === 'route'} onClick={() => setInspectorView('route')}><Route size={15}/> Routes</button>
          <button aria-pressed={inspectorView === 'district'} onClick={() => setInspectorView('district')}><ChartNoAxesColumnIncreasing size={15}/> Access</button>
        </div>
        <section className="route-workspace" hidden={inspectorView !== 'route'}>
        <h2><Route size={16}/> Route planner</h2>
        {roadVersion && <button className="example-route" disabled={routing.isPending} onClick={demoRoute}>
          <Route size={15}/> Try a Guwahati route <ArrowUpRight size={14}/>
        </button>}
        </section>
        <section className="feature-details" hidden={inspectorView !== 'district'}>
        <h2>District road access</h2>
        {selectedDistrict ? <>
          <h3>{selectedDistrict.name}</h3>
          <dl><dt>Feature type</dt><dd>District boundary · ADM2</dd>
            <dt>State</dt><dd>{selectedDistrict.state}</dd>
            <dt>Reference year</dt><dd>2021</dd>
          </dl>
          <button className="plain" onClick={clearSelection}>Clear selection</button>
          {profile.fetchStatus === 'fetching' && <p role="status">Measuring mapped roads…</p>}
          {profile.isError && <p role="alert">Road profile unavailable. <button onClick={() => profile.refetch()}>Retry profile</button></p>}
          {profile.data && <div className="district-profile">
            <div className="density-value">{metric.format(profile.data.kilometersPer100SquareKilometers)} <span>km per 100 km²</span></div>
            <dl className="coverage-summary">
              <div><dt>Mapped road length</dt><dd>{metric.format(profile.data.kilometers)} km</dd></div>
              <div><dt>District area</dt><dd>{metric.format(profile.data.areaSquareKilometers)} km²</dd></div>
            </dl>
            {referenceDistrict && <div className="district-reference">
              <p><b>Reference</b> {referenceDistrict.district.name}, {referenceDistrict.district.state}</p>
              <p>{metric.format(referenceDistrict.density)} km per 100 km²</p>
              <p>Difference {new Intl.NumberFormat('en-IN', {maximumFractionDigits: 1, signDisplay: 'exceptZero'})
                .format(profile.data.kilometersPer100SquareKilometers - referenceDistrict.density)} km per 100 km²</p>
            </div>}
            <div className="reference-actions">
              <button onClick={() => {
                if (profile.data) setReferenceDistrict({district: selectedDistrict, density: profile.data.kilometersPer100SquareKilometers});
              }}>{referenceDistrict ? 'Use this district as reference' : 'Pin as reference'}</button>
              {referenceDistrict && <button onClick={() => setReferenceDistrict(undefined)}>Clear reference</button>}
            </div>
            <h4>Road length by class</h4>
            {profile.data.roadClasses.length ? <ul className="road-breakdown">{profile.data.roadClasses.map(road => (
              <li key={road.name}>
                <div><span>{road.name.replaceAll('_', ' ')}</span><b>{metric.format(road.kilometers)} km</b></div>
                <meter aria-label={road.name + ' share of mapped road length'} min={0}
                  max={profile.data.kilometers || 1} value={road.kilometers}/>
              </li>
            ))}</ul> : <p>No mapped driving segments within this boundary.</p>}
            <p>Measures mapped road supply inside the district. Population, travel time to services, and road condition require additional data.</p>
          </div>}
        </> : selected ? <>
          <h3>{selected.properties.name}</h3>
          <dl><dt>Feature type</dt><dd>State boundary · ADM1</dd>
            <dt>Geodesic area</dt><dd className="numeric">{selected.properties.areaKm2.toLocaleString('en-IN')} km²</dd>
            <dt>Coordinate system</dt><dd className="numeric">EPSG:4326</dd>
            <dt>Reference year</dt><dd>2011</dd>
          </dl>
          <button className="plain" onClick={clearSelection}>Clear selection</button>
          <p>Choose a district to measure mapped road coverage.</p>
        </> : <p>Select a district on the map or search for one to view its road profile.</p>}
        </section>
        <section className="route-details" hidden={inspectorView !== 'route'}>
        {roadVersion ? <>
          <div className="route-controls">
            {(['origin', 'destination'] as const).map(key => <div key={key}>
              <button aria-pressed={picking === key} onClick={() => {
                setPicking(picking === key ? undefined : key);
                setShowRoads(true);
              }}>{picking === key ? 'Cancel picking ' + key : 'Pick ' + key + ' on map'}</button>
              {points[key] && <div className="numeric route-coordinate">
                {points[key].latitude.toFixed(4)}° N · {points[key].longitude.toFixed(4)}° E
              </div>}
            </div>)}
            <label>Preference <select value={preference} onChange={event => {
              resetRoutes();
              setPreference(event.target.value as Preference);
            }}><option value="DISTANCE">Shortest distance</option><option value="TIME">Estimated fastest</option></select></label>
            <button className="primary-action" disabled={!points.origin || !points.destination || !!picking || routing.isPending} onClick={() => {
              if (points.origin && points.destination) {
                calculate({origin: points.origin, destination: points.destination, preference, avoid: sharedAvoid});
              }
            }}>{routing.isPending ? 'Calculating…' : 'Calculate route'}</button>
            {points.origin && points.destination && <button disabled={routing.isPending} onClick={() => {
              const {origin, destination} = points;
              if (!origin || !destination) return;
              setPicking(undefined);
              setPoints({origin: destination, destination: origin});
              calculate({origin: destination, destination: origin, preference});
            }}><ArrowDownUp size={14}/> Reverse route</button>}
            {(points.origin || points.destination) && <button onClick={() => {
              resetRoutes(); setPoints({}); setPicking(undefined); setSharedAvoid(undefined);
            }}>Clear route</button>}
            <button aria-expanded={coordinatesOpen} onClick={() => setCoordinatesOpen(!coordinatesOpen)}>
              {coordinatesOpen ? 'Hide coordinate entry' : 'Enter coordinates'}
            </button>
            {coordinatesOpen && <form className="coordinate-form" onSubmit={event => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const origin = {latitude: Number(form.get('originLat')), longitude: Number(form.get('originLng'))};
              const destination = {latitude: Number(form.get('destinationLat')), longitude: Number(form.get('destinationLng'))};
              setPicking(undefined); setPoints({origin, destination}); setSharedAvoid(undefined);
              calculate({origin, destination, preference});
            }}>
              {(['origin', 'destination'] as const).map(key => <fieldset key={key}><legend>{key}</legend>
                <label>Latitude<input type="number" name={key + 'Lat'} step="any" min="21" max="30.5" required /></label>
                <label>Longitude<input type="number" name={key + 'Lng'} step="any" min="87" max="98" required /></label>
              </fieldset>)}
              <button type="submit" disabled={routing.isPending}>Route these coordinates</button>
            </form>}
            <button aria-expanded={simulationOpen} onClick={()=>setSimulationOpen(!simulationOpen)}>
              {simulationOpen ? 'Hide simulation' : 'Simulate a road closure'}
            </button>
            {simulationOpen && <form className="coordinate-form" onSubmit={event=>{
              event.preventDefault();
              if (!points.origin || !points.destination) return;
              const values=new FormData(event.currentTarget);
              calculate({origin:points.origin,destination:points.destination,preference,
                avoid:{latitude:Number(values.get('closureLat')), longitude:Number(values.get('closureLng'))}});
            }}>
              <fieldset><legend>Simulated closure</legend>
              <label>Latitude<input name="closureLat" type="number" min="21" max="30.5" step="any" defaultValue={sharedRoute?.avoid?.latitude} required/></label>
              <label>Longitude<input name="closureLng" type="number" min="87" max="98" step="any" defaultValue={sharedRoute?.avoid?.longitude} required/></label>
              </fieldset>
              <button type="submit" disabled={!points.origin || !points.destination || routing.isPending}>Calculate with closure</button>
              <p>Excludes the nearest mapped segment for this calculation.</p>
            </form>}
          </div>
          {picking && <p role="status">Click near a road to set the {picking}.</p>}
          {routing.isError && <p role="alert">{routing.error.message}</p>}
          {routing.data && routing.variables && <div className="route-summary" aria-live="polite">
            <div className="route-label">{preferenceLabel[routing.variables.preference]}</div>
            {routing.variables.avoid && <p>Simulated closure applied.</p>}
            <strong>{(routing.data.distanceMeters / 1000).toFixed(2)} km · {(routing.data.durationSeconds / 60).toFixed(1)} min</strong>
            <p>{routing.data.algorithm} · {routing.data.segments} segments<br/>
              Snapped {Math.round(routing.data.origin.distanceMeters)} m at origin and {Math.round(routing.data.destination.distanceMeters)} m at destination.
            </p>
            <p>Planning estimate from the imported network. Turn restrictions and live conditions are outside this model.</p>
            <div className="result-actions">
              <button disabled={comparison.isPending} onClick={() => {
                if (!routing.variables) return;
                comparison.mutate(routing.variables.avoid ? {...routing.variables, avoid:undefined} :
                  {...routing.variables, preference: routing.variables.preference === 'DISTANCE' ? 'TIME' : 'DISTANCE'});
              }}>{comparison.isPending ? 'Comparing…' : routing.variables.avoid ? 'Compare without closure' : 'Compare both routes'}</button>
              <button onClick={copyRoute}><Link size={14}/> Share route</button>
              <button onClick={() => {
                if (routing.data && routing.variables) downloadRoute(routing.data, routing.variables.preference,
                  comparison.data && comparison.variables ? {route:comparison.data,preference:comparison.variables.preference} : undefined);
              }}><Download size={14}/> Export GeoJSON</button>
            </div>
            {shareStatus === 'copied' && <p role="status">Route link copied.</p>}
            {shareStatus === 'manual' && <input className="share-address" aria-label="Route link" readOnly
              onFocus={event => event.currentTarget.select()} value={shareUrl(routing.variables)} />}
            {comparison.isError && <p role="alert">{comparison.error.message}</p>}
            {comparison.data && comparison.variables && <div className="route-alternative">
              <div className="route-label">{routing.variables.avoid ? 'Without simulated closure' : preferenceLabel[comparison.variables.preference]}</div>
              <b>{(comparison.data.distanceMeters / 1000).toFixed(2)} km · {(comparison.data.durationSeconds / 60).toFixed(1)} min</b>
              <p>{Math.abs(comparison.data.distanceMeters - routing.data.distanceMeters) < 1 &&
                Math.abs(comparison.data.durationSeconds - routing.data.durationSeconds) < 1
                ? 'Both preferences returned equivalent results.'
                : 'The gray line shows the alternative where the two paths diverge.'}</p>
            </div>}
          </div>}
        </> : <p>Routing is available after the OpenStreetMap import.</p>}
        </section>
        <h2>Legend</h2><div className="legend"><span/> State boundary</div>
        <div className="legend"><span className="selected"/> Selected state</div>
        {showDistricts && <div className="legend"><span className="district-key"/> District boundary</div>}
        {showRoads && roadVersion && <div className="legend"><span className="road-key"/> OpenStreetMap road</div>}
        {routing.data && <div className="legend"><span className="route-key"/> Calculated route</div>}
        {comparison.data && <div className="legend"><span className="alternative-key"/> Alternative route</div>}
      </aside>
    </main>
  </>;
}

const client = new QueryClient({defaultOptions: {queries: {staleTime: 60_000}}});
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}>
  <Workspace explorer={view => <App key={view} initialView={view === 'access' ? 'district' : 'route'}/>}/>
</QueryClientProvider>);
