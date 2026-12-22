// Importing an existing farm map (build guide M2).
//
// Reads a Google Earth KML and a zipped shapefile in NZTM2000 (the coordinate system NZ shapefiles
// usually use) with the same code the browser uses, then imports them into a TEST farm through the
// real API, and checks that: names (and paddock numbers) from the file are kept; a shape named like a
// paddock the farm already has becomes that paddock's outline, not a second paddock; every saved
// area is within 1% of the area in the file; a shapefile without its .prj is refused; and another
// farm can't import an outline onto this farm's paddock.
// Needs DATABASE_URL and JWT_SECRET; skipped without them.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import JSZip from 'jszip';
import * as turf from '@turf/turf';
import { DOMParser } from '@xmldom/xmldom';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { parseMapFile, matchPaddocks } from '../../client/src/lib/map-import';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
const parseXml = (t: string) => new DOMParser().parseFromString(t, 'text/xml') as unknown as Document;

// ----- A Google Earth KML: two paddocks and a race (fictional, near Hamilton) -----
const ring = (lng: number, lat: number, dLng: number, dLat: number) =>
  [[lng, lat], [lng + dLng, lat], [lng + dLng, lat + dLat], [lng, lat + dLat], [lng, lat]];
const kmlCoords = (r: number[][]) => r.map(([x, y]) => `${x},${y},0`).join(' ');
const KML_P1 = ring(175.3001, -37.8001, 0.004, 0.003);
const KML_P2 = ring(175.3051, -37.8001, 0.003, 0.003);
const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>TEST farm.kmz</name>
<Placemark><name>Paddock 1</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${kmlCoords(KML_P1)}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
<Placemark><name>Paddock 2</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${kmlCoords(KML_P2)}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
<Placemark><name>Race</name><LineString><coordinates>175.3001,-37.8005,0 175.3081,-37.8005,0</coordinates></LineString></Placemark>
</Document></kml>`;

// ----- A Google My Maps export: layers (folders) and the colours each shape was drawn in (fictional) -----
// My Maps writes each style as a StyleMap (normal and highlight) over two Styles, with KML colours as aabbggrr
const MY_MAPS_KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>TEST farm</name>
<Style id="poly-1A237E-1200-77-normal"><LineStyle><color>ff7e231a</color><width>1.2</width></LineStyle><PolyStyle><color>4d7e231a</color><fill>1</fill><outline>1</outline></PolyStyle></Style>
<Style id="poly-1A237E-1200-77-highlight"><LineStyle><color>ff7e231a</color><width>1.8</width></LineStyle><PolyStyle><color>997e231a</color><fill>1</fill><outline>1</outline></PolyStyle></Style>
<StyleMap id="poly-1A237E-1200-77"><Pair><key>normal</key><styleUrl>#poly-1A237E-1200-77-normal</styleUrl></Pair><Pair><key>highlight</key><styleUrl>#poly-1A237E-1200-77-highlight</styleUrl></Pair></StyleMap>
<Style id="line-E65100-3000-normal"><LineStyle><color>ff0051e6</color><width>3</width></LineStyle></Style>
<StyleMap id="line-E65100-3000"><Pair><key>normal</key><styleUrl>#line-E65100-3000-normal</styleUrl></Pair></StyleMap>
<Style id="icon-1899-0288D1-normal"><IconStyle><color>ffd18802</color><scale>1</scale><Icon><href>https://www.gstatic.com/mapspro/images/stock/503-wht-blank_maps.png</href></Icon></IconStyle></Style>
<StyleMap id="icon-1899-0288D1"><Pair><key>normal</key><styleUrl>#icon-1899-0288D1-normal</styleUrl></Pair></StyleMap>
<Folder><name>Paddocks</name>
<Placemark><name>Paddock 1</name><styleUrl>#poly-1A237E-1200-77</styleUrl><Polygon><outerBoundaryIs><LinearRing><tessellate>1</tessellate><coordinates>${kmlCoords(KML_P1)}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
</Folder>
<Folder><name>TEST Races</name>
<Placemark><name>Main race</name><styleUrl>#line-E65100-3000</styleUrl><LineString><tessellate>1</tessellate><coordinates>175.3001,-37.8005,0 175.3081,-37.8005,0</coordinates></LineString></Placemark>
</Folder>
<Folder><name>TEST Troughs</name>
<Placemark><name>Trough 1</name><styleUrl>#icon-1899-0288D1</styleUrl><Point><coordinates>175.3021,-37.7991,0</coordinates></Point></Placemark>
<Placemark><name>Trough 2</name><styleUrl>#icon-1899-0288D1</styleUrl><Point><coordinates>175.3061,-37.7991,0</coordinates></Point></Placemark>
</Folder>
</Document></kml>`;

