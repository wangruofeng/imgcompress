export interface WebpChunk {
  type: string;
  bytes: Uint8Array;
  payload: Uint8Array;
}

export function readUint24(data: Uint8Array, offset: number): number {
  return data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16);
}

export function* riffChunks(data: Uint8Array): Generator<WebpChunk> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 0;
  while (offset < data.length) {
    const start = offset + 8;
    if (start > data.length) throw new Error('WebP 数据块不完整');
    const size = view.getUint32(offset + 4, true);
    const end = start + size + (size % 2);
    if (end > data.length) throw new Error('WebP 数据块不完整');
    yield {
      type: String.fromCharCode(...data.subarray(offset, offset + 4)),
      bytes: data.subarray(offset, end),
      payload: data.subarray(start, start + size),
    };
    offset = end;
  }
}

export function webpChunks(data: Uint8Array): Generator<WebpChunk> {
  const size = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(4, true);
  if (size < 4 || size % 2 !== 0 || size + 8 > data.length) throw new Error('WebP 文件大小字段无效');
  return riffChunks(data.subarray(12, size + 8));
}

export function writeWebp(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(12 + chunks.reduce((total, chunk) => total + chunk.length, 0));
  data.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]); // RIFF, size, WEBP
  new DataView(data.buffer).setUint32(4, data.length - 8, true);
  let offset = 12;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}
