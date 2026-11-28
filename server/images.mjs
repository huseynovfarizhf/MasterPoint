import sharp from 'sharp';

export async function decodeUploadedImage(ctx, image, { maxBytes, maxPixels, size, fit = 'inside' }) {
  const match = typeof image === 'string' && /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
  if (!match || match[2].length > Math.ceil(maxBytes / 3) * 4 || match[2].length % 4 !== 0) {
    ctx.fail(400, 'invalid_image');
  }
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > maxBytes || bytes.toString('base64') !== match[2]) {
    ctx.fail(400, 'invalid_image');
  }
  try {
    const pipeline = sharp(bytes, { failOn: 'warning', limitInputPixels: maxPixels });
    const metadata = await pipeline.metadata();
    if (metadata.format === match[1] && (metadata.pages ?? 1) === 1) {
      return await pipeline.autoOrient().resize({
        width: size,
        height: size,
        fit,
        withoutEnlargement: true,
      }).webp({ quality: 82 }).toBuffer();
    }
  } catch {
    ctx.fail(400, 'invalid_image');
  }
  ctx.fail(400, 'invalid_image');
}

export function sendUploadedImage({ request, response }, bytes) {
  response.writeHead(200, {
    'Content-Type': 'image/webp',
    'Content-Length': bytes.byteLength,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  response.end(request.method === 'HEAD' ? undefined : bytes);
}
