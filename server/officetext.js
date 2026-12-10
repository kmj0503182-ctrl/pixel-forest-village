// 워드(docx)·PPT(pptx)·엑셀(xlsx) 파일에서 글자만 뽑아 텍스트로 만듭니다. (오피스 프로그램 없이 동작)
const fs = require('fs');
const zlib = require('zlib');

// ── 아주 작은 zip 읽기 ──
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip 형식이 아니에요');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    files.set(name, { method, csize, off });
    p += 46 + nlen + elen + clen;
  }
  return {
    names: [...files.keys()],
    read(name) {
      const f = files.get(name);
      if (!f) return null;
      const start = f.off + 30 + buf.readUInt16LE(f.off + 26) + buf.readUInt16LE(f.off + 28);
      const data = buf.slice(start, start + f.csize);
      const out = f.method === 8 ? zlib.inflateRawSync(data) : data;
      return out.toString('utf8');
    },
  };
}

function decode(s) {
  return s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}
const num = (s) => parseInt((s.match(/(\d+)\.xml$/) || [])[1] || '0', 10);

// 문단(<w:p>, <a:p>) 단위로 글자 모으기
function paragraphs(xml, pTag, tTag) {
  const out = [];
  const re = new RegExp(`<${pTag}[ >][\\s\\S]*?</${pTag}>`, 'g');
  const tre = new RegExp(`<${tTag}(?: [^>]*)?>([\\s\\S]*?)</${tTag}>|<w:tab/>|<w:br/>`, 'g');
  for (const m of xml.match(re) || []) {
    let line = '';
    let t;
    tre.lastIndex = 0;
    while ((t = tre.exec(m))) line += t[1] !== undefined ? decode(t[1]) : (t[0] === '<w:tab/>' ? '\t' : '\n');
    out.push(line);
  }
  return out;
}

function docx(z) {
  const body = z.read('word/document.xml') || '';
  // 표는 칸을 " | " 로 이어서 한 줄로
  const withTables = body.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (row) => {
    const cells = (row.match(/<w:tc[ >][\s\S]*?<\/w:tc>/g) || []).map((c) => paragraphs(c, 'w:p', 'w:t').join(' ').trim());
    return `<w:p><w:t>| ${cells.join(' | ')} |</w:t></w:p>`;
  });
  let text = paragraphs(withTables, 'w:p', 'w:t').join('\n');
  const com = z.read('word/comments.xml');
  if (com) {
    const items = (com.match(/<w:comment [\s\S]*?<\/w:comment>/g) || []).map((c, i) => {
      const who = decode((c.match(/w:author="([^"]*)"/) || [])[1] || '');
      return `[메모 ${i + 1}${who ? ` - ${who}` : ''}] ${paragraphs(c, 'w:p', 'w:t').join(' ').trim()}`;
    });
    if (items.length) text += '\n\n=== 메모(코멘트) ===\n' + items.join('\n');
  }
  return text;
}

function pptx(z) {
  const slides = z.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => num(a) - num(b));
  return slides.map((s) => {
    const body = paragraphs(z.read(s), 'a:p', 'a:t').filter((l) => l.trim()).join('\n');
    const note = z.read(`ppt/notesSlides/notesSlide${num(s)}.xml`);
    const notes = note ? paragraphs(note, 'a:p', 'a:t').filter((l) => l.trim() && !/^\d+$/.test(l.trim())).join('\n') : '';
    return `=== 슬라이드 ${num(s)} ===\n${body}${notes ? `\n(발표자 메모) ${notes}` : ''}`;
  }).join('\n\n');
}

function xlsx(z) {
  const ss = z.read('xl/sharedStrings.xml') || '';
  const shared = (ss.match(/<si>[\s\S]*?<\/si>/g) || []).map((si) => (si.match(/<t(?: [^>]*)?>([\s\S]*?)<\/t>/g) || []).map((t) => decode(t.replace(/<[^>]+>/g, ''))).join(''));
  const wb = z.read('xl/workbook.xml') || '';
  const names = (wb.match(/<sheet [^>]*>/g) || []).map((s) => decode((s.match(/name="([^"]*)"/) || [])[1] || ''));
  const sheets = z.names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => num(a) - num(b));
  return sheets.map((s, i) => {
    const rows = (z.read(s).match(/<row[ >][\s\S]*?<\/row>/g) || []).slice(0, 2000).map((r) => (r.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []).map((c) => {
      const type = (c.match(/ t="([^"]*)"/) || [])[1];
      const v = (c.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      if (type === 's') return shared[+v] || '';
      if (type === 'inlineStr') return decode(((c.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1]) || '');
      return v !== undefined ? decode(v) : '';
    }).join('\t')).filter((l) => l.trim());
    return `=== 시트: ${names[i] || i + 1} ===\n${rows.join('\n')}`;
  }).join('\n\n');
}

function extractText(file) {
  const z = readZip(fs.readFileSync(file));
  const ext = file.toLowerCase().split('.').pop();
  const text = ext === 'docx' ? docx(z) : ext === 'pptx' ? pptx(z) : ext === 'xlsx' ? xlsx(z) : null;
  if (text === null) throw new Error('지원하지 않는 형식');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { extractText };
