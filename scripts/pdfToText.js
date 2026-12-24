const fs = require('fs');
const path = require('path');
const pdfParse = require('pdf-parse');

const PDF_PATH = path.join(__dirname, '..', 'docs', 'bf_bot_manager_manual_version_3_0.pdf');
const OUT_PATH = path.join(__dirname, '..', 'docs', 'bfbm_manual.txt');

function renderPage(pageData) {
  return pageData
    .getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false })
    .then((textContent) => {
      const items = [];
      for (const item of textContent.items) {
        if (!item || typeof item.str !== 'string') continue;
        const str = item.str.replace(/\u00A0/g, ' ');
        if (str.length === 0) continue;
        const t = item.transform || [1, 0, 0, 1, 0, 0];
        const x = t[4] || 0;
        const y = t[5] || 0;
        const fontSize = Math.hypot(t[0] || 0, t[1] || 0) || Math.abs(t[3] || 0) || 10;
        const width = typeof item.width === 'number' ? item.width : 0;
        items.push({ str, x, y, width, fontSize });
      }

      // Ordenar de arriba a abajo (y descendente) y de izquierda a derecha (x ascendente)
      items.sort((a, b) => {
        if (Math.abs(a.y - b.y) > 2.5) return b.y - a.y;
        return a.x - b.x;
      });

      const lines = [];
      for (const item of items) {
        const lastLine = lines[lines.length - 1];
        if (!lastLine || Math.abs(item.y - lastLine.y) > 2.5) {
          lines.push({ y: item.y, parts: [item] });
        } else {
          lastLine.parts.push(item);
        }
      }

      const renderedLines = lines.map((line) => {
        line.parts.sort((a, b) => a.x - b.x);
        let text = '';
        let prev = null;
        for (const part of line.parts) {
          if (prev) {
            const prevEnd = prev.x + prev.width;
            const gap = part.x - prevEnd;
            const threshold = Math.max(1.0, Math.min(prev.fontSize, part.fontSize) * 0.15);
            const prevEndsWithSpaceOrHyphen = /[\s-]$/.test(text);
            const nextStartsWithSpaceOrPunct = /^[\s.,;:!?)\]}]/.test(part.str);
            if (
              !prevEndsWithSpaceOrHyphen &&
              !nextStartsWithSpaceOrPunct &&
              gap > threshold
            ) {
              text += ' ';
            }
          }
          text += part.str;
          prev = part;
        }
        return text.trimEnd();
      });

      const pageNum = pageData.pageIndex + 1;
      return `\n=== PAGE ${pageNum} ===\n` + renderedLines.join('\n');
    });
}

function cleanText(raw) {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

async function main() {
  if (!fs.existsSync(PDF_PATH)) {
    throw new Error(`No se encontró el PDF en: ${PDF_PATH}`);
  }
  const buffer = fs.readFileSync(PDF_PATH);
  const data = await pdfParse(buffer, { pagerender: renderPage });
  const cleaned = cleanText(data.text || '');

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, cleaned, 'utf8');

  const lineCount = cleaned.split('\n').length;
  console.log(`Páginas procesadas: ${data.numpages}`);
  console.log(`Caracteres escritos: ${cleaned.length}`);
  console.log(`Líneas escritas: ${lineCount}`);
  console.log(`Archivo generado: ${OUT_PATH}`);
}

main().catch((err) => {
  console.error('Error extrayendo PDF:', err);
  process.exit(1);
});