// ----- A zipped shapefile in NZTM2000 (EPSG:2193), written here -----
const NZTM_PRJ = 'PROJCS["NZGD_2000_New_Zealand_Transverse_Mercator",GEOGCS["GCS_NZGD_2000",DATUM["D_NZGD_2000",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",1600000.0],PARAMETER["False_Northing",10000000.0],PARAMETER["Central_Meridian",173.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
// Rectangles in metres: [east, north, width, height] -> planar areas 7.5 ha and 4 ha
const SHP_PADDOCKS = [
  { name: 'TEST Back flat', no: 11, box: [1800000, 5815000, 300, 250] },
  { name: 'TEST Hill', no: 12, box: [1800400, 5815000, 200, 200] },
];
const planarHa = ([, , w, h]: number[]) => (w * h) / 10000;

function shapefile(withPrj = true) {
  const rings = SHP_PADDOCKS.map(({ box: [x, y, w, h] }) => [[x, y], [x, y + h], [x + w, y + h], [x + w, y], [x, y]]); // clockwise
  const all = rings.flat();
  const bbox = [Math.min(...all.map(p => p[0])), Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[0])), Math.max(...all.map(p => p[1]))];
  const header = (lengthWords: number) => {
    const b = Buffer.alloc(100);
    b.writeInt32BE(9994, 0); b.writeInt32BE(lengthWords, 24); b.writeInt32LE(1000, 28); b.writeInt32LE(5, 32);
    bbox.forEach((v, i) => b.writeDoubleLE(v, 36 + i * 8));
    return b;
  };
  const records: Buffer[] = [];
  const index: Buffer[] = [];
  let offset = 50;
  rings.forEach((r, i) => {
    const content = Buffer.alloc(44 + 4 + r.length * 16);
    content.writeInt32LE(5, 0);
    const xs = r.map(p => p[0]), ys = r.map(p => p[1]);
    [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].forEach((v, k) => content.writeDoubleLE(v, 4 + k * 8));
    content.writeInt32LE(1, 36); content.writeInt32LE(r.length, 40); content.writeInt32LE(0, 44);
    r.forEach(([x, y], k) => { content.writeDoubleLE(x, 48 + k * 16); content.writeDoubleLE(y, 56 + k * 16); });
    const rh = Buffer.alloc(8);
    rh.writeInt32BE(i + 1, 0); rh.writeInt32BE(content.length / 2, 4);
    records.push(rh, content);
    const ix = Buffer.alloc(8);
    ix.writeInt32BE(offset, 0); ix.writeInt32BE(content.length / 2, 4);
    index.push(ix);
    offset += (8 + content.length) / 2;
  });
  const shpBody = Buffer.concat(records);
  const shpFile = Buffer.concat([header((100 + shpBody.length) / 2), shpBody]);
  const shxFile = Buffer.concat([header((100 + index.length * 8) / 2), ...index]);
  // dBASE III table: PDK_NAME (text) and PDK_NO (number)
  const fields = [{ name: 'PDK_NAME', type: 'C', len: 40 }, { name: 'PDK_NO', type: 'N', len: 4 }];
  const recordLen = 1 + fields.reduce((n, f) => n + f.len, 0);
  const headerLen = 32 + fields.length * 32 + 1;
  const dbf = Buffer.alloc(headerLen + SHP_PADDOCKS.length * recordLen + 1, 0);
  dbf.writeUInt8(0x03, 0); dbf.writeUInt8(126, 1); dbf.writeUInt8(12, 2); dbf.writeUInt8(3, 3);
  dbf.writeUInt32LE(SHP_PADDOCKS.length, 4); dbf.writeUInt16LE(headerLen, 8); dbf.writeUInt16LE(recordLen, 10);
  fields.forEach((f, i) => {
    dbf.write(f.name, 32 + i * 32, 'ascii'); dbf.write(f.type, 32 + i * 32 + 11, 'ascii'); dbf.writeUInt8(f.len, 32 + i * 32 + 16);
  });
  dbf.writeUInt8(0x0d, headerLen - 1);
  SHP_PADDOCKS.forEach((p, i) => {
    const at = headerLen + i * recordLen;
    dbf.write(' ', at, 'ascii');
    dbf.write(p.name.padEnd(40), at + 1, 'ascii');
    dbf.write(String(p.no).padStart(4), at + 41, 'ascii');
  });
  dbf.writeUInt8(0x1a, dbf.length - 1);
  const zip = new JSZip();
  zip.file('paddocks.shp', shpFile); zip.file('paddocks.shx', shxFile); zip.file('paddocks.dbf', dbf);
  if (withPrj) zip.file('paddocks.prj', NZTM_PRJ);
  return zip.generateAsync({ type: 'arraybuffer' });
}

