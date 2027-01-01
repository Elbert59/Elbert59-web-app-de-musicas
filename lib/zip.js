'use strict';
// Leitor ZIP mínimo (store + deflate), sem dependências.
const zlib = require('zlib');
function unzip(buffer) {
  const files = {};
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    const sig = buffer.readUInt32LE(offset);
    if (sig !== 0x04034b50) break; // fim dos arquivos locais
    const method = buffer.readUInt16LE(offset + 8);
    const compSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('utf8', offset + 30, offset + 30 + nameLen);
    const start = offset + 30 + nameLen + extraLen;
    const data = buffer.subarray(start, start + compSize);
    if (!name.endsWith('/')) {
      if (method === 0) files[name] = Buffer.from(data);
      else if (method === 8) files[name] = zlib.inflateRawSync(data);
      else throw new Error('Método de compressão ZIP não suportado: ' + method);
    }
    offset = start + compSize;
  }
  if (!Object.keys(files).length) throw new Error('ZIP vazio ou inválido');
  return files;
}
module.exports = { unzip };
