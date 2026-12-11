# Data sources

## State boundaries

- **Provider** geoBoundaries, with source boundaries from the DataMeet India community and Election Commission of India.
- **Coverage** Arunachal Pradesh, Assam, Manipur, Meghalaya, Mizoram, Nagaland, Sikkim and Tripura.
- **Source** [India ADM1 release v6.0.0 metadata](https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/v6.0.0/releaseData/gbOpen/IND/ADM1/geoBoundaries-IND-ADM1-metaData.json). The importer uses the simplified release file and verifies its published Git LFS checksum.
- **License** [Creative Commons Attribution 2.5 India](https://creativecommons.org/licenses/by/2.5/in/).
- **Processing** Select the eight states by ISO 3166-2 code, display standardized state names, reject duplicate or missing state records, and repair polygon geometries with PostGIS. Store polygons in EPSG:4326, enforce validity in the database, and derive geodesic area from the resulting geometry.
- **Provenance** The importer generates a dataset manifest containing the exact download URL, license, revision, UTC timestamps and SHA-256. The dataset catalog shows the manifest after a successful database import.
- **Limitations** Boundaries reflect the 2011 reference year. Derived areas describe simplified geometry and are for planning and visualization.

Credit geoBoundaries and DataMeet India when displaying or redistributing these boundaries. The catalog links to the source license.

## District boundaries

- **Source** [geoBoundaries India ADM2 v6.0.0](https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/v6.0.0/releaseData/gbOpen/IND/ADM2/geoBoundaries-IND-ADM2-metaData.json), originally from Pathways Data Pvt. Ltd. and India's Local Government Directory.
- **License** [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
- **Reference year** 2021. The simplified geometries are validated in PostGIS and assigned to a state when more than half the district polygon overlaps that state. The process requires coverage across all eight states.
- **Integrity** The importer verifies the published Git LFS SHA-256 and records the source URL, checksum and timestamps.

## OpenStreetMap driving network

- **Source** [Geofabrik North-Eastern Zone archive](https://download.geofabrik.de/asia/india/north-eastern-zone/) dated 2026-11-01. The graph extends to the extract boundary where the mapped roads continue beyond the state outlines.
- **License and attribution** © OpenStreetMap contributors. [OpenStreetMap copyright and ODbL](https://www.openstreetmap.org/copyright). The derived road database is distributed under ODbL 1.0 when redistributed.
- **Processing** Read OSM PBF with PyOsmium, filter passenger-car ways, preserve way and node IDs, and bulk-load directed road segments into PostGIS. Simplified display at regional zooms shows roads of secondary class and above.
- **Integrity** The importer checks the publisher's MD5 and records a SHA-256 digest of the imported file. Live closures, traffic and road condition observations are outside the dataset.