describe.skipIf(!live)('importing an existing farm map', () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let farmId = '', owner = '', other = '', paddock2 = '';
  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const within1pc = (saved: number, file: number) => Math.abs(saved - file) / file;

  async function member(farm: string, role: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${`TEST Import ${role}`}, ${`test-import-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return generateToken({ userId: id, farmId: farm, role, name: `TEST Import ${role}` } as any);
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json({ limit: '5mb' }));
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Import Farm A') RETURNING id`)).id;
    const otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Import Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    owner = await member(farmId, 'owner');
    other = await member(otherFarm, 'owner');
    // A paddock the farm already has, with no outline yet
    paddock2 = (await one(sql`INSERT INTO pastures (farm_id, name, paddock_number, area, status) VALUES (${farmId}, 'Paddock 2', 2, 3, 'available') RETURNING id`)).id;
  }, 120_000);

  afterAll(async () => {
    if (systemDb && farms.length) {
      const tables = ((await systemDb.execute(sql`
        SELECT table_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'farm_id' AND table_name NOT IN ('farm_members', 'farms')`)) as any).rows.map((r: any) => r.table_name);
      for (const farm of farms) {
        for (let pass = 0; pass < 8; pass++) {
          const results = await Promise.allSettled(tables.map((t: string) =>
            systemDb.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE farm_id = ${farm}`)));
          if (results.every(r => r.status === 'fulfilled')) break;
        }
        await systemDb.execute(sql`DELETE FROM farm_members WHERE farm_id = ${farm}`);
        await systemDb.execute(sql`DELETE FROM farms WHERE id = ${farm}`);
      }
      for (const id of people) await systemDb.execute(sql`DELETE FROM users WHERE id = ${id}`);
    }
  }, 120_000);

  it('imports a Google Earth KML with its names, outlining the paddock the farm already has', async () => {
    const file = await parseMapFile('TEST farm.kml', new TextEncoder().encode(KML).buffer as ArrayBuffer, parseXml);
    expect(file.items.map(i => i.name)).toEqual(['Paddock 1', 'Paddock 2', 'Race']);
    expect(file.nameField).toBe('name');
    const areas = file.items.filter(i => i.geometry.type === 'Polygon');
    const matched = matchPaddocks(areas, [{ id: paddock2, name: 'Paddock 2', paddockNumber: 2 }]);
    expect(matched.map(i => i.pastureId)).toEqual([null, paddock2]);

    const r = await request(app).post('/api/farm-map/import').set(as(owner)).send({ as: 'paddocks', items: matched });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ created: 1, updated: 1, skipped: [] });
    for (const s of r.body.saved) {
      const fileHa = turf.area(matched[s.index].geometry as any) / 10000;
      expect(within1pc(s.areaHa, fileHa), `${s.name}: ${s.areaHa} ha saved, ${fileHa} ha in file`).toBeLessThan(0.01);
    }
    const paddocks = ((await systemDb.execute(sql`
      SELECT p.name, p.paddock_number AS no, b.change_note AS note FROM pastures p
      JOIN paddock_boundaries b ON b.pasture_id = p.id AND b.valid_to IS NULL
      WHERE p.farm_id = ${farmId} ORDER BY p.name`)) as any).rows;
    expect(paddocks).toEqual([
      { name: 'Paddock 1', no: null, note: 'Imported from file' },
      { name: 'Paddock 2', no: 2, note: 'Imported from file' },
    ]);
  }, 60_000);

  it('imports a zipped NZTM2000 shapefile with names and numbers from its fields, areas within 1%', async () => {
    const file = await parseMapFile('paddocks.zip', await shapefile(), parseXml);
    expect(file.fields).toEqual(['PDK_NAME', 'PDK_NO']);
    expect(file.nameField).toBe('PDK_NAME');
    expect(file.numberField).toBe('PDK_NO');
    expect(file.items.map(i => [i.name, i.paddockNumber])).toEqual([['TEST Back flat', 11], ['TEST Hill', 12]]);
    // Brought from metres to latitude and longitude near Hamilton
    const [lng, lat] = turf.centroid(file.items[0].geometry as any).geometry.coordinates;
    expect(lng).toBeGreaterThan(175.2); expect(lng).toBeLessThan(175.4);
    expect(lat).toBeGreaterThan(-37.9); expect(lat).toBeLessThan(-37.7);

    const r = await request(app).post('/api/farm-map/import').set(as(owner)).send({ as: 'paddocks', items: file.items });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ created: 2, updated: 0, skipped: [] });
    for (const s of r.body.saved) {
      const fileHa = planarHa(SHP_PADDOCKS[s.index].box);
      expect(within1pc(s.areaHa, fileHa), `${s.name}: ${s.areaHa} ha saved, ${fileHa} ha in file`).toBeLessThan(0.01);
    }
    const rows = ((await systemDb.execute(sql`SELECT name, paddock_number AS no FROM pastures WHERE farm_id = ${farmId} AND name LIKE 'TEST %' ORDER BY name`)) as any).rows;
    expect(rows).toEqual([{ name: 'TEST Back flat', no: 11 }, { name: 'TEST Hill', no: 12 }]);
  }, 60_000);

  it("refuses a shapefile without its .prj, since its coordinates can't be placed", async () => {
    await expect(parseMapFile('paddocks.zip', await shapefile(false), parseXml)).rejects.toThrow(/\.prj/);
  });

  it("doesn't let another farm import an outline onto this farm's paddock", async () => {
    const r = await request(app).post('/api/farm-map/import').set(as(other))
      .send({ as: 'paddocks', items: [{ geometry: { type: 'Polygon', coordinates: [KML_P1] }, name: 'TEST sneaky', pastureId: paddock2 }] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ created: 0, updated: 0 });
    expect(r.body.skipped).toHaveLength(1);
    const n = await one(sql`SELECT count(*)::int AS n FROM paddock_boundaries WHERE pasture_id = ${paddock2}`);
    expect(n.n).toBe(1);
  }, 60_000);
  it('keeps Google My Maps layers and the colours shapes and paddocks were drawn in', async () => {
    const file = await parseMapFile('TEST farm.kml', new TextEncoder().encode(MY_MAPS_KML).buffer as ArrayBuffer, parseXml);
    expect(file.groups).toEqual(['Paddocks', 'TEST Races', 'TEST Troughs']);
    expect(file.items.map(i => [i.group, i.name])).toEqual([['Paddocks', 'Paddock 1'], ['TEST Races', 'Main race'], ['TEST Troughs', 'Trough 1'], ['TEST Troughs', 'Trough 2']]);
    // The normal style of each StyleMap, colours turned from KML's aabbggrr into #rrggbb
    expect(file.items[0].style).toEqual({ color: '#1a237e', weight: 1.2, opacity: 1, fillColor: '#1a237e', fillOpacity: 0x4d / 255 });
    expect(file.items[1].style).toEqual({ color: '#e65100', weight: 3, opacity: 1 });
    expect(file.items[2].style).toEqual({ color: '#0288d1', fillColor: '#0288d1' });
    // Style fields aren't offered as name fields
    expect(file.fields).toEqual(['name']);

    // The races layer goes onto a new layer of its own, keeping its colour
    const layer = await request(app).post('/api/farm-map/layers').set(as(owner)).send({ name: 'TEST Races', color: '#e65100' });
    expect(layer.status, JSON.stringify(layer.body)).toBe(201);
    const r = await request(app).post('/api/farm-map/import').set(as(owner)).send({ as: 'layer', layerId: layer.body.id, items: [file.items[1]].map(i => ({ geometry: i.geometry, name: i.name, style: i.style })) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ created: 1, skipped: [] });
    const saved = await one(sql`SELECT name, kind, properties FROM map_features WHERE farm_id = ${farmId} AND layer_id = ${layer.body.id}`);
    expect(saved).toEqual({ name: 'Main race', kind: 'line', properties: { style: { color: '#e65100', weight: 3, opacity: 1 } } });

    // A style that isn't colours and numbers is refused
    const bad = await request(app).post('/api/farm-map/import').set(as(owner)).send({ as: 'layer', layerId: layer.body.id, items: [{ geometry: file.items[1].geometry, style: { color: 'red;background:url(x)' } }] });
    expect(bad.status).toBe(400);

    // The paddocks layer goes in as paddocks, each keeping its own colours
    const pdk = { ...file.items[0], name: 'TEST My Maps paddock' };
    const p = await request(app).post('/api/farm-map/import').set(as(owner)).send({ as: 'paddocks', items: [{ geometry: pdk.geometry, name: pdk.name, style: pdk.style }] });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const id = p.body.saved[0].id;
    const state = await request(app).get('/api/farm-map').set(as(owner));
    expect(state.body.paddocks.find((x: any) => x.id === id).mapStyle).toEqual(pdk.style);

    // The farmer can change it, or go back to the paddocks layer's colour; nothing else is accepted
    const set = await request(app).patch(`/api/farm-map/paddocks/${id}`).set(as(owner)).send({ mapStyle: { color: '#2f7d32', fillColor: '#2f7d32', fillOpacity: 0.3 } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect((await one(sql`SELECT name, map_style FROM pastures WHERE id = ${id}`))).toEqual({ name: 'TEST My Maps paddock', map_style: { color: '#2f7d32', fillColor: '#2f7d32', fillOpacity: 0.3 } });
    expect((await request(app).patch(`/api/farm-map/paddocks/${id}`).set(as(owner)).send({ mapStyle: { fillColor: 'green' } })).status).toBe(400);
    expect((await request(app).patch(`/api/farm-map/paddocks/${id}`).set(as(owner)).send({ mapStyle: null })).status).toBe(200);
    expect((await one(sql`SELECT map_style FROM pastures WHERE id = ${id}`)).map_style).toBeNull();
    // Another farm can't colour this farm's paddock
    await request(app).patch(`/api/farm-map/paddocks/${id}`).set(as(other)).send({ mapStyle: { color: '#000000' } });
    expect((await one(sql`SELECT map_style FROM pastures WHERE id = ${id}`)).map_style).toBeNull();
  }, 60_000);
});
