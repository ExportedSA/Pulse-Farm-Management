// shpjs (zipped shapefiles to GeoJSON, reprojected with the .prj) ships no types
declare module "shpjs" {
  type Collection = GeoJSON.FeatureCollection & { fileName?: string };
  function shp(input: ArrayBuffer | Uint8Array | string): Promise<Collection | Collection[]>;
  export default shp;
}
