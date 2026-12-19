import { readFileSync, writeFileSync, mkdirSync, createWriteStream } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');
const { Resvg } = require('@resvg/resvg-js');
const { PNG } = require('pngjs');
const jsQR = require('jsqr');

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(here, { recursive: true });

const logoPath = join(here, 'sugamflow-company-logo.jpg');
const logoB64 = readFileSync(logoPath).toString('base64');
const logoHref = `data:image/jpeg;base64,${logoB64}`;

const navy = '#0b1f3a';
const blue = '#0d5cad';
const orange = '#ef8a17';
const ink = '#122033';
const muted = '#3d4d63';
const line = '#d7e0ea';

const address1 = 'F-836, Galaxy North Avenue 2, Gaur City 2,';
const address2 = 'Greater Noida, UP 201301';

function vcardEscape(value) {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

const directorVcard = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'N:Thakur;Suman;;;',
  'FN:Suman Thakur',
  'ORG:SugamFlow ERP Solutions Pvt. Ltd.',
  'TITLE:Director and Founder',
  'TEL;TYPE=CELL:+918800706663',
  'EMAIL:suman.thakur@sugamflow.com',
  'URL:https://sugamflow.com',
  'END:VCARD',
].join('\n');

const teamVcard = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'FN:SugamFlow ERP Solutions',
  'ORG:SugamFlow ERP Solutions Pvt. Ltd.',
  'TEL;TYPE=CELL:+918800706663',
  'TEL;TYPE=CELL:+919873361518',
  'EMAIL:suman.thakur@sugamflow.com',
  'URL:https://sugamflow.com',
  'NOTE:Suman Thakur Director. Ravindra Thakur Sales Head.',
  'END:VCARD',
].join('\n');

function qrModules(payload) {
  return QRCode.create(payload, { errorCorrectionLevel: 'L' });
}

function qrSvg(qr, x, y, box) {
  const n = qr.modules.size;
  const quiet = 4;
  const cells = n + quiet * 2;
  const cell = box / cells;
  let out = `<rect x="${x}" y="${y}" width="${box}" height="${box}" fill="#ffffff"/>`;
  const ox = x + quiet * cell;
  const oy = y + quiet * cell;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) {
        out += `<rect x="${(ox + c * cell).toFixed(2)}" y="${(oy + r * cell).toFixed(2)}" width="${(cell + 0.3).toFixed(2)}" height="${(cell + 0.3).toFixed(2)}" fill="${navy}"/>`;
      }
    }
  }
  return out;
}

function icon(x, y, color, body) {
  return `<g transform="translate(${x} ${y})" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
}

function phoneIcon(x, y, color = blue) {
  return icon(x, y, color, `<path d="M-5.2-6.2c.3-.9 1.3-1.3 2.1-.9l1 .6c.7.4.9 1.2.5 1.8l-.7 1.2a7 7 0 0 0 3.4 3.4l1.2-.7c.6-.4 1.4-.2 1.8.5l.6 1c.4.8 0 1.8-.9 2.1l-.8.3c-.9.3-1.8.1-2.6-.5A11.4 11.4 0 0 1-6.4-3.6c-.6-.8-.8-1.7-.4-2.6z"/>`);
}

function mailIcon(x, y, color = blue) {
  return icon(x, y, color, `<rect x="-7" y="-5" width="14" height="10" rx="1.4"/><path d="M-6.4-4.2 L0 1.2 L6.4-4.2"/>`);
}

function globeIcon(x, y, color = blue) {
  return icon(x, y, color, `<circle cx="0" cy="0" r="6.2"/><path d="M-6.2 0h12.4M0-6.2c1.8 1.7 2.7 4 2.7 6.2s-.9 4.5-2.7 6.2c-1.8-1.7-2.7-4-2.7-6.2s.9-4.5 2.7-6.2"/>`);
}

function pinIcon(x, y, color = blue) {
  return `<g transform="translate(${x} ${y})" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M0-7.2a4.3 4.3 0 0 0-4.3 4.3c0 3.3 4.3 8.4 4.3 8.4s4.3-5.1 4.3-8.4A4.3 4.3 0 0 0 0-7.2z"/><circle cx="0" cy="-2.9" r="1.45" fill="${color}" stroke="none"/></g>`;
}

