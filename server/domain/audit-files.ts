// The audit pack (any period, 12 months by default) as files: one PDF to read or print, and a ZIP with a CSV per section
// (build guide C5). Both are made from the saved pack, so they match what was built and shared.
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import JSZip from 'jszip';
import { toCsv, type TwelveMonthPack } from './compliance-pack';

const longDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' });
};

export function packFileName(pack: TwelveMonthPack, ext: string) {
  const farm = (pack.farmName ?? 'farm').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'farm';
  return `${farm}-audit-pack-${pack.from}-to-${pack.to}.${ext}`;
}

// The PDF's built-in fonts only have Western European letters (Windows-1252). Macrons and other
// letters are shown without their accent (Pūkeko → Pukeko); the CSV files keep the exact text.
const WIN_1252_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
/** Text for a PDF made with the built-in fonts; says afterwards whether any letter lost its accent */
export function pdfTextTracker() {
  let changed = false;
  const text = (value: string): string => {
    let out = '';
    for (const ch of value) {
      const code = ch.codePointAt(0)!;
      if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_1252_EXTRA.includes(ch) || ch === '\n') {
        out += ch;
        continue;
      }
      const plain = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      out += plain && plain !== ch && /^[\x20-\x7e]+$/.test(plain) ? plain : '?';
      changed = true;
    }
    return out;
  };
  return { text, get changed() { return changed; } };
}

export function packPdf(pack: TwelveMonthPack, sharedWith?: string): Buffer {
  const tracker = pdfTextTracker();
  const pdfText = tracker.text;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const width = doc.internal.pageSize.getWidth();
  const margin = 12;
  const period = `${longDay(pack.from)} to ${longDay(pack.to)}`;

  // Cover and contents
  doc.setFont('helvetica', 'bold').setFontSize(20).text('Farm audit pack', margin, 22);
  doc.setFont('helvetica', 'normal').setFontSize(11);
  const cover = [
    pdfText(pack.farmName ?? ''),
    pack.farmNait ? `NAIT number ${pdfText(pack.farmNait)}` : '',
    `Records for ${period}`,
    pack.preparedFor ? `Prepared for ${pdfText(pack.preparedFor)}` : '',
    `Built ${new Date(pack.generatedAt).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland' })} (in ${(pack.buildMs / 1000).toFixed(1)} s)`,
    sharedWith ? `Shared read-only with ${pdfText(sharedWith)}` : '',
  ].filter(Boolean);
  doc.text(cover, margin, 32);
  autoTable(doc, {
    startY: 32 + cover.length * 6 + 4,
    head: [['Section', 'Rows']],
    body: pack.sections.map(s => [pdfText(s.title), String(s.rows.length)]),
    theme: 'grid', styles: { fontSize: 9 }, headStyles: { fillColor: [31, 77, 58] },
    margin: { left: margin, right: margin }, tableWidth: 140,
  });
  let y = (doc as any).lastAutoTable.finalY + 8;
  doc.setFontSize(8).setTextColor(90);
  const fine = doc.splitTextToSize(
    'Made by Pulse from the farm’s own records. It isn’t legal advice: check the figures before relying on them. '
    + 'Each section says where its rules come from. The CSV files have the same rows.', width - margin * 2);
  doc.text(fine, margin, y);
  y += fine.length * 4;

  for (const section of pack.sections) {
    doc.addPage();
    doc.setTextColor(0).setFont('helvetica', 'bold').setFontSize(13).text(pdfText(section.title), margin, 16);
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(70);
    let top = 21;
    for (const line of [section.note, section.source ? `Source: ${section.source}` : undefined]) {
      if (!line) continue;
      const wrapped = doc.splitTextToSize(pdfText(line), width - margin * 2);
      doc.text(wrapped, margin, top);
      top += wrapped.length * 3.6 + 1;
    }
    doc.setTextColor(0);
    if (section.rows.length === 0) {
      doc.setFontSize(10).text('Nothing recorded in this period.', margin, top + 5);
      continue;
    }
    autoTable(doc, {
      startY: top + 2,
      head: [section.headers.map(pdfText)],
      body: section.rows.map(r => r.map(pdfText)),
      theme: 'striped',
      styles: { fontSize: section.headers.length > 10 ? 6.5 : 7.5, cellPadding: 1.2, overflow: 'linebreak' },
      headStyles: { fillColor: [31, 77, 58], fontSize: section.headers.length > 10 ? 6.5 : 7.5 },
      margin: { left: margin, right: margin, top: 14 },
      didDrawPage: () => {
        doc.setFontSize(7).setTextColor(120).text(pdfText(section.title), margin, 9);
        doc.setTextColor(0);
      },
    });
  }

  // Footer on every page
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(7).setTextColor(120);
    doc.text(`${pdfText(pack.farmName ?? '')} · audit pack ${period} · page ${i} of ${pages}`, margin, doc.internal.pageSize.getHeight() - 6);
  }
  if (tracker.changed) {
    doc.setPage(1);
    doc.setFontSize(8).setTextColor(90).text(
      'Letters this PDF can’t show (such as macrons) are printed without their accent. The CSV files keep the exact text.',
      margin, y + 2);
  }
  return Buffer.from(doc.output('arraybuffer'));
}

export async function packZip(pack: TwelveMonthPack, sharedWith?: string): Promise<Buffer> {
  const zip = new JSZip();
  pack.sections.forEach((s, i) => zip.file(`${String(i + 1).padStart(2, '0')}-${s.key.replace(/_/g, '-')}.csv`, toCsv(s)));
  zip.file('about.txt', [
    'Farm audit pack',
    pack.farmName ?? '',
    pack.farmNait ? `NAIT number ${pack.farmNait}` : '',
    `Records for ${pack.from} to ${pack.to}`,
    pack.preparedFor ? `Prepared for ${pack.preparedFor}` : '',
    `Built ${pack.generatedAt}`,
    sharedWith ? `Shared read-only with ${sharedWith}` : '',
    '',
    'One CSV file per section (UTF-8). Notes and sources:',
    ...pack.sections.flatMap(s => [s.note || s.source ? `- ${s.title}:` : '', s.note ? `  ${s.note}` : '', s.source ? `  Source: ${s.source}` : '']),
    '',
    'Made by Pulse from the farm’s own records. It isn’t legal advice: check the figures before relying on them.',
  ].filter(l => l !== '').join('\r\n') + '\r\n');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
