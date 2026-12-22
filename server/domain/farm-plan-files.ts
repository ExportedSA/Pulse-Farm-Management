// A farm plan as files, laid out in its region's template (build guide C4): one PDF to read, print or
// give to a certifier or auditor, and a ZIP of CSV files with the same content.
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import JSZip from 'jszip';
import { FRESHWATER_TYPES, freshwaterType, STOCK_EXCLUDED, STREAM_FLOW, CROSSING_TYPES } from '@shared/farm-plan';
import { assetType as assetTypeOf } from '@shared/map-assets';
import { pdfTextTracker } from './audit-files';
import type { PlanView } from './farm-plan';

const GREEN: [number, number, number] = [31, 77, 58];
const labelOf = (list: readonly { key: string; label: string }[], key: string | null | undefined) => list.find(x => x.key === key)?.label ?? '';
const yesNo = (b: boolean) => (b ? 'Yes' : 'No');
const STATE_LABEL: Record<string, string> = { planned: 'Planned', in_progress: 'Under way', done: 'Done', cancelled: 'Cancelled' };
const RISK_LABEL: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High' };

export function planFileName(view: PlanView, farmName: string, ext: string) {
  const farm = farmName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'farm';
  return `${farm}-${view.template.key.replace(/_/g, '-')}-farm-plan-${view.today}.${ext}`;
}

function featureDetail(f: PlanView['features'][number]) {
  return [
    f.stockExcluded ? labelOf(STOCK_EXCLUDED, f.stockExcluded) : '',
    f.flow ? labelOf(STREAM_FLOW, f.flow) : '',
    f.crossingType ? labelOf(CROSSING_TYPES, f.crossingType) : '',
    f.risk ? `${RISK_LABEL[f.risk]} risk` : '',
    f.plantedOn ? `Planted ${f.plantedOn}` : '',
  ].filter(Boolean).join('; ');
}
const featureSize = (f: { lengthM: number | null; areaHa: number | null }) =>
  f.lengthM != null ? `${f.lengthM.toLocaleString('en-NZ')} m` : f.areaHa != null ? `${f.areaHa.toLocaleString('en-NZ')} ha` : '';

const actionRow = (a: PlanView['actions'][number], view: PlanView) => [
  a.text,
  [a.areaTitle, a.targetCode ? `target ${a.targetCode}` : ''].filter(Boolean).join(', '),
  ...(view.template.actionCategories.length ? [labelOf(view.template.actionCategories, a.category)] : []),
  a.existing ? 'Existing' : 'New',
  [a.unitNames.join(', '), a.featureName ?? ''].filter(Boolean).join('; '),
  a.dueDate ?? '',
  `${STATE_LABEL[a.state]}${a.overdue ? ' (overdue)' : ''}${a.doneAt ? ` ${a.doneAt.slice(0, 10)}` : ''}${a.job ? ' – job on the board' : ''}`,
];
const actionHead = (view: PlanView) => ['Action', 'Area / target', ...(view.template.actionCategories.length ? ['Category'] : []), 'Existing or new', 'Where', 'By when', 'Progress'];

/** Light fill for a colour: mixed with white */
function tint(hex: string, keep = 0.3): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return c.map(v => Math.round(255 - (255 - v) * keep)) as [number, number, number];
}
const rgb = (hex: string): [number, number, number] => tint(hex, 1);

