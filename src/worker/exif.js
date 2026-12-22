// 从原图前 256KB 读取 EXIF DateTimeOriginal / DateTimeDigitized
// 只提取拍摄时间字符串，不改写原图字节（保留 EXIF 与 GPS 原样）

const TAG_EXIF_IFD = 0x8769;
const TAG_DATE_ORIGINAL = 0x9003;
const TAG_DATE_DIGITIZED = 0x9004;
const TAG_OFFSET_ORIGINAL = 0x9011;
const TAG_OFFSET_DIGITIZED = 0x9012;

export const EXIF_SCAN_BYTES = 256 * 1024;

function findTiff(bytes) {
  for (let i = 0; i + 10 <= bytes.length; i++) {
    if (bytes[i] !== 0x45 || bytes[i + 1] !== 0x78 || bytes[i + 2] !== 0x69 || bytes[i + 3] !== 0x66) continue;
    if (bytes[i + 4] !== 0 || bytes[i + 5] !== 0) continue;
    const t = i + 6;
    if ((bytes[t] === 0x49 && bytes[t + 1] === 0x49 && bytes[t + 2] === 0x2a && bytes[t + 3] === 0)
      || (bytes[t] === 0x4d && bytes[t + 1] === 0x4d && bytes[t + 2] === 0 && bytes[t + 3] === 0x2a)) return t;
  }
  if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a)
    || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[3] === 0x2a)) return 0;
  return -1;
}

/** 返回 'YYYY-MM-DDTHH:mm:ss' 或带时区偏移的字符串；无 EXIF 时返回 null。 */
export function readExifDate(bytes) {
  const start = findTiff(bytes);
  if (start < 0) return null;
  const buf = bytes.buffer;
  const view = new DataView(buf, bytes.byteOffset + start, bytes.byteLength - start);
  const little = bytes[start] === 0x49;
  const u16 = (at) => (at >= 0 && at + 2 <= view.byteLength ? view.getUint16(at, little) : -1);
  const u32 = (at) => (at >= 0 && at + 4 <= view.byteLength ? view.getUint32(at, little) : -1);

  function readIfd(offset) {
    const tags = new Map();
    const count = u16(offset);
    if (count < 0 || count > 500) return tags;
    for (let i = 0; i < count; i++) {
      const entry = offset + 2 + i * 12;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const n = u32(entry + 4);
      if (tag < 0 || type < 0 || n < 0) break;
      if (type === 4 || type === 13) tags.set(tag, u32(entry + 8));
      else if (type === 2 && n > 0 && n < 64) {
        const at = n <= 4 ? entry + 8 : u32(entry + 8);
        if (at < 0 || at + n > view.byteLength) continue;
        let text = '';
        for (let k = 0; k < n; k++) {
          const c = view.getUint8(at + k);
          if (c === 0) break;
          text += String.fromCharCode(c);
        }
        tags.set(tag, text.trim());
      }
    }
    return tags;
  }

  const ifd0 = readIfd(u32(4));
  const exifAt = ifd0.get(TAG_EXIF_IFD);
  if (typeof exifAt !== 'number' || exifAt <= 0) return null;
  const exif = readIfd(exifAt);

  for (const [dateTag, offsetTag] of [
    [TAG_DATE_ORIGINAL, TAG_OFFSET_ORIGINAL],
    [TAG_DATE_DIGITIZED, TAG_OFFSET_DIGITIZED],
  ]) {
    const raw = exif.get(dateTag);
    const m = typeof raw === 'string' ? /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(raw) : null;
    if (!m) continue;
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
    const offset = exif.get(offsetTag);
    return typeof offset === 'string' && /^[+-]\d{2}:\d{2}$/.test(offset) ? iso + offset : iso;
  }
  return null;
}
