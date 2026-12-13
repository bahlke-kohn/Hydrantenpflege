// Laufzettel: PDF (jsPDF), DOCX (Office Open XML) und ODT (OpenDocument) – komplett im Browser

import { esc } from './xml.js';
import { dataUrlToBytes } from './staticmap.js';

/* ------------------------------------------------------------------
 * Datenmodell eines Laufzettels (wird von app.js geliefert):
 * sheet = {
 *   kind: 'group' | 'overview',
 *   title, subtitle, color,
 *   facts: [[label, value], ...],
 *   map: { dataUrl, width, height },          // CSS-Pixel-Verhältnis
 *   rows: [{ nr, ref, address, description }] // bei 'group'
 *   summary: [{ name, color, count, distance, time }] // bei 'overview'
 * }
 * ------------------------------------------------------------------ */

export function download(blobOrText, filename, mime = 'application/octet-stream') {
  const blob = blobOrText instanceof Blob ? blobOrText : new Blob([blobOrText], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

const hexToRgb = (hex) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [200, 16, 46];
};

const PAGE = { w: 210, h: 297, m: 12 }; // mm
const CONTENT_W = PAGE.w - 2 * PAGE.m;
// Spaltenbreiten in mm (Summe = CONTENT_W)
const COLS = [
  { key: 'nr', title: 'Nr.', w: 10 },
  { key: 'ref', title: 'Hydrant-Nr.', w: 22 },
  { key: 'address', title: 'Adresse', w: 44 },
  { key: 'description', title: 'Beschreibung', w: 44 },
  { key: 'done', title: 'Erl.', w: 10 },
  { key: 'notes', title: 'Bemerkungen', w: CONTENT_W - 130 },
];
const ROW_MIN_MM = 11;

/** Gewünschte Kartenhöhe (mm) eines Gruppen-Laufzettels mit n Zeilen, bei voller Breite */
export function groupMapHeightMm(n) {
  const avail = PAGE.h - 2 * PAGE.m - 38 - 10 - 8 - n * (ROW_MIN_MM + 0.4);
  return Math.max(85, Math.min(125, avail));
}
export const CONTENT_WIDTH_MM = CONTENT_W;

/** Kartenhöhe so wählen, dass die Tabelle möglichst noch auf die erste Seite passt */
function mapHeight(sh) {
  const ratioH = CONTENT_W * (sh.map.height / sh.map.width);
  if (sh.kind === 'overview') return Math.min(ratioH, 165);
  const avail = PAGE.h - 2 * PAGE.m - 38 /* Kopf */ - 10 /* Fuß */ - 8 /* Tabellenkopf */ - sh.rows.length * (ROW_MIN_MM + 0.4);
  return Math.max(85, Math.min(ratioH, 125, avail));
}

/* =========================== PDF =========================== */

export function buildPdf(sheets) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  sheets.forEach((sh, idx) => {
    if (idx > 0) doc.addPage();
    const [r, g, b] = hexToRgb(sh.color);
    // Kopfzeile
    doc.setFillColor(r, g, b);
    doc.rect(PAGE.m, PAGE.m, CONTENT_W, 12, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
    doc.text(sh.title, PAGE.m + 3, PAGE.m + 8.2);
    if (sh.subtitle) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
      doc.text(sh.subtitle, PAGE.m + CONTENT_W - 3, PAGE.m + 8, { align: 'right' });
    }
    doc.setTextColor(30, 30, 30);
    // Eckdaten
    let y = PAGE.m + 17;
    doc.setFontSize(9);
    const colW = CONTENT_W / 3;
    sh.facts.forEach(([k, v], i) => {
      const x = PAGE.m + (i % 3) * colW, yy = y + Math.floor(i / 3) * 5;
      doc.setFont('helvetica', 'bold'); doc.text(k + ':', x, yy);
      const lw = doc.getTextWidth(k + ':') + 1.5;
      doc.setFont('helvetica', 'normal');
      let val = String(v);
      while (val.length > 3 && doc.getTextWidth(val) > colW - lw - 2) val = val.slice(0, -2);
      if (val !== String(v)) val = val.replace(/[ ,]*.$/, '') + '…';
      doc.text(val, x + lw, yy);
    });
    y += Math.ceil(sh.facts.length / 3) * 5 + 1;
    if (sh.kind === 'group') {
      doc.setFont('helvetica', 'normal');
      doc.text('Trupp/Namen: ________________________________   Datum: ____________   Beginn: ______   Ende: ______', PAGE.m, y + 2);
      y += 6;
    }
    // Karte
    const mapH = mapHeight(sh);
    const mapW = Math.min(CONTENT_W, mapH * (sh.map.width / sh.map.height));
    doc.addImage(sh.map.dataUrl, 'JPEG', PAGE.m + (CONTENT_W - mapW) / 2, y, mapW, mapH, undefined, 'FAST');
    doc.setDrawColor(180); doc.rect(PAGE.m + (CONTENT_W - mapW) / 2, y, mapW, mapH);
    y += mapH + 4;

    const sheetPage = doc.getNumberOfPages();
    if (sh.kind === 'group') {
      doc.autoTable({
        startY: y,
        margin: { left: PAGE.m, right: PAGE.m, top: PAGE.m + 4, bottom: PAGE.m + 6 },
        head: [COLS.map((c) => c.title)],
        body: sh.rows.map((row) => [row.nr, row.ref, row.address, row.description, '', '']),
        theme: 'grid',
        styles: { fontSize: 8.5, cellPadding: 1.4, valign: 'middle', minCellHeight: ROW_MIN_MM, lineColor: [120, 120, 120], lineWidth: 0.2, textColor: [20, 20, 20] },
        headStyles: { fillColor: [r, g, b], textColor: 255, fontStyle: 'bold', minCellHeight: 7 },
        columnStyles: Object.fromEntries(COLS.map((c, i) => [i, { cellWidth: c.w, halign: i === 0 || i === 4 ? 'center' : 'left', fontStyle: i === 0 || i === 1 ? 'bold' : 'normal' }])),
        didDrawCell: (data) => {
          if (data.section === 'body' && data.column.index === 4) {
            const s = 4.2, cx = data.cell.x + data.cell.width / 2 - s / 2, cy = data.cell.y + data.cell.height / 2 - s / 2;
            doc.setDrawColor(60); doc.setLineWidth(0.3); doc.rect(cx, cy, s, s);
          }
        },
        didDrawPage: () => {
          // Wiederholte Kurzkopfzeile auf Folgeseiten
          if (doc.internal.getCurrentPageInfo().pageNumber > sheetPage) {
            doc.setFontSize(8); doc.setTextColor(100);
            doc.text(sh.title + ' (Fortsetzung)', PAGE.m, PAGE.m + 1);
            doc.setTextColor(30);
          }
        },
      });
    } else if (sh.summary) {
      doc.autoTable({
        startY: y,
        margin: { left: PAGE.m, right: PAGE.m },
        head: [['Gruppe', 'Hydranten', 'Strecke', 'Zeit (inkl. Spülen)', 'Trupp / Verantwortlich']],
        body: sh.summary.map((s) => [s.name, s.count, s.distance, s.time, '']),
        theme: 'grid',
        styles: { fontSize: 9, minCellHeight: 9, valign: 'middle', lineColor: [120, 120, 120], lineWidth: 0.2 },
        headStyles: { fillColor: [r, g, b], textColor: 255 },
        columnStyles: { 0: { fontStyle: 'bold', cellWidth: 34 }, 1: { cellWidth: 22, halign: 'center' }, 2: { cellWidth: 24 }, 3: { cellWidth: 34 } },
        didParseCell: (data) => {
          if (data.section === 'body' && data.column.index === 0) data.cell.styles.textColor = hexToRgb(sh.summary[data.row.index].color);
        },
      });
    }
  });
  // Seitenzahlen
  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5); doc.setTextColor(120);
    doc.text(`Seite ${p} von ${total}`, PAGE.w - PAGE.m, PAGE.h - 6, { align: 'right' });
    doc.text('Kartendaten © OpenStreetMap-Mitwirkende (ODbL)', PAGE.m, PAGE.h - 6);
  }
  return doc.output('blob');
}