/** Draws the paddocks, freshwater features and assets in a box on the page */
function drawMap(doc: jsPDF, view: PlanView, box: { x: number; y: number; w: number; h: number }) {
  const shapes: { geometry: any }[] = [...view.paddockShapes, ...view.features, ...view.assets];
  const pts: [number, number][] = [];
  const walk = (c: any) => { if (typeof c[0] === 'number') pts.push(c as [number, number]); else c.forEach(walk); };
  shapes.forEach(s => s.geometry && walk(s.geometry.coordinates));
  doc.setDrawColor(180).setLineWidth(0.2).rect(box.x, box.y, box.w, box.h);
  if (!pts.length) {
    doc.setFontSize(9).setTextColor(110).text('Nothing is drawn on the farm map yet.', box.x + 4, box.y + 8);
    return;
  }
  const lngs = pts.map(p => p[0]), lats = pts.map(p => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...lngs), Math.max(...lngs), Math.min(...lats), Math.max(...lats)];
  const kx = Math.cos(((minY + maxY) / 2) * Math.PI / 180);
  const spanX = Math.max((maxX - minX) * kx, 1e-6), spanY = Math.max(maxY - minY, 1e-6);
  const scale = Math.min((box.w - 8) / spanX, (box.h - 8) / spanY);
  const ox = box.x + (box.w - spanX * scale) / 2, oy = box.y + (box.h - spanY * scale) / 2;
  const P = ([lng, lat]: number[]): [number, number] => [ox + (lng - minX) * kx * scale, oy + (maxY - lat) * scale];
  const path = (ring: number[][], style: 'S' | 'FD', closed: boolean) => {
    if (ring.length < 2) return;
    const pp = ring.map(P);
    const segs = pp.slice(1).map((p, i) => [p[0] - pp[i][0], p[1] - pp[i][1]]);
    doc.lines(segs, pp[0][0], pp[0][1], [1, 1], style, closed);
  };
  const draw = (g: any, colour: string, width: number, fill: boolean, dashed = false) => {
    if (!g) return;
    doc.setDrawColor(...rgb(colour)).setLineWidth(width).setFillColor(...tint(colour));
    doc.setLineDashPattern(dashed ? [1.6, 1.2] : [], 0);
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const poly of polys) path(poly[0], fill ? 'FD' : 'S', true);
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const l of lines) path(l, 'S', false);
    if (g.type === 'Point') {
      const [x, y] = P(g.coordinates);
      doc.setFillColor(...rgb(colour)).circle(x, y, 1.1, 'F');
    }
    doc.setLineDashPattern([], 0);
  };
  for (const p of view.paddockShapes) draw(p.geometry, '#868e96', 0.15, false);
  // Areas first, then lines, then points, so small things stay visible
  const order = (g: any) => (g?.type?.includes('Polygon') ? 0 : g?.type?.includes('Line') ? 1 : 2);
  for (const f of [...view.features].sort((a, b) => order(a.geometry) - order(b.geometry))) {
    const t = freshwaterType(f.waterType);
    draw(f.geometry, t?.colour ?? '#1c7ed6', f.geometry?.type?.includes('Line') ? 0.7 : 0.3, true,
      !!t?.water && (f.stockExcluded === 'no' || f.stockExcluded === 'partly'));
  }
  for (const a of view.assets) draw(a.geometry, assetTypeOf(a.assetType)?.colour ?? '#495057', 0.4, true);
  doc.setFontSize(6.5).setTextColor(110).text('Grey: paddocks. Dashed: waterway not fully fenced from stock. North is up. Drawn from the farm map; not to survey accuracy.', box.x + 2, box.y + box.h - 2);
}