function personBlock(x, align, name, role, phone) {
  const anchor = align === 'end' ? 'end' : 'start';
  return `
  <text x="${x}" y="268" text-anchor="${anchor}" font-family="Segoe UI" font-size="24" font-weight="700" fill="${ink}">${name}</text>
  <text x="${x}" y="292" text-anchor="${anchor}" font-family="Segoe UI" font-size="12" font-weight="700" fill="${orange}" letter-spacing="1.2">${role}</text>
  <text x="${x}" y="316" text-anchor="${anchor}" font-family="Segoe UI" font-size="15" fill="${ink}">${phone}</text>`;
}

const frontTeam = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500" viewBox="0 0 900 500">
  <rect width="900" height="500" fill="#f7f9fc"/>
  <rect width="900" height="8" fill="${blue}"/>
  <rect y="492" width="900" height="8" fill="${orange}"/>
  <image href="${logoHref}" x="250" y="22" width="400" height="136"/>
  <line x1="48" y1="176" x2="852" y2="176" stroke="${line}" stroke-width="1.5"/>
  ${personBlock(48, 'start', 'Suman Thakur', 'DIRECTOR &amp; FOUNDER', '+91 88007 06663')}
  ${personBlock(852, 'end', 'Ravindra Thakur', 'SALES HEAD', '+91 98733 61518')}
  <line x1="450" y1="214" x2="450" y2="328" stroke="${line}" stroke-width="1.5"/>
  <text x="450" y="362" text-anchor="middle" font-family="Segoe UI" font-size="14" font-weight="600" fill="${blue}">Software Ek Kaam Anek</text>
  <rect y="392" width="900" height="100" fill="#ffffff"/>
  <line x1="0" y1="392" x2="900" y2="392" stroke="${line}" stroke-width="1.5"/>
  ${globeIcon(42, 424)}
  <text x="58" y="429" font-family="Segoe UI" font-size="13" font-weight="600" fill="${blue}">www.sugamflow.com</text>
  ${mailIcon(250, 424)}
  <text x="266" y="429" font-family="Segoe UI" font-size="13" fill="${ink}">suman.thakur@sugamflow.com</text>
  ${mailIcon(520, 424)}
  <text x="536" y="429" font-family="Segoe UI" font-size="13" fill="${ink}">career@sugamflow.com</text>
  ${pinIcon(42, 462)}
  <text x="58" y="467" font-family="Segoe UI" font-size="13" fill="${muted}">${address1} ${address2}</text>
</svg>`;

const frontDirector = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500" viewBox="0 0 900 500">
  <rect width="900" height="500" fill="#f7f9fc"/>
  <rect width="10" height="500" fill="${blue}"/>
  <rect x="890" width="10" height="500" fill="${orange}"/>
  <image href="${logoHref}" x="36" y="22" width="340" height="116"/>
  <text x="48" y="196" font-family="Segoe UI" font-size="34" font-weight="700" fill="${ink}">Suman Thakur</text>
  <text x="48" y="226" font-family="Segoe UI" font-size="14" font-weight="700" fill="${orange}" letter-spacing="1.4">DIRECTOR &amp; FOUNDER</text>
  <text x="48" y="256" font-family="Segoe UI" font-size="15" fill="${muted}">SugamFlow ERP Solutions Pvt. Ltd.</text>
  <text x="48" y="282" font-family="Segoe UI" font-size="14" fill="${blue}">Software Ek Kaam Anek</text>
  <line x1="500" y1="168" x2="500" y2="390" stroke="${line}" stroke-width="1.5"/>
  ${phoneIcon(536, 196)}
  <text x="556" y="201" font-family="Segoe UI" font-size="16" fill="${ink}">+91 88007 06663</text>
  ${mailIcon(536, 236)}
  <text x="556" y="241" font-family="Segoe UI" font-size="15" fill="${ink}">suman.thakur@sugamflow.com</text>
  ${globeIcon(536, 276)}
  <text x="556" y="281" font-family="Segoe UI" font-size="15" font-weight="600" fill="${blue}">www.sugamflow.com</text>
  ${pinIcon(536, 326)}
  <text x="556" y="320" font-family="Segoe UI" font-size="14" fill="${muted}">${address1}</text>
  <text x="556" y="342" font-family="Segoe UI" font-size="14" fill="${muted}">${address2}</text>
  <rect y="418" width="900" height="82" fill="#ffffff"/>
  <line x1="0" y1="418" x2="900" y2="418" stroke="${line}" stroke-width="1.5"/>
  <text x="48" y="466" font-family="Segoe UI" font-size="14" fill="${muted}">ERP  ·  CRM  ·  Retail  ·  Clinic  ·  Hospital  ·  School</text>
</svg>`;

