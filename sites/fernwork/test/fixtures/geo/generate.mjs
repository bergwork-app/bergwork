#!/usr/bin/env node
// Generates the small geo/3D viewer fixtures used by test/e2e/viewers-geo-*.spec.ts.
// Deterministic output; run `node test/fixtures/geo/generate.mjs` and commit the files.
//
//   plan.dxf      UTM 32N site plan: LWPOLYLINE, LINE, TEXT, MTEXT, INSERT (block TREE), HATCH, CIRCLE
//   parcels.zip   Shapefile bundle (.shp/.shx/.dbf/.prj/.cpg): two polygon parcels with attributes
//   cloud.xyz     3 600-point XYZ+RGB terrain, 40 m x 40 m, UTM-sized coordinates
//   part.stl      binary STL: a 20 mm cube with a 10 mm cap (two boxes)
//   pyramid.obj   OBJ pyramid
//   walls.ifc     IFC2X3: four walls and one slab, one property set on the south wall
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(here, { recursive: true });

// ───────────────────────────── DXF ─────────────────────────────
// Origin of the drawing in ETRS89 / UTM 32N (EPSG:25832), near Stuttgart.
export const E0 = 512400;
export const N0 = 5402300;
function dxf() {
  const out = [];
  const g = (code, value) => { out.push(String(code), String(value)); };
  const X = (x) => (E0 + x).toFixed(3);
  const Y = (y) => (N0 + y).toFixed(3);
  g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$ACADVER'); g(1, 'AC1015'); g(9, '$INSUNITS'); g(70, 6); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES'); g(0, 'TABLE'); g(2, 'LAYER'); g(70, 6);
  for (const [name, aci] of [['0', 7], ['WALLS', 7], ['TEXT', 3], ['TREES', 1], ['HATCH', 5], ['DIMS', 4]]) {
    g(0, 'LAYER'); g(2, name); g(70, 0); g(62, aci); g(6, 'CONTINUOUS');
  }
  g(0, 'ENDTAB'); g(0, 'ENDSEC');
  // Block TREE: a crown circle and a cross, drawn around the insertion point.
  g(0, 'SECTION'); g(2, 'BLOCKS');
  g(0, 'BLOCK'); g(8, '0'); g(2, 'TREE'); g(70, 0); g(10, 0); g(20, 0); g(30, 0); g(3, 'TREE');
  g(0, 'CIRCLE'); g(8, '0'); g(10, 0); g(20, 0); g(30, 0); g(40, 2);
  g(0, 'LINE'); g(8, '0'); g(10, -2); g(20, 0); g(30, 0); g(11, 2); g(21, 0); g(31, 0);
  g(0, 'LINE'); g(8, '0'); g(10, 0); g(20, -2); g(30, 0); g(11, 0); g(21, 2); g(31, 0);
  g(0, 'ENDBLK'); g(8, '0');
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  // Outer walls: closed 40 x 25 rectangle.
  g(0, 'LWPOLYLINE'); g(5, 'A1'); g(8, 'WALLS'); g(90, 4); g(70, 1);
  for (const [x, y] of [[0, 0], [40, 0], [40, 25], [0, 25]]) { g(10, X(x)); g(20, Y(y)); }
  // Inner wall: 25 long.
  g(0, 'LINE'); g(5, 'A2'); g(8, 'WALLS'); g(10, X(20)); g(20, Y(0)); g(30, 0); g(11, X(20)); g(21, Y(25)); g(31, 0);
  // Dimension line under the building: 40 long.
  g(0, 'LINE'); g(5, 'A3'); g(8, 'DIMS'); g(10, X(0)); g(20, Y(-5)); g(30, 0); g(11, X(40)); g(21, Y(-5)); g(31, 0);
  // Room labels.
  g(0, 'TEXT'); g(5, 'A4'); g(8, 'TEXT'); g(10, X(4)); g(20, Y(14)); g(30, 0); g(40, 2.5); g(1, 'Room A');
  g(0, 'MTEXT'); g(5, 'A5'); g(8, 'TEXT'); g(10, X(24)); g(20, Y(20)); g(30, 0); g(40, 2); g(41, 14); g(71, 1);
  g(1, 'Kitchen\\PGround floor');
  // Two trees as block references.
  for (const [h, x, y] of [['A6', 50, 8], ['A7', 50, 18]]) {
    g(0, 'INSERT'); g(5, h); g(8, 'TREES'); g(2, 'TREE'); g(10, X(x)); g(20, Y(y)); g(30, 0); g(41, 1); g(42, 1); g(43, 1); g(50, 0);
  }
  // Solid hatch in the left room.
  g(0, 'HATCH'); g(5, 'A8'); g(8, 'HATCH'); g(10, 0); g(20, 0); g(30, 0); g(210, 0); g(220, 0); g(230, 1);
  g(2, 'SOLID'); g(70, 1); g(71, 0); g(91, 1);
  g(92, 2); g(72, 0); g(73, 1); g(93, 4);
  for (const [x, y] of [[2, 2], [12, 2], [12, 8], [2, 8]]) { g(10, X(x)); g(20, Y(y)); }
  g(97, 0); g(75, 0); g(76, 1); g(98, 0);
  // A manhole.
  g(0, 'CIRCLE'); g(5, 'A9'); g(8, 'DIMS'); g(10, X(-6)); g(20, Y(12)); g(30, 0); g(40, 1.5);
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

