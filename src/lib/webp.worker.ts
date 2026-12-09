import encodeWebp, { init as initWebp } from '@jsquash/webp/encode';
import decodeWebp, { init as initWebpDecoder } from '@jsquash/webp/decode';
import wasmURL from '@jsquash/webp/codec/enc/webp_enc.wasm?url';
import simdWasmURL from '@jsquash/webp/codec/enc/webp_enc_simd.wasm?url';
import decoderWasmURL from '@jsquash/webp/codec/dec/webp_dec.wasm?url';
import { simd } from 'wasm-feature-detect';
import type { EncodeReply, CodecRequest } from './webp-protocol';
import { optimizeAnimatedWebp } from './animated-webp';

// Each worker owns its WASM instance and processes one message at a time.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<CodecRequest>) => void) | null;
  postMessage(message: EncodeReply, transfer?: Transferable[]): void;
};
let encoder: Promise<unknown> | undefined;
let decoder: Promise<unknown> | undefined;

async function moduleAt(url: string): Promise<WebAssembly.Module> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('无法加载本地 WebP 编解码器');
  return WebAssembly.compile(await response.arrayBuffer());
}

scope.onmessage = async ({ data }) => {
  try {
    if(data.kind==='decode-avif') {
      const {decodeAVIF}=await import('./avif-codec');
      const image=await decodeAVIF(data.buffer);
      const pixels=new Uint8ClampedArray(image.data);
      scope.postMessage({kind:'decoded',pixels,width:image.width,height:image.height},[pixels.buffer]);return;
    }
    if(data.kind==='encode' && data.mime==='image/avif') {
      const {encodeAVIF}=await import('./avif-codec');
      const buffer=await encodeAVIF(data.pixels,data.width,data.height,data.quality);
      scope.postMessage({kind:'encoded',buffer,mime:'image/avif'},[buffer]);return;
    }
    encoder ??= (async () => {
      const module = await moduleAt(await simd() ? simdWasmURL : wasmURL);
      await initWebp(module as unknown as Parameters<typeof initWebp>[0]);
    })().catch(error => { encoder = undefined; throw error; });
    await encoder;
    const encode = (image: ImageData) => encodeWebp(image, {
      quality: data.quality * 100, lossless: data.lossless ? 1 : 0,
      method: 4, exact: data.lossless ? 1 : 0, alpha_quality: 100,
    });
    let buffer: ArrayBuffer;
    if (data.kind === 'optimize-animated-webp') {
      decoder ??= moduleAt(decoderWasmURL)
        .then(module => initWebpDecoder(module as unknown as Parameters<typeof initWebpDecoder>[0]))
        .catch(error => { decoder = undefined; throw error; });
      await decoder;
      buffer = await optimizeAnimatedWebp(data.buffer, data.width, data.height, decodeWebp, encode);
    } else {
      buffer = await encode({ data: data.pixels, width: data.width, height: data.height, colorSpace: 'srgb' });
    }
    scope.postMessage({kind:'encoded',buffer,mime:'image/webp'},[buffer]);
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : 'WebP 编码失败' });
  }
};
