import { setWorkerUrl } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';

setWorkerUrl(mapWorkerUrl);

// OpenFreeMap serves the OpenStreetMap-based style used by the shared routing UI.
export const OPERATIONS_MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
