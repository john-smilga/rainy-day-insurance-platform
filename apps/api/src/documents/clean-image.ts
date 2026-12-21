import sharp from "sharp";

/** Larger images are refused before they are decoded, so a small file cannot fill the memory (a decompression bomb). */
export const PIXEL_LIMIT = 16_000_000;
export const LONGEST_SIDE = 4_000;

// One image at a time, and nothing kept between them: the container has little memory.
sharp.cache(false);
sharp.concurrency(1);

/** Why an image was not cleaned. */
export class ImageRefused extends Error {
  constructor(readonly reason: "too_many_pixels" | "too_deep" | "unreadable") {
    super(reason);
    this.name = "ImageRefused";
  }
}

/** The pixel count and the bytes per channel, from the header alone, which is read without decoding the image. */
async function headerOf(bytes: Buffer): Promise<{ pixels: number; depth: string }> {
  try {
    const { width, height, depth } = await sharp(bytes, { limitInputPixels: false }).metadata();
    return { pixels: width * height, depth: depth ?? "uchar" };
  } catch {
    throw new ImageRefused("unreadable");
  }
}

/**
 * A JPEG or PNG as a WebP: turned upright by its EXIF orientation, without any of its metadata (such as where it was
 * taken), and with its longest side at most 4,000 pixels.
 */
export async function cleanImage(bytes: Buffer): Promise<Buffer> {
  const { pixels, depth } = await headerOf(bytes);
  if (pixels > PIXEL_LIMIT) throw new ImageRefused("too_many_pixels");
  // 8 bits per channel only: 16-bit images need twice the memory or more, which the small container does not have.
  if (depth !== "uchar") throw new ImageRefused("too_deep");
  try {
    // sharp keeps no metadata unless it is asked to, and checks the pixel limit again while it decodes.
    return await sharp(bytes, { limitInputPixels: PIXEL_LIMIT })
      .autoOrient()
      .resize({ width: LONGEST_SIDE, height: LONGEST_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new ImageRefused("unreadable");
  }
}
