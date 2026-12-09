import { readUint24, riffChunks, webpChunks, writeWebp, type WebpChunk } from './webp-container.ts';

const FRAME_HEADER_SIZE = 16;
const MAX_ENCODER_DIMENSION = 16383;
const isImage = ({ type }: WebpChunk) => type === 'VP8 ' || type === 'VP8L';
const isFrameData = (chunk: WebpChunk) => isImage(chunk) || chunk.type === 'ALPH';

function bitstreamDimensions({ type, payload }: WebpChunk) {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (type === 'VP8L' && payload.length >= 5 && payload[0] === 0x2f) {
    const dimensions = view.getUint32(1, true);
    return { width: (dimensions & 0x3fff) + 1, height: ((dimensions >>> 14) & 0x3fff) + 1 };
  }
  if (type === 'VP8 ' && payload.length >= 10) {
    return { width: view.getUint16(6, true) & 0x3fff, height: view.getUint16(8, true) & 0x3fff };
  }
  throw new Error('WebP 动画帧缺少有效的图片数据');
}

async function optimizeFrame(
  frame: WebpChunk,
  canvasWidth: number,
  canvasHeight: number,
  decode: (buffer: ArrayBuffer) => Promise<ImageData>,
  encode: (image: ImageData) => Promise<ArrayBuffer>,
): Promise<Uint8Array> {
  const header = frame.payload.subarray(0, FRAME_HEADER_SIZE);
  const width = readUint24(header, 6) + 1;
  const height = readUint24(header, 9) + 1;
  if (readUint24(header, 0) * 2 + width > canvasWidth || readUint24(header, 3) * 2 + height > canvasHeight) {
    throw new Error('WebP 动画帧超出画布范围');
  }

  const chunks = [...riffChunks(frame.payload.subarray(FRAME_HEADER_SIZE))];
  const hasAlphaChunk = chunks[0]?.type === 'ALPH';
  const imageIndex = hasAlphaChunk ? 1 : 0;
  const image = chunks[imageIndex];
  const extraChunks = chunks.slice(imageIndex + 1);
  if (!image || !isImage(image) || (hasAlphaChunk && image.type === 'VP8L') || extraChunks.some(isFrameData)) {
    throw new Error('WebP 动画帧数据块无效');
  }
  const encodedSize = bitstreamDimensions(image);
  if (encodedSize.width !== width || encodedSize.height !== height) throw new Error('WebP 动画帧尺寸不匹配');

  const imageChunks = chunks.slice(0, imageIndex + 1).map(chunk => chunk.bytes);
  const originalSize = imageChunks.reduce((total, chunk) => total + chunk.length, 0);
  if (hasAlphaChunk) {
    // A standalone lossy WebP needs an extended header to declare its alpha chunk.
    const extended = new Uint8Array([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    extended.set(header.subarray(6, 12), 12);
    imageChunks.unshift(extended);
  }
  const pixels = await decode(writeWebp(imageChunks).buffer);
  if (width > MAX_ENCODER_DIMENSION || height > MAX_ENCODER_DIMENSION) return frame.bytes;

  const encoded = new Uint8Array(await encode(pixels));
  const replacement = [...webpChunks(encoded)].filter(isFrameData).map(chunk => chunk.bytes);
  const newSize = replacement.reduce((total, chunk) => total + chunk.length, 0);
  if (newSize === 0) throw new Error('WebP 编码失败');
  if (newSize >= originalSize) return frame.bytes;

  // Only replace the frame's image chunks. Keep its coordinates, timing and compositing flags.
  const result = new Uint8Array(frame.bytes.length - originalSize + newSize);
  result.set(frame.bytes.subarray(0, 8 + FRAME_HEADER_SIZE));
  new DataView(result.buffer).setUint32(4, result.length - 8, true);
  let offset = 8 + FRAME_HEADER_SIZE;
  for (const chunk of [...replacement, ...extraChunks.map(chunk => chunk.bytes)]) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export async function optimizeAnimatedWebp(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  decode: (buffer: ArrayBuffer) => Promise<ImageData>,
  encode: (image: ImageData) => Promise<ArrayBuffer>,
): Promise<ArrayBuffer> {
  const original = new Uint8Array(buffer);
  const chunks: Uint8Array[] = [];
  let optimized = false;
  for (const chunk of webpChunks(original)) {
    const result = chunk.type === 'ANMF' ? await optimizeFrame(chunk, width, height, decode, encode) : chunk.bytes;
    chunks.push(result);
    if (result !== chunk.bytes) optimized = true;
  }
  return optimized ? writeWebp(chunks).buffer : buffer;
}