const services = [
  ['ERP', 'Inventory, billing, purchase, GST'],
  ['CRM', 'Leads, follow-up, field sales'],
  ['Industry', 'Retail, wholesale, clinic, hospital, school'],
  ['Digital', 'Cloud software and business automation'],
];

function serviceRows() {
  return services.map((row, index) => {
    const y = 168 + index * 46;
    return `<text x="36" y="${y}" font-family="Segoe UI" font-size="15" font-weight="700" fill="${orange}">${row[0]}</text>
    <text x="36" y="${y + 18}" font-family="Segoe UI" font-size="13" fill="#e7eef6">${row[1]}</text>`;
  }).join('\n  ');
}

function backCard(qr, phones) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500" viewBox="0 0 900 500">
  <rect width="900" height="500" fill="${navy}"/>
  <rect width="8" height="500" fill="${orange}"/>
  <rect x="28" y="18" width="250" height="86" rx="8" fill="#ffffff"/>
  <image href="${logoHref}" x="36" y="24" width="234" height="80"/>
  <text x="296" y="48" font-family="Segoe UI" font-size="20" font-weight="700" fill="#ffffff">One Platform. <tspan fill="${orange}">Every Business.</tspan></text>
  <text x="296" y="74" font-family="Segoe UI" font-size="14" font-weight="600" fill="#9ec0ea">Smarter Growth. Software Ek Kaam Anek.</text>
  <text x="296" y="96" font-family="Segoe UI" font-size="12" fill="#c5d4e6">SugamFlow ERP Solutions Pvt. Ltd.</text>
  ${serviceRows()}
  ${qrSvg(qr, 648, 118, 224)}
  <text x="760" y="358" text-anchor="middle" font-family="Segoe UI" font-size="12" fill="#c5d4e6">Scan to save contact</text>
  <line x1="28" y1="368" x2="872" y2="368" stroke="#234066" stroke-width="1.5"/>
  ${phoneIcon(42, 400, orange)}
  <text x="58" y="405" font-family="Segoe UI" font-size="13" fill="#ffffff">${phones}</text>
  ${mailIcon(42, 430, orange)}
  <text x="58" y="435" font-family="Segoe UI" font-size="13" fill="#ffffff">suman.thakur@sugamflow.com</text>
  ${globeIcon(430, 400, orange)}
  <text x="446" y="405" font-family="Segoe UI" font-size="13" font-weight="600" fill="${orange}">www.sugamflow.com</text>
  ${pinIcon(430, 430, orange)}
  <text x="446" y="428" font-family="Segoe UI" font-size="12" fill="#e7eef6">${address1}</text>
  <text x="446" y="446" font-family="Segoe UI" font-size="12" fill="#e7eef6">${address2}</text>
