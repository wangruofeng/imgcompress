import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import decode, { init as initDecoder } from '@jsquash/webp/decode.js';
import encode, { init as initEncoder } from '@jsquash/webp/encode.js';
import { optimizeAnimatedWebp } from '../src/lib/animated-webp.ts';
import { identify } from '../src/lib/formats.ts';
import { webpChunks, writeWebp } from '../src/lib/webp-container.ts';

function chunk(type, payload) {
  const bytes = Buffer.alloc(8 + payload.length + (payload.length % 2));
  bytes.write(type);
  bytes.writeUInt32LE(payload.length, 4);
  bytes.set(payload, 8);
  return bytes;
}

test('animated WebP preserves frame controls and alpha while removing unnecessary frame bytes', async () => {
  const loadWasm = path => WebAssembly.compile(readFileSync(new URL(import.meta.resolve(path))));
  await initDecoder(await loadWasm('@jsquash/webp/codec/dec/webp_dec.wasm'));
  await initEncoder(await loadWasm('@jsquash/webp/codec/enc/webp_enc.wasm'));

  const width = 32;
  const height = 24;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) {
    pixels.set([60, 120, 180, (offset / 4 % width) * 7], offset);
  }
  const still = new Uint8Array(await encode({ data: pixels, width, height }, { quality: 100, alpha_compression: 0 }));
  const [extended, ...image] = [...webpChunks(still)];
  assert.equal(identify(still).preserve, undefined);
  assert.equal(image[0].type, 'ALPH');

  const canvas = chunk('VP8X', [0x12, 0, 0, 0, width + 1, 0, 0, height + 1, 0, 0]);
  const animation = chunk('ANIM', [150, 133, 0, 70, 3, 0]);
  const frame = (offset, duration, flags) => {
    const header = [offset, 0, 0, offset, 0, 0, width - 1, 0, 0, height - 1, 0, 0, duration, 0, 0, flags];
    return chunk('ANMF', Buffer.concat([Buffer.from(header), ...image.map(part => part.bytes)]));
  };
  const source = writeWebp([canvas, animation, frame(0, 80, 2), frame(1, 120, 1)]);
  const info = { mime: 'image/webp', preserve: 'animation', width: width + 2, height: height + 2 };
  assert.deepEqual(identify(source), info);
  assert.throws(() => identify(source.subarray(0, -1)), /WebP/);

  const optimized = new Uint8Array(await optimizeAnimatedWebp(
    source.buffer, info.width, info.height, decode,
    data => encode(data, { quality: 100, lossless: 1, exact: 1 }),
  ));
  assert.ok(optimized.length < source.length);
  assert.deepEqual(identify(optimized), info);
  const originalChunks = [...webpChunks(source)];
  const optimizedChunks = [...webpChunks(optimized)];
  assert.deepEqual(optimizedChunks.map(part => part.type), originalChunks.map(part => part.type));
  assert.deepEqual(optimizedChunks[1].payload, originalChunks[1].payload);

  const originalPixels = (await decode(still.buffer)).data;
  for (let index = 2; index < optimizedChunks.length; index++) {
    const { payload } = optimizedChunks[index];
    assert.deepEqual(payload.subarray(0, 16), originalChunks[index].payload.subarray(0, 16));
    const framePixels = await decode(writeWebp([extended.bytes, payload.subarray(16)]).buffer);
    assert.deepEqual(framePixels.data, originalPixels);
  }

  const unchanged = await optimizeAnimatedWebp(source.buffer, info.width, info.height, decode, async () => still.buffer);
  assert.strictEqual(unchanged, source.buffer);
});