/* =========================== DOCX =========================== */

const TWIP = 56.6929; // twips je mm
const EMU = 36000; // EMU je mm

function docxRun(text, { bold = false, size = 20, color = null } = {}) {
  return `<w:r><w:rPr>${bold ? '<w:b/>' : ''}${color ? `<w:color w:val="${color.replace('#', '')}"/>` : ''}<w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
}
const docxPara = (runs, { align = null, spacingAfter = 80, shade = null } = {}) =>
  `<w:p><w:pPr>${shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${shade.replace('#', '')}"/>` : ''}<w:spacing w:before="0" w:after="${spacingAfter}"/>${align ? `<w:jc w:val="${align}"/>` : ''}</w:pPr>${runs}</w:p>`;

function docxImage(rId, idNum, wMm, hMm) {
  const cx = Math.round(wMm * EMU), cy = Math.round(hMm * EMU);
  return `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="80"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">
<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${idNum}" name="Karte ${idNum}"/>
<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>
<pic:nvPicPr><pic:cNvPr id="${idNum}" name="karte${idNum}.jpg"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="6350"><a:solidFill><a:srgbClr val="B4B4B4"/></a:solidFill></a:ln></pic:spPr>
</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function docxTable(headers, widthsMm, rows, { headFill, minRowMm = ROW_MIN_MM, centerCols = [], boldCols = [], checkboxCol = -1 }) {
  const tw = widthsMm.map((w) => Math.round(w * TWIP));
  const border = '<w:top w:val="single" w:sz="4" w:color="777777"/><w:left w:val="single" w:sz="4" w:color="777777"/><w:bottom w:val="single" w:sz="4" w:color="777777"/><w:right w:val="single" w:sz="4" w:color="777777"/><w:insideH w:val="single" w:sz="4" w:color="777777"/><w:insideV w:val="single" w:sz="4" w:color="777777"/>';
  const cell = (text, i, head) => `<w:tc><w:tcPr><w:tcW w:w="${tw[i]}" w:type="dxa"/>${head ? `<w:shd w:val="clear" w:color="auto" w:fill="${headFill.replace('#', '')}"/>` : ''}<w:vAlign w:val="center"/></w:tcPr>`
    + `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/>${centerCols.includes(i) ? '<w:jc w:val="center"/>' : ''}</w:pPr>`
    + (text !== '' ? docxRun(text, { bold: head || boldCols.includes(i), size: head ? 18 : 17, color: head ? '#FFFFFF' : null }) : '')
    + `</w:p></w:tc>`;
  let x = `<w:tbl><w:tblPr><w:tblW w:w="${tw.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblBorders>${border}</w:tblBorders><w:tblCellMar><w:left w:w="70" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${tw.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
  x += `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${headers.map((h, i) => cell(h, i, true)).join('')}</w:tr>`;
  for (const r of rows) {
    x += `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="${Math.round(minRowMm * TWIP)}" w:hRule="atLeast"/></w:trPr>${r.map((c, i) => cell(i === checkboxCol ? '☐' : String(c ?? ''), i, false)).join('')}</w:tr>`;
  }
  return x + '</w:tbl>';
}

export async function buildDocx(sheets) {
  const zip = new window.JSZip();
  const rels = [];
  let body = '';
  sheets.forEach((sh, idx) => {
    if (idx > 0) body += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    body += docxPara(docxRun(sh.title, { bold: true, size: 32, color: '#FFFFFF' }) + (sh.subtitle ? docxRun('    ' + sh.subtitle, { size: 18, color: '#FFFFFF' }) : ''), { shade: sh.color, spacingAfter: 120 });
    body += docxPara(sh.facts.map(([k, v], i) => docxRun(k + ': ', { bold: true, size: 18 }) + docxRun(String(v) + (i < sh.facts.length - 1 ? '   |   ' : ''), { size: 18 })).join(''));
    if (sh.kind === 'group') body += docxPara(docxRun('Trupp/Namen: ______________________________   Datum: ___________   Beginn: _____   Ende: _____', { size: 18 }), { spacingAfter: 120 });
    const rId = 'rIdImg' + (idx + 1);
    const file = `media/karte${idx + 1}.jpg`;
    zip.file('word/' + file, dataUrlToBytes(sh.map.dataUrl));
    rels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${file}"/>`);
    const mapH = mapHeight(sh);
    body += docxImage(rId, idx + 1, Math.min(CONTENT_W, mapH * (sh.map.width / sh.map.height)), mapH);
    if (sh.kind === 'group') {
      body += docxTable(COLS.map((c) => c.title), COLS.map((c) => c.w), sh.rows.map((r) => [r.nr, r.ref, r.address, r.description, '', '']),
        { headFill: sh.color, centerCols: [0, 4], boldCols: [0, 1], checkboxCol: 4 });
    } else if (sh.summary) {
      body += docxTable(['Gruppe', 'Hydranten', 'Strecke', 'Zeit (inkl. Spülen)', 'Trupp / Verantwortlich'], [34, 22, 24, 34, CONTENT_W - 114],
        sh.summary.map((s) => [s.name, s.count, s.distance, s.time, '']), { headFill: sh.color, minRowMm: 9, centerCols: [1], boldCols: [0] });
    }
  });
  const m = Math.round(PAGE.m * TWIP);
  const sect = `<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${m}" w:right="${m}" w:bottom="${m + 200}" w:left="${m}" w:header="400" w:footer="300" w:gutter="0"/></w:sectPr>`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}${sect}</w:body></w:document>`;
  const footer = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="${Math.round(CONTENT_W * TWIP)}"/></w:tabs></w:pPr>
<w:r><w:rPr><w:sz w:val="14"/><w:color w:val="777777"/></w:rPr><w:t xml:space="preserve">Kartendaten © OpenStreetMap-Mitwirkende (ODbL)</w:t></w:r><w:r><w:rPr><w:sz w:val="14"/><w:color w:val="777777"/></w:rPr><w:tab/><w:t xml:space="preserve">Seite </w:t></w:r>
<w:r><w:rPr><w:sz w:val="14"/><w:color w:val="777777"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:rPr><w:sz w:val="14"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:rPr><w:sz w:val="14"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:sz w:val="14"/><w:color w:val="777777"/></w:rPr><w:t>1</w:t></w:r><w:r><w:rPr><w:sz w:val="14"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:sz w:val="20"/><w:lang w:val="de-DE"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Standard"><w:name w:val="Normal"/></w:style></w:styles>`;
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Laufzettel Hydrantenspülung</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>${rels.join('')}</Relationships>`);
  zip.file('word/document.xml', document);
  zip.file('word/styles.xml', styles);
  zip.file('word/footer1.xml', footer);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

/* =========================== ODT =========================== */

export async function buildOdt(sheets) {
  const zip = new window.JSZip();
  // "mimetype" muss als erste Datei unkomprimiert stehen
  zip.file('mimetype', 'application/vnd.oasis.opendocument.text', { compression: 'STORE' });
  const pics = [];
  const autoStyles = new Set();
  let body = '';
  const mm = (v) => v.toFixed(2) + 'mm';

  sheets.forEach((sh, idx) => {
    const col = sh.color || '#c8102e';
    const hs = `Head${idx}`;
    autoStyles.add(`<style:style style:name="${hs}" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:background-color="${col}" fo:padding="1.5mm" fo:margin-bottom="2mm"${idx > 0 ? ' fo:break-before="page"' : ''}/><style:text-properties fo:color="#ffffff" fo:font-size="16pt" fo:font-weight="bold"/></style:style>`);
    autoStyles.add(`<style:style style:name="THead${idx}" style:family="table-cell"><style:table-cell-properties fo:background-color="${col}" fo:border="0.25pt solid #777777" fo:padding="1mm" style:vertical-align="middle"/></style:style>`);
    body += `<text:p text:style-name="${hs}">${esc(sh.title)}${sh.subtitle ? `<text:span text:style-name="Sub">    ${esc(sh.subtitle)}</text:span>` : ''}</text:p>`;
    body += `<text:p text:style-name="Facts">${sh.facts.map(([k, v], i) => `<text:span text:style-name="B">${esc(k)}: </text:span>${esc(String(v))}${i < sh.facts.length - 1 ? '   |   ' : ''}`).join('')}</text:p>`;
    if (sh.kind === 'group') body += `<text:p text:style-name="Facts">Trupp/Namen: ______________________________   Datum: ___________   Beginn: _____   Ende: _____</text:p>`;
    const name = `Pictures/karte${idx + 1}.jpg`;
    zip.file(name, dataUrlToBytes(sh.map.dataUrl));
    pics.push(name);
    const mapH = mapHeight(sh);
    const mapW = Math.min(CONTENT_W, mapH * (sh.map.width / sh.map.height));
    body += `<text:p text:style-name="Center"><draw:frame draw:style-name="fr1" draw:name="Karte${idx + 1}" text:anchor-type="as-char" svg:width="${mm(mapW)}" svg:height="${mm(mapH)}" draw:z-index="0"><draw:image xlink:href="${name}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame></text:p>`;

    const table = (cols, rows, rowStyle, centerCols, boldCols, checkboxCol = -1) => {
      const tn = `Tab${idx}`;
      autoStyles.add(`<style:style style:name="${tn}" style:family="table"><style:table-properties style:width="${mm(cols.reduce((s, c) => s + c.w, 0))}" table:align="left"/></style:style>`);
      cols.forEach((c, i) => autoStyles.add(`<style:style style:name="${tn}.C${i}" style:family="table-column"><style:table-column-properties style:column-width="${mm(c.w)}"/></style:style>`));
      let x = `<table:table table:name="Tabelle${idx + 1}" table:style-name="${tn}">`;
      x += cols.map((_, i) => `<table:table-column table:style-name="${tn}.C${i}"/>`).join('');
      x += `<table:table-header-rows><table:table-row table:style-name="HeadRow">${cols.map((c) => `<table:table-cell table:style-name="THead${idx}" office:value-type="string"><text:p text:style-name="TH">${esc(c.title)}</text:p></table:table-cell>`).join('')}</table:table-row></table:table-header-rows>`;
      for (const r of rows) {
        x += `<table:table-row table:style-name="${rowStyle}">${r.map((v, i) => `<table:table-cell table:style-name="TCell" office:value-type="string"><text:p text:style-name="${centerCols.includes(i) ? 'TDc' : boldCols.includes(i) ? 'TDb' : 'TD'}">${i === checkboxCol ? '☐' : esc(String(v ?? ''))}</text:p></table:table-cell>`).join('')}</table:table-row>`;
      }
      return x + '</table:table>';
    };
    if (sh.kind === 'group') {
      body += table(COLS, sh.rows.map((r) => [r.nr, r.ref, r.address, r.description, '', '']), 'BodyRow', [0, 4], [1], 4);
    } else if (sh.summary) {
      const cols = [{ title: 'Gruppe', w: 34 }, { title: 'Hydranten', w: 22 }, { title: 'Strecke', w: 24 }, { title: 'Zeit (inkl. Spülen)', w: 34 }, { title: 'Trupp / Verantwortlich', w: CONTENT_W - 114 }];
      body += table(cols, sh.summary.map((s) => [s.name, s.count, s.distance, s.time, '']), 'SumRow', [1], [0]);
    }
  });

  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"';
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${ns} office:version="1.3">
<office:font-face-decls><style:font-face style:name="Arial" svg:font-family="Arial" style:font-family-generic="swiss"/></office:font-face-decls>
<office:automatic-styles>
<style:style style:name="Sub" style:family="text"><style:text-properties fo:font-size="9pt" fo:font-weight="normal"/></style:style>
<style:style style:name="B" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
<style:style style:name="Facts" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:margin-bottom="1.5mm"/><style:text-properties fo:font-size="9pt"/></style:style>
<style:style style:name="Center" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:text-align="center" fo:margin-bottom="2mm"/></style:style>
<style:style style:name="fr1" style:family="graphic"><style:graphic-properties style:vertical-pos="top" style:vertical-rel="baseline" fo:border="0.5pt solid #b4b4b4"/></style:style>
<style:style style:name="HeadRow" style:family="table-row"><style:table-row-properties fo:keep-together="always"/></style:style>
<style:style style:name="BodyRow" style:family="table-row"><style:table-row-properties style:min-row-height="${ROW_MIN_MM}mm" fo:keep-together="always"/></style:style>
<style:style style:name="SumRow" style:family="table-row"><style:table-row-properties style:min-row-height="9mm"/></style:style>
<style:style style:name="TCell" style:family="table-cell"><style:table-cell-properties fo:border="0.25pt solid #777777" fo:padding="1mm" style:vertical-align="middle"/></style:style>
<style:style style:name="TH" style:family="paragraph"><style:text-properties fo:color="#ffffff" fo:font-weight="bold" fo:font-size="9pt"/></style:style>
<style:style style:name="TD" style:family="paragraph"><style:text-properties fo:font-size="8.5pt"/></style:style>
<style:style style:name="TDb" style:family="paragraph"><style:text-properties fo:font-size="8.5pt" fo:font-weight="bold"/></style:style>
<style:style style:name="TDc" style:family="paragraph"><style:paragraph-properties fo:text-align="center"/><style:text-properties fo:font-size="8.5pt" fo:font-weight="bold"/></style:style>
${[...autoStyles].join('\n')}
</office:automatic-styles>
<office:body><office:text>${body}</office:text></office:body></office:document-content>`;

  const styles = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles ${ns} office:version="1.3">
<office:font-face-decls><style:font-face style:name="Arial" svg:font-family="Arial" style:font-family-generic="swiss"/></office:font-face-decls>
<office:styles>
<style:default-style style:family="paragraph"><style:text-properties style:font-name="Arial" fo:font-size="10pt" fo:language="de" fo:country="DE"/></style:default-style>
<style:style style:name="Standard" style:family="paragraph" style:class="text"/>
<style:style style:name="Footer" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position="${mm(CONTENT_W)}" style:type="right"/></style:tab-stops></style:paragraph-properties><style:text-properties fo:font-size="7pt" fo:color="#777777"/></style:style>
</office:styles>
<office:automatic-styles>
<style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="210mm" fo:page-height="297mm" style:print-orientation="portrait" fo:margin-top="${PAGE.m}mm" fo:margin-bottom="8mm" fo:margin-left="${PAGE.m}mm" fo:margin-right="${PAGE.m}mm"/><style:footer-style><style:header-footer-properties fo:min-height="4mm" fo:margin-top="2mm"/></style:footer-style></style:page-layout>
</office:automatic-styles>
<office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"><style:footer><text:p text:style-name="Footer">Kartendaten © OpenStreetMap-Mitwirkende (ODbL)<text:tab/>Seite <text:page-number text:select-page="current">1</text:page-number></text:p></style:footer></style:master-page></office:master-styles>
</office:document-styles>`;

  const meta = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta ${ns} office:version="1.3"><office:meta><dc:title>Laufzettel Hydrantenspülung</dc:title><meta:creation-date>${new Date().toISOString().slice(0, 19)}</meta:creation-date></office:meta></office:document-meta>`;

  const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">
<manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.text"/>
<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>
<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>
${pics.map((p) => `<manifest:file-entry manifest:full-path="${p}" manifest:media-type="image/jpeg"/>`).join('\n')}
</manifest:manifest>`;
  zip.file('content.xml', content);
  zip.file('styles.xml', styles);
  zip.file('meta.xml', meta);
  zip.file('META-INF/manifest.xml', manifest);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.oasis.opendocument.text' });
}