// ───────────────────────────── Shapefile ─────────────────────────────
function shapefile() {
  const parcels = [
    { flst: '127/4', area: 1250.5, ring: [[0, 0], [0, 30], [40, 30], [40, 0], [0, 0]] },   // clockwise
    { flst: '127/5', area: 980.25, ring: [[40, 0], [40, 30], [70, 30], [70, 0], [40, 0]] },
  ].map((p) => ({ ...p, ring: p.ring.map(([x, y]) => [E0 + x, N0 + y]) }));
  const all = parcels.flatMap((p) => p.ring);
  const bbox = [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))];

  const recs = parcels.map((p, i) => {
    const n = p.ring.length;
    const len = 44 + 4 + 16 * n; // type + box + numParts + numPoints + parts[1] + points
    const b = Buffer.alloc(8 + len);
    b.writeInt32BE(i + 1, 0); b.writeInt32BE(len / 2, 4);
    let o = 8;
    b.writeInt32LE(5, o); o += 4;
    const xs = p.ring.map((q) => q[0]), ys = p.ring.map((q) => q[1]);
    for (const v of [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]) { b.writeDoubleLE(v, o); o += 8; }
    b.writeInt32LE(1, o); o += 4; b.writeInt32LE(n, o); o += 4; b.writeInt32LE(0, o); o += 4;
    for (const [x, y] of p.ring) { b.writeDoubleLE(x, o); o += 8; b.writeDoubleLE(y, o); o += 8; }
    return b;
  });
  const header = (fileWords) => {
    const h = Buffer.alloc(100);
    h.writeInt32BE(9994, 0); h.writeInt32BE(fileWords, 24); h.writeInt32LE(1000, 28); h.writeInt32LE(5, 32);
    bbox.forEach((v, i) => h.writeDoubleLE(v, 36 + i * 8));
    return h;
  };
  const shpBody = Buffer.concat(recs);
  const shp = Buffer.concat([header((100 + shpBody.length) / 2), shpBody]);
  const shxRecs = Buffer.alloc(8 * recs.length);
  let off = 50;
  recs.forEach((r, i) => { shxRecs.writeInt32BE(off, i * 8); shxRecs.writeInt32BE((r.length - 8) / 2, i * 8 + 4); off += r.length / 2; });
  const shx = Buffer.concat([header((100 + shxRecs.length) / 2), shxRecs]);

  const fields = [{ name: 'FLST', type: 'C', len: 10, dec: 0 }, { name: 'AREA', type: 'N', len: 10, dec: 2 }, { name: 'OWNER', type: 'C', len: 20, dec: 0 }];
  const recLen = 1 + fields.reduce((s, f) => s + f.len, 0);
  const headLen = 32 + 32 * fields.length + 1;
  const dbf = Buffer.alloc(headLen + recLen * parcels.length + 1, 0x20);
  dbf.fill(0, 0, headLen);
  dbf.writeUInt8(3, 0); dbf.writeUInt8(126, 1); dbf.writeUInt8(10, 2); dbf.writeUInt8(14, 3);
  dbf.writeUInt32LE(parcels.length, 4); dbf.writeUInt16LE(headLen, 8); dbf.writeUInt16LE(recLen, 10);
  fields.forEach((f, i) => {
    const o = 32 + i * 32;
    dbf.write(f.name, o, 'ascii'); dbf.write(f.type, o + 11, 'ascii'); dbf.writeUInt8(f.len, o + 16); dbf.writeUInt8(f.dec, o + 17);
  });
  dbf.writeUInt8(0x0d, headLen - 1);
  const owners = ['Gemeinde Musterstadt', 'Müller'];
  parcels.forEach((p, i) => {
    let o = headLen + i * recLen;
    dbf.write(' ', o++, 'ascii');
    dbf.write(p.flst.padEnd(10), o, 'utf8'); o += 10;
    dbf.write(p.area.toFixed(2).padStart(10), o, 'ascii'); o += 10;
    const ow = Buffer.from(owners[i], 'utf8');
    ow.copy(dbf, o); o += 20;
  });
  dbf.writeUInt8(0x1a, dbf.length - 1);
  const prj = 'PROJCS["ETRS_1989_UTM_Zone_32N",GEOGCS["GCS_ETRS_1989",DATUM["D_ETRS_1989",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",9.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
  const zip = new JSZip();
  const date = new Date('2026-10-14T00:00:00Z');
  for (const [name, data] of [['parcels.shp', shp], ['parcels.shx', shx], ['parcels.dbf', dbf], ['parcels.prj', prj], ['parcels.cpg', 'UTF-8']]) {
    zip.file(name, data, { date });
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ───────────────────────────── XYZ point cloud ─────────────────────────────
function cloud() {
  const lines = ['# x y z r g b — synthetic 40 m terrain'];
  const n = 60;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = (i / (n - 1)) * 40, y = (j / (n - 1)) * 40;
      const z = 2 + 1.5 * Math.sin(x / 7) * Math.cos(y / 9);
      const r = Math.round(60 + (x / 40) * 180), gr = Math.round(200 - (y / 40) * 120), b = Math.round(60 + (z / 4) * 120);
      lines.push(`${(E0 + x).toFixed(3)} ${(N0 + y).toFixed(3)} ${(300 + z).toFixed(3)} ${r} ${gr} ${b}`);
    }
  }
  return lines.join('\n') + '\n';
}

