import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

// Original geometric book mark; generated here so no binary source or image dependency is needed.
function iconPng(size) {
  const pixels = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size; const v = y / size;
      const book = u > 0.23 && u < 0.77 && v > 0.25 && v < 0.72;
      const spine = Math.abs(u - 0.5) < 0.014;
      const line = u > 0.3 && u < 0.7 && !spine && [0.37, 0.47, 0.57].some((at) => Math.abs(v - at) < 0.008);
      const color = book && !spine && !line ? [255, 255, 255] : [185, 79, 29];
      const offset = y * (size * 3 + 1) + 1 + x * 3;
      color.forEach((value, index) => { pixels[offset + index] = value; });
    }
  }
  const crc32 = (bytes) => {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const payload = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(payload));
    return Buffer.concat([head, payload, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

export function desktopAssets() {
  return {
    name: 'teacher-desktop-assets',
    apply: 'build',
    generateBundle(_options, bundle) {
      const version = createHash('sha256');
      Object.values(bundle).sort((a, b) => a.fileName.localeCompare(b.fileName)).forEach((file) => version.update(file.type === 'chunk' ? file.code : file.source));
      const worker = readFileSync(new URL('./teacher-worker.js', import.meta.url), 'utf8');
      this.emitFile({ type: 'asset', fileName: 'teacher-worker.js', source: `// build ${version.digest('hex').slice(0, 16)}\n${worker}` });
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: JSON.stringify({
        id: '/', name: '教师工作室', short_name: '教师工作室', lang: 'zh-CN',
        description: '学生、课程、教学记录与教学助手', start_url: '/#/today', scope: '/',
        display: 'standalone', background_color: '#F5F1EA', theme_color: '#F5F1EA',
        icons: [192, 512].map((size) => ({ src: `/app-icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any maskable' })),
        shortcuts: [{ name: '教学助手', url: '/#/agent' }, { name: '连接微信', url: '/#/settings/wechat' }],
      }) });
      for (const size of [192, 512]) this.emitFile({ type: 'asset', fileName: `app-icon-${size}.png`, source: iconPng(size) });
    },
  };
}