export function planPdf(view: PlanView, farmName: string): Buffer {
  const tracker = pdfTextTracker();
  const T = tracker.text;
  const t = view.template;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const margin = 14;
  const inner = width - margin * 2;
  let y = 0;

  const heading = (text: string) => {
    doc.addPage();
    const lines = doc.setTextColor(0).setFont('helvetica', 'bold').setFontSize(14).splitTextToSize(T(text), inner);
    doc.text(lines, margin, 18);
    doc.setFont('helvetica', 'normal');
    y = 18 + lines.length * 6;
  };
  const para = (text: string, size = 9, colour = 40) => {
    doc.setFont('helvetica', 'normal').setFontSize(size).setTextColor(colour);
    const lines = doc.splitTextToSize(T(text), inner);
    if (y + lines.length * size * 0.42 > height - 14) { doc.addPage(); y = 16; }
    doc.text(lines, margin, y);
    y += lines.length * size * 0.42 + 2;
    doc.setTextColor(0);
  };
  const sub = (text: string) => {
    if (y > height - 30) { doc.addPage(); y = 16; }
    doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(0).text(T(text), margin, y + 2);
    doc.setFont('helvetica', 'normal');
    y += 7;
  };
  const table = (head: string[], body: string[][], opts: Record<string, unknown> = {}) => {
    autoTable(doc, {
      startY: y, head: [head.map(T)], body: body.map(r => r.map(c => T(c ?? ''))),
      theme: 'grid', styles: { fontSize: 7.5, cellPadding: 1.2, overflow: 'linebreak', valign: 'top' },
      headStyles: { fillColor: GREEN, fontSize: 7.5 }, margin: { left: margin, right: margin, top: 14 }, ...opts,
    });
    y = (doc as any).lastAutoTable.finalY + 5;
  };

  // ----- Cover -----
  doc.setFont('helvetica', 'bold').setFontSize(20).text(T(t.title), margin, 24);
  doc.setFont('helvetica', 'normal').setFontSize(12).text(T(farmName), margin, 33);
  y = 41;
  para(`${view.plan.name}`, 10, 0);
  para(`Region: ${t.region}. Council: ${t.council}.`, 9);
  para(`Template: ${t.version}. Council guidance last checked ${t.checkedOn}.${view.templateChanged ? ` This plan was started on an earlier version (${view.plan.templateVersion}).` : ''}`, 9);
  para(`Plan status: ${view.plan.status === 'active' ? 'In use' : view.plan.status === 'draft' ? 'Draft' : 'Archived'}. Printed ${view.today}.`, 9);
  y += 2;
  sub('What applies in this region');
  para(t.status, 9);
  for (const n of t.notes) para(`• ${n}`, 8.5);
  y += 2;
  sub('Sources');
  table(['Document', 'From', 'Version or date', 'Link'], t.sources.map(s => [s.title + (s.note ? ` (${s.note})` : ''), s.publisher, s.version ?? '', s.url]),
    { columnStyles: { 3: { cellWidth: 55, fontSize: 6.5 } } });
  para('Prepared in Pulse from the farm\'s own map and records, laid out in the template above. It isn\'t legal advice, and Pulse does not certify or audit plans: '
    + 'that is done by certifiers and auditors the council approves. Check every figure before relying on it.', 7.5, 90);

  // ----- Property -----
  heading('Property details');
  table(['Item', 'Details'], t.property.map(p => [p.label + (p.ref ? ` (${p.ref})` : ''), view.plan.details[p.key] ?? '']),
    { columnStyles: { 0: { cellWidth: 70 } } });

  // ----- Map -----
  heading('Farm map');
  const mapH = 120;
  drawMap(doc, view, { x: margin, y, w: inner, h: mapH });
  y += mapH + 4;
  const shown = FRESHWATER_TYPES.filter(ft => view.features.some(f => f.waterType === ft.key));
  if (shown.length) {
    let x = margin;
    doc.setFontSize(7);
    for (const ft of shown) {
      const label = T(ft.label);
      const w = doc.getTextWidth(label) + 7;
      if (x + w > width - margin) { x = margin; y += 4.5; }
      doc.setFillColor(...rgb(ft.colour)).rect(x, y - 2.4, 3, 3, 'F');
      doc.setTextColor(40).text(label, x + 4, y);
      x += w;
    }
    y += 6;
  }
  sub('What the map must show');
  table(['Map item', 'Ref', 'Required', 'On the Pulse map'],
    view.mapChecklist.map(m => [m.label, m.ref ?? '', m.required ? 'Yes' : '', m.present == null ? 'Add to the plan maps yourself' : m.present ? `Yes (${m.count})` : 'Not yet']),
    { columnStyles: { 0: { cellWidth: 95 } } });

  // ----- Features -----
  heading('Waterways and other features on the map');
  if (!view.features.length) para('No freshwater features are marked on the farm map yet.');
  else table(['Type', 'Name', 'Paddocks', 'Length or area', 'Details', 'Notes'],
    view.features.map(f => [f.label, f.name, f.paddocks.map(p => p.name).join(', '), featureSize(f), featureDetail(f), f.notes ?? '']));

  // ----- Land units -----
  heading(t.kind === 'regional_fep' ? 'Land management units and risk assessment' : 'Land units and risks');
  if (t.riskGuidance) para(t.riskGuidance, 8.5);
  if (!view.units.length) para('No land units have been set up yet.');
  else {
    table(['Land unit', 'Paddocks', 'Area', 'Land use', 'Irrigated', 'Winter grazing', 'Effluent', 'Waterbodies (from the map)', ...t.riskColumns.map(c => c.label)],
      view.units.map(u => [u.name, u.paddocks.map(p => p.name).join(', '), u.areaHa != null ? `${u.areaHa} ha` : '', u.landUse ?? '',
        yesNo(u.irrigated), yesNo(u.winterGrazing), yesNo(u.effluent),
        u.features.filter(f => FRESHWATER_TYPES.find(x => x.key === f.waterType)?.water).map(f => f.name).join(', ') || 'None marked',
        ...t.riskColumns.map(c => RISK_LABEL[u.risks[c.key]] ?? '')]),
      { styles: { fontSize: 6.5, cellPadding: 1, overflow: 'linebreak', valign: 'top' }, headStyles: { fillColor: GREEN, fontSize: 6.5 } });
    const sw = view.units.filter(u => u.strengths || u.weaknesses || u.notes);
    if (sw.length) table(['Land unit', 'Strengths', 'Weaknesses', 'Notes'], sw.map(u => [u.name, u.strengths ?? '', u.weaknesses ?? '', u.notes ?? '']));
  }

  // ----- Management areas -----
  const areas = t.areas.filter(a => view.includedAreas.includes(a.key));
  const evidenceByKey = new Map(view.evidence.map(e => [e.key, e]));
  for (const area of areas) {
    heading(`Management area: ${area.title}`);
    if (area.note) para(area.note, 8, 90);
    for (const o of area.objectives) para(`Objective: ${o}`, 9.5, 0);
    for (const target of area.targets) {
      sub(`Target ${target.code}`);
      para(target.text, 9, 0);
      const answer = view.plan.answers[`${area.key}:${target.code}`];
      if (target.practices.length) {
        table(['Practice', 'In place'], target.practices.map(p => [`${p.group ? `${p.group}: ` : ''}${p.text}`, answer?.practices?.includes(p.text) ? 'Yes' : '']),
          { columnStyles: { 1: { cellWidth: 18 } } });
      }
      if (answer?.notes) para(`Notes: ${answer.notes}`, 8.5);
    }
    const blocks = area.pulseEvidence.map(k => evidenceByKey.get(k)).filter(Boolean) as PlanView['evidence'];
    if (blocks.length) {
      sub('From Pulse records');
      for (const b of blocks) { para(b.title, 8.5, 0); for (const l of b.lines) para(`• ${l}`, 8); }
    }
    if (area.evidence.length) {
      sub('Evidence to have ready for the auditor');
      for (const e of area.evidence) para(`• ${e}`, 8);
    }
    const acts = view.actions.filter(a => a.areaKey === area.key);
    if (acts.length) { sub('Actions'); table(actionHead(view), acts.map(a => actionRow(a, view))); }
  }
  if (!t.areas.length) {
    heading('Records from Pulse');
    para('Evidence from the farm\'s map and records that bears on the plan\'s risks and actions.', 8.5);
    for (const b of view.evidence) { sub(b.title); for (const l of b.lines) para(`• ${l}`, 8.5); }
  }

  // ----- Action plan -----
  heading(t.kind === 'regional_fep' ? 'Summary of actions' : 'Action plan');
  if (t.actionGuidance) para(t.actionGuidance, 8.5);
  if (t.actionCategories.length) for (const c of t.actionCategories) para(`${c.label}: ${c.note ?? ''}`, 8, 70);
  if (!view.actions.length) para('No actions yet.');
  else table(actionHead(view), view.actions.map(a => actionRow(a, view)));

  // ----- Audit and certification -----
  if (t.audit || t.certificationFields.length) {
    heading(t.kind === 'regional_fep' ? 'Audit' : 'Certification and audit');
    if (t.audit) {
      para(t.audit.summary, 9);
      if (t.audit.grades.length) table(['Grade', 'Meaning', 'Next audit'], t.audit.grades.map(g => [g.grade, g.meaning, g.nextAudit]));
      if (t.audit.source) para(`Source: ${t.audit.source}`, 7.5, 90);
    }
    if (t.certificationFields.length) table(['Item', 'Details'], t.certificationFields.map(f => [f.label, view.plan.details[f.key] ?? '']), { columnStyles: { 0: { cellWidth: 70 } } });
  }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(7).setTextColor(120);
    doc.text(T(`${farmName} · ${t.title} (${t.region}) · ${view.today} · page ${i} of ${pages}`), margin, height - 6);
  }
  if (tracker.changed) {
    doc.setPage(1);
    doc.setFontSize(7.5).setTextColor(90).text('Letters this PDF can\'t show (such as macrons) are printed without their accent. The CSV files keep the exact text.', margin, height - 11);
  }
  return Buffer.from(doc.output('arraybuffer'));
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s;
};
const csv = (head: string[], rows: unknown[][]) => '﻿' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

