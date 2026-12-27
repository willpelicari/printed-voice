// Opus packets are printed without the Ogg file around them, which would only
// waste room. This rebuilds the file, so that ordinary players can open it.

function checksum(bytes: Uint8Array) {
  let crc = 0;
  for (const b of bytes) {
    crc = (crc ^ (b << 24)) >>> 0;
    for (let i = 0; i < 8; i++)
      crc = (crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1) >>> 0;
  }
  return crc;
}

function page(
  packet: Uint8Array,
  flags: number,
  position: number,
  order: number,
) {
  const laces: number[] = [];
  let left = packet.length;
  for (; left >= 255; left -= 255) laces.push(255);
  laces.push(left);
  const out = new Uint8Array(27 + laces.length + packet.length);
  const view = new DataView(out.buffer);
  out.set([0x4f, 0x67, 0x67, 0x53, 0, flags]);
  view.setUint32(6, position, true);
  view.setUint32(14, 1, true);
  view.setUint32(18, order, true);
  out[26] = laces.length;
  out.set(laces, 27);
  out.set(packet, 27 + laces.length);
  view.setUint32(22, checksum(out), true);
  return out;
}

/** `bytes` holds 60 ms packets, each one after its length (1 or 2 bytes). */
export function toOgg(bytes: Uint8Array) {
  const text = (s: string) => [...s].map(c => c.charCodeAt(0));
  const skip = 312;
  const head = Uint8Array.from([
    ...text('OpusHead'),
    1,
    1,
    skip & 255,
    skip >> 8,
    0x80,
    0xbb,
    0,
    0,
    0,
    0,
    0,
  ]);
  const tags = Uint8Array.from([...text('OpusTags'), 0, 0, 0, 0, 0, 0, 0, 0]);
  const pages = [page(head, 2, 0, 0), page(tags, 0, 0, 1)];
  let position = 0;
  for (let i = 0; i < bytes.length; ) {
    let size = bytes[i++];
    if (size >= 128) size = ((size & 127) << 8) | bytes[i++];
    position += 2880;
    pages.push(
      page(
        bytes.subarray(i, i + size),
        i + size >= bytes.length ? 4 : 0,
        position,
        pages.length,
      ),
    );
    i += size;
  }
  const out = new Uint8Array(pages.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pages) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * The opposite of `toOgg`: takes the packets out of an Ogg Opus file. The file
 * must be mono, with 60 ms packets, because `toOgg` assumes both.
 */
export function fromOgg(file: Uint8Array) {
  const packets: number[][] = [];
  let packet: number[] = [];
  for (let i = 0; i + 27 <= file.length; ) {
    const laces = file.subarray(i + 27, i + 27 + file[i + 26]);
    i += 27 + laces.length;
    for (const lace of laces) {
      packet.push(...file.subarray(i, i + lace));
      i += lace;
      if (lace < 255) {
        packets.push(packet);
        packet = [];
      }
    }
  }
  // The first two packets only describe the file.
  return Uint8Array.from(
    packets
      .slice(2)
      .flatMap(p => [
        ...(p.length < 128
          ? [p.length]
          : [128 | (p.length >> 8), p.length & 255]),
        ...p,
      ]),
  );
}