// ───────────────────────────── STL / OBJ ─────────────────────────────
function boxTris(x0, y0, z0, x1, y1, z1) {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return f.map((t) => t.map((k) => v[k]));
}
function stl() {
  const tris = [...boxTris(0, 0, 0, 20, 20, 20), ...boxTris(5, 5, 20, 15, 15, 30)];
  const b = Buffer.alloc(84 + 50 * tris.length);
  b.write('Fernwork test part', 0, 'ascii');
  b.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    const o = 84 + i * 50;
    const [a, c, d] = t;
    const u = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], w = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const nrm = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...nrm) || 1;
    nrm.forEach((v, k) => b.writeFloatLE(v / l, o + k * 4));
    t.forEach((p, k) => p.forEach((v, m) => b.writeFloatLE(v, o + 12 + k * 12 + m * 4)));
  });
  return b;
}
function obj() {
  return ['# pyramid', 'v 0 0 0', 'v 10 0 0', 'v 10 10 0', 'v 0 10 0', 'v 5 5 12',
    'f 1 3 2', 'f 1 4 3', 'f 1 2 5', 'f 2 3 5', 'f 3 4 5', 'f 4 1 5', ''].join('\n');
}

// ───────────────────────────── IFC ─────────────────────────────
function ifc() {
  const L = [];
  let id = 0;
  const add = (s) => { id += 1; L.push(`#${id}=${s};`); return id; };
  const guid = (n) => `${n}YvctVUKr0kugbFTf53O9`.slice(0, 22).padEnd(22, 'A');
  const origin = add('IFCCARTESIANPOINT((0.,0.,0.))');
  const zdir = add('IFCDIRECTION((0.,0.,1.))');
  const xdir = add('IFCDIRECTION((1.,0.,0.))');
  const place0 = add(`IFCAXIS2PLACEMENT3D(#${origin},#${zdir},#${xdir})`);
  const ctx = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${place0},$)`);
  const unit = add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const units = add(`IFCUNITASSIGNMENT((#${unit}))`);
  const project = add(`IFCPROJECT('${guid('P')}',$,'Test house',$,$,$,$,(#${ctx}),#${units})`);
  const lp0 = add(`IFCLOCALPLACEMENT($,#${place0})`);
  const site = add(`IFCSITE('${guid('S')}',$,'Site',$,$,#${lp0},$,$,.ELEMENT.,$,$,$,$,$)`);
  const bldg = add(`IFCBUILDING('${guid('B')}',$,'House',$,$,#${lp0},$,$,.ELEMENT.,$,$,$)`);
  const storey = add(`IFCBUILDINGSTOREY('${guid('G')}',$,'Ground floor',$,$,#${lp0},$,$,.ELEMENT.,0.)`);
  add(`IFCRELAGGREGATES('${guid('R1')}',$,$,$,#${project},(#${site}))`);
  add(`IFCRELAGGREGATES('${guid('R2')}',$,$,$,#${site},(#${bldg}))`);
  add(`IFCRELAGGREGATES('${guid('R3')}',$,$,$,#${bldg},(#${storey}))`);
  const products = [];
  const solid = (px, py, pz, lx, ly, h, name, cls, n) => {
    const p = add(`IFCCARTESIANPOINT((${px.toFixed(2)},${py.toFixed(2)},${pz.toFixed(2)}))`);
    const ax = add(`IFCAXIS2PLACEMENT3D(#${p},#${zdir},#${xdir})`);
    const lp = add(`IFCLOCALPLACEMENT(#${lp0},#${ax})`);
    const p2 = add('IFCCARTESIANPOINT((0.,0.))');
    const ax2 = add(`IFCAXIS2PLACEMENT2D(#${p2},$)`);
    const prof = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,#${ax2},${lx.toFixed(2)},${ly.toFixed(2)})`);
    const sp = add(`IFCCARTESIANPOINT((${(lx / 2).toFixed(2)},${(ly / 2).toFixed(2)},0.))`);
    const sax = add(`IFCAXIS2PLACEMENT3D(#${sp},#${zdir},#${xdir})`);
    const ext = add(`IFCEXTRUDEDAREASOLID(#${prof},#${sax},#${zdir},${h.toFixed(2)})`);
    const rep = add(`IFCSHAPEREPRESENTATION(#${ctx},'Body','SweptSolid',(#${ext}))`);
    const pds = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}))`);
    const e = cls === 'SLAB'
      ? add(`IFCSLAB('${guid('E' + n)}',$,'${name}',$,$,#${lp},#${pds},$,.FLOOR.)`)
      : add(`IFCWALLSTANDARDCASE('${guid('E' + n)}',$,'${name}',$,$,#${lp},#${pds},$)`);
    products.push(e);
    return e;
  };
  const south = solid(0, 0, 0, 10, 0.3, 2.8, 'South wall', 'WALL', 1);
  solid(0, 7.7, 0, 10, 0.3, 2.8, 'North wall', 'WALL', 2);
  solid(0, 0, 0, 0.3, 8, 2.8, 'West wall', 'WALL', 3);
  solid(9.7, 0, 0, 0.3, 8, 2.8, 'East wall', 'WALL', 4);
  solid(0, 0, -0.25, 10, 8, 0.25, 'Floor slab', 'SLAB', 5);
  const v1 = add(`IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$)`);
  const v2 = add(`IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('F90'),$)`);
  const pset = add(`IFCPROPERTYSET('${guid('PS')}',$,'Pset_WallCommon',$,(#${v1},#${v2}))`);
  add(`IFCRELDEFINESBYPROPERTIES('${guid('RP')}',$,$,$,(#${south}),#${pset})`);
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid('RC')}',$,$,$,(${products.map((p) => '#' + p).join(',')}),#${storey})`);
  return ['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('walls.ifc','2026-10-14T00:00:00',(''),(''),'','','');", "FILE_SCHEMA(('IFC2X3'));", 'ENDSEC;', 'DATA;',
    ...L, 'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n');
}

writeFileSync(join(here, 'plan.dxf'), dxf());
writeFileSync(join(here, 'parcels.zip'), await shapefile());
writeFileSync(join(here, 'cloud.xyz'), cloud());
writeFileSync(join(here, 'part.stl'), stl());
writeFileSync(join(here, 'pyramid.obj'), obj());
writeFileSync(join(here, 'walls.ifc'), ifc());
console.log('geo fixtures written to', here);