</svg>`;
}

const directorQr = qrModules(directorVcard);
const teamQr = qrModules(teamVcard);
const backDirector = backCard(directorQr, '+91 88007 06663');
const backTeam = backCard(teamQr, '+91 88007 06663  ·  +91 98733 61518');

const font = {
  fontFiles: ['C:/Windows/Fonts/segoeui.ttf', 'C:/Windows/Fonts/segoeuib.ttf'],
  loadSystemFonts: false,
  defaultFontFamily: 'Segoe UI',
};

function render(svg, file) {
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: 1063 }, font }).render().asPng();
  writeFileSync(join(here, file), png);
}

function preview(front, back, file) {
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1900" height="620" viewBox="0 0 1900 620">
  <rect width="1900" height="620" fill="#e7ece9"/>
  <g transform="translate(40,60)">${front.replace(/^<\?xml[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')}</g>
  <g transform="translate(980,60)">${back.replace(/^<\?xml[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')}</g>
</svg>`;
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: 1900 }, font }).render().asPng();
  writeFileSync(join(here, file), png);
}

function writePdf(frontPng, backPng, pdfName) {
  const mm = 72 / 25.4;
  const pageW = 90 * mm;
  const pageH = 50 * mm;
  const doc = new PDFDocument({ size: [pageW, pageH], margin: 0 });
  const pdfPath = join(here, pdfName);
  const stream = createWriteStream(pdfPath);
  doc.pipe(stream);
  doc.image(join(here, frontPng), 0, 0, { width: pageW, height: pageH });
  doc.addPage({ size: [pageW, pageH], margin: 0 });
  doc.image(join(here, backPng), 0, 0, { width: pageW, height: pageH });
  doc.end();
  return new Promise((resolve, reject) => {
    stream.on('finish', () => resolve(pdfPath));
    stream.on('error', reject);
  });
}

function scanBackQr(pngPath, needle) {
  const decoded = PNG.sync.read(readFileSync(pngPath));
  const scale = decoded.width / 900;
  const x0 = Math.round(648 * scale);
  const y0 = Math.round(118 * scale);
  const size = Math.round(224 * scale);
  const crop = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const src = ((y0 + y) * decoded.width + (x0 + x)) * 4;
      const dst = (y * size + x) * 4;
      crop[dst] = decoded.data[src];
      crop[dst + 1] = decoded.data[src + 1];
      crop[dst + 2] = decoded.data[src + 2];
      crop[dst + 3] = decoded.data[src + 3];
    }
  }
  const scanned = jsQR(crop, size, size, { inversionAttempts: 'attemptBoth' });
  return Boolean(scanned && scanned.data.includes(needle));
}

writeFileSync(join(here, 'front-director-sales.svg'), frontTeam);
writeFileSync(join(here, 'back-director-sales.svg'), backTeam);
writeFileSync(join(here, 'front-director.svg'), frontDirector);
writeFileSync(join(here, 'back-director.svg'), backDirector);
writeFileSync(join(here, 'contact-director.vcf'), directorVcard);
writeFileSync(join(here, 'contact-director-sales.vcf'), teamVcard);

render(frontTeam, 'SugamFlow-director-sales-front.png');
render(backTeam, 'SugamFlow-director-sales-back.png');
render(frontDirector, 'SugamFlow-director-front.png');
render(backDirector, 'SugamFlow-director-back.png');
preview(frontTeam, backTeam, 'SugamFlow-director-sales-preview.png');
preview(frontDirector, backDirector, 'SugamFlow-director-preview.png');

const teamPdf = await writePdf(
  'SugamFlow-director-sales-front.png',
  'SugamFlow-director-sales-back.png',
  'SugamFlow-Director-SalesHead-visiting-card.pdf',
);
const directorPdf = await writePdf(
  'SugamFlow-director-front.png',
  'SugamFlow-director-back.png',
  'SugamFlow-Director-visiting-card.pdf',
);

console.log(JSON.stringify({
  teamPdf,
  directorPdf,
  teamQrModules: teamQr.modules.size,
  directorQrModules: directorQr.modules.size,
  teamQrScans: scanBackQr(join(here, 'SugamFlow-director-sales-back.png'), 'Ravindra Thakur'),
  directorQrScans: scanBackQr(join(here, 'SugamFlow-director-back.png'), 'Suman Thakur'),
}));