export async function planZip(view: PlanView, farmName: string): Promise<Buffer> {
  const t = view.template;
  const zip = new JSZip();
  zip.file('01-property.csv', csv(['Item', 'Details'], [...t.property, ...t.certificationFields].map(p => [p.label, view.plan.details[p.key] ?? ''])));
  zip.file('02-map-checklist.csv', csv(['Map item', 'Ref', 'Required', 'On the Pulse map', 'Count'],
    view.mapChecklist.map(m => [m.label, m.ref ?? '', m.required ? 'Yes' : 'No', m.present == null ? 'Not held in Pulse' : m.present ? 'Yes' : 'No', m.count])));
  zip.file('03-features.csv', csv(['Type', 'Name', 'Paddocks', 'Length (m)', 'Area (ha)', 'Stock exclusion', 'Flow', 'Crossing', 'Risk', 'Planted', 'Notes'],
    view.features.map(f => [f.label, f.name, f.paddocks.map(p => p.name).join('; '), f.lengthM ?? '', f.areaHa ?? '', labelOf(STOCK_EXCLUDED, f.stockExcluded),
      labelOf(STREAM_FLOW, f.flow), labelOf(CROSSING_TYPES, f.crossingType), f.risk ? RISK_LABEL[f.risk] : '', f.plantedOn ?? '', f.notes ?? ''])));
  zip.file('04-land-units.csv', csv(['Land unit', 'Paddocks', 'Area (ha)', 'Land use', 'Irrigated', 'Winter grazing', 'Effluent', 'Waterbodies', ...t.riskColumns.map(c => c.label), 'Strengths', 'Weaknesses', 'Notes'],
    view.units.map(u => [u.name, u.paddocks.map(p => p.name).join('; '), u.areaHa ?? '', u.landUse ?? '', yesNo(u.irrigated), yesNo(u.winterGrazing), yesNo(u.effluent),
      u.features.filter(f => FRESHWATER_TYPES.find(x => x.key === f.waterType)?.water).map(f => f.name).join('; '),
      ...t.riskColumns.map(c => RISK_LABEL[u.risks[c.key]] ?? ''), u.strengths ?? '', u.weaknesses ?? '', u.notes ?? ''])));
  if (t.areas.length) {
    const rows: unknown[][] = [];
    for (const a of t.areas.filter(x => view.includedAreas.includes(x.key))) {
      for (const target of a.targets) {
        const ans = view.plan.answers[`${a.key}:${target.code}`];
        if (!target.practices.length) rows.push([a.title, target.code, target.text, '', '', ans?.notes ?? '']);
        for (const p of target.practices) rows.push([a.title, target.code, target.text, `${p.group ? `${p.group}: ` : ''}${p.text}`, ans?.practices?.includes(p.text) ? 'Yes' : 'No', ans?.notes ?? '']);
      }
    }
    zip.file('05-practices.csv', csv(['Management area', 'Target', 'Target text', 'Practice', 'In place', 'Notes'], rows));
  }
  zip.file('06-actions.csv', csv(actionHead(view), view.actions.map(a => actionRow(a, view))));
  zip.file('07-evidence.txt', view.evidence.map(b => [b.title, ...b.lines.map(l => `- ${l}`)].join('\r\n')).join('\r\n\r\n') + '\r\n');
  zip.file('about.txt', [
    `${t.title} – ${farmName}`, view.plan.name, `Region: ${t.region}; council: ${t.council}`, `Template: ${t.version} (council guidance checked ${t.checkedOn})`,
    `Exported ${view.today}`, '', 'What applies:', t.status, '', 'Sources:', ...t.sources.map(s => `- ${s.title}, ${s.publisher}${s.version ? `, ${s.version}` : ''}: ${s.url}`), '',
    'Prepared in Pulse from the farm\'s own map and records. It isn\'t legal advice, and Pulse does not certify or audit plans.',
  ].join('\r\n') + '\r\n');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
