// JMA HRIT Issue 1.2, packet dump with 1024-byte CADUs and VC 33.
const mask = new Uint8Array(892);
let register = 255;
for (let i = 0; i < mask.length; i++) {
  for (let bit = 0; bit < 8; bit++) {
    mask[i] = (mask[i] << 1) | (register & 1);
    let parity = register & 0xa9;
    parity ^= parity >> 4;
    parity ^= parity >> 2;
    parity ^= parity >> 1;
    register = (register >> 1) | ((parity & 1) << 7);
  }
}

export function crc16(data) {
  let crc = 0xffff;
  for (const value of data) {
    crc ^= value << 8;
    for (let bit = 0; bit < 8; bit++)
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  return crc;
}

const u16 = (b, i) => b[i] * 256 + b[i + 1];

export function readJmaCadu(bytes) {
  if (!bytes.length || bytes.length % 1024 || bytes.length > 128 * 1024 * 1024)
    throw Error('CADU vazio, truncado ou acima de 128 MiB.');
  let previousFrame, previousPacket, used = 0, required = 6, file, written = 0;
  const files = [], packet = new Uint8Array(65542);
  function receive(p) {
    const header = u16(p, 0), sequence = u16(p, 2);
    if ((header & 2047) === 2047) return;
    if ((header & 0xf7ff) !== 0x0420) throw Error('APID incompatível com o perfil de imagem JMA.');
    const flags = sequence >>> 14, start = !!(flags & 1), end = !!(flags & 2);
    if (p.length < (start ? 34 : 9) || start !== !!(header & 2048))
      throw Error('Cabeçalho secundário de pacote inválido.');
    if (crc16(p.subarray(6, -2)) !== u16(p, p.length - 2)) throw Error('CRC de pacote JMA inválido.');
    if (previousPacket !== undefined && (sequence & 16383) !== ((previousPacket + 1) & 16383))
      throw Error('Lacuna na sequência de pacotes JMA.');
    previousPacket = sequence & 16383;
    const payload = p.subarray(start ? 16 : 6, -2);
    if (start) {
      if (file || payload[0] || u16(payload, 1) !== 16) throw Error('Início de segmento HRIT inválido.');
      const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const headerBytes = view.getUint32(4);
      const size = headerBytes + Number((view.getBigUint64(8) + 7n) / 8n);
      if (headerBytes < 16 || size > bytes.length) throw Error('Comprimento do produto HRIT incompatível.');
      file = new Uint8Array(size);
      written = 0;
    }
    if (!file || written + payload.length > file.length) throw Error('Pacote fora dos limites do produto.');
    file.set(payload, written);
    written += payload.length;
    if (end) {
      if (written !== file.length) throw Error('Produto HRIT incompleto.');
      files.push(file);
      file = null;
    }
  }
  for (let i = 0; i < bytes.length; i += 1024) {
    if (bytes[i] !== 26 || bytes[i+1] !== 207 || bytes[i+2] !== 252 || bytes[i+3] !== 29)
      throw Error('Marcador de sincronismo CADU inválido.');
    const at = k => bytes[i + 4 + k] ^ mask[k];
    const vc = at(1) & 63;
    if (vc === 63) continue;
    if (vc !== 33 || at(0) >>> 6 !== 1) throw Error('Canal virtual CADU incompatível.');
    const frame = at(2) * 65536 + at(3) * 256 + at(4);
    if (previousFrame !== undefined && frame !== ((previousFrame + 1) & 0xffffff))
      throw Error('Lacuna entre quadros CADU.');
    previousFrame = frame;
    const pointer = ((at(6) & 7) << 8) | at(7);
    let first = 2047;
    for (let k = 8; k < 892; k++) {
      if (!used && first === 2047) first = k - 8;
      packet[used++] = at(k);
      if (used === 6) required = u16(packet, 4) + 7;
      if (used === required) {
        receive(packet.subarray(0, used));
        used = 0;
        required = 6;
      }
    }
    if (pointer !== first) throw Error('Ponteiro de início de pacote CADU incompatível.');
  }
  if (used || file || !files.length) throw Error('Captura CADU incompleta ou sem imagem JMA.');
  return files;
}
