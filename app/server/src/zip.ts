import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

/** Kleines ZIP für den Projekt-Export (→ plan_projekte Phase 2): ohne fremde Bibliothek, Einträge gespeichert oder deflate. */
// grenze: kein ZIP64, ganze Datei im Speicher; ab Exporten über 4 GB (viele lange Videos) auf ZIP64 und Streams umstellen
export interface ZipEntry { name: string; data: Buffer }

/** Name im Archiv: nur relative Pfade mit /, nichts nach oben, kein Doppelpunkt (Laufwerk, unter NTFS sonst ein versteckter Datenstrom). */
export function zipNameOk(name: string): boolean {
  return !!name && !name.startsWith('/') && !name.includes(':') && !name.includes('\\') && !name.split('/').some((p) => p === '..' || p === '');
}

const PACKED = /\.(png|webp|jpe?g|mp4|webm|mov|mkv|mp3|m4a|aac|ogg|flac)$/i;
const MAX_UNPACKED = 5 * 1024 ** 3;

export function zipWrite(entries: ZipEntry[], opts: { deflate?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    if (!zipNameOk(e.name)) throw new Error(`Bad name in archive: ${e.name}`);
    const name = Buffer.from(e.name, 'utf8');
    // Videos, Bilder und Ton sind schon gepackt: gar nicht erst versuchen, deflateRawSync auf GB-Videos blockierte den Server
    const packed = opts.deflate && !PACKED.test(e.name) ? deflateRawSync(e.data) : null;
    const use = packed && packed.length < e.data.length ? packed : null;
    const body = use ?? e.data;
    const crc = crc32(e.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6); // Namen in UTF-8
    head.writeUInt16LE(use ? 8 : 0, 8);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(e.data.length, 22);
    head.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(use ? 8 : 0, 10);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(body.length, 20);
    dir.writeUInt32LE(e.data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    parts.push(head, name, body);
    central.push(dir, name);
    offset += head.length + name.length + body.length;
    if (offset > 0xffffffff) throw new Error('Export larger than 4 GB');
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** Einträge über das zentrale Verzeichnis; prüft Prüfsumme und Namen, wirft bei Unbekanntem statt still etwas zu überspringen. */
export function zipRead(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP file');
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  let total = 0;
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('Damaged ZIP directory');
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const size = buf.readUInt32LE(at + 20);
    const usize = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const extra = buf.readUInt16LE(at + 30);
    const comment = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    at += 46 + nameLen + extra + comment;
    if (name.endsWith('/')) continue;
    if (!zipNameOk(name)) throw new Error(`Bad name in archive: ${name}`);
    // auch ehrlich angegebene Größen deckeln, sonst entpackten 65535 Einträge je 4 GB; ein Export hat 4 GB, gepackt ist nur das JSON
    if ((total += usize) > MAX_UNPACKED) throw new Error('Archive too large when unpacked');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    // höchstens die angegebene Größe entpacken: eine präparierte Datei (ZIP-Bombe) brächte sonst den Server um seinen Speicher
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(1, usize) }) : null;
    if (!data) throw new Error(`Unsupported compression in ${name}`);
    if (crc32(data) !== crc) throw new Error(`Checksum wrong: ${name}`);
    out.set(name, data);
  }
  return out;
}
