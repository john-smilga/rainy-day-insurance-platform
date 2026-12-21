import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { cleanImage, LONGEST_SIDE } from "./clean-image.js";

/** A made-up photo: one colour, a made-up camera, a made-up place, and turned on its side by its EXIF. */
const madeUpPhoto = () =>
  sharp({ create: { width: 40, height: 20, channels: 3, background: "#3366cc" } })
    .jpeg()
    .withExif({ IFD0: { Make: "Made Up Camera", Copyright: "Made up" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "12/1 34/1 56/1" } })
    .withMetadata({ orientation: 6 })
    .toBuffer();

const plain = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#ffffff" } });

describe("cleaning an image", () => {
  it("keeps a made-up photo upright as a WebP, without its metadata", async () => {
    const photo = await madeUpPhoto();
    const before = await sharp(photo).metadata();
    expect([before.orientation, before.exif?.toString("latin1")]).toEqual([6, expect.stringContaining("Made Up Camera")]);

    const cleaned = await cleanImage(photo);
    const after = await sharp(cleaned).metadata();
    expect(after).toMatchObject({ format: "webp", width: 20, height: 40 });
    expect([after.exif, after.xmp, after.iptc, after.orientation]).toEqual([undefined, undefined, undefined, undefined]);
    expect(cleaned.toString("latin1")).not.toMatch(/Made Up Camera|Exif/);
  });

  it("turns a PNG into a WebP", async () => {
    const after = await sharp(await cleanImage(await plain(30, 30).png().toBuffer())).metadata();
    expect(after).toMatchObject({ format: "webp", width: 30, height: 30 });
  });

  it("makes the longest side at most 4,000 pixels", async () => {
    const after = await sharp(await cleanImage(await plain(5_000, 1_000).png().toBuffer())).metadata();
    expect([after.width, after.height]).toEqual([LONGEST_SIDE, 800]);
  });

  it("refuses an image of more than 16 megapixels before decoding it", async () => {
    const bomb = await plain(4_100, 4_000).png({ compressionLevel: 9 }).toBuffer();
    // Small on disk, large in memory: what a decompression bomb is.
    expect(bomb.length).toBeLessThan(200_000);
    await expect(cleanImage(bomb)).rejects.toMatchObject({ name: "ImageRefused", reason: "too_many_pixels" });
  });

  it("refuses a 16-bit image, which needs too much memory to convert", async () => {
    const deep = await plain(100, 100).toColourspace("rgb16").png().toBuffer();
    expect((await sharp(deep).metadata()).depth).toBe("ushort");
    await expect(cleanImage(deep)).rejects.toMatchObject({ name: "ImageRefused", reason: "too_deep" });
  });

  it("refuses bytes that only start like an image", async () => {
    await expect(cleanImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]))).rejects.toMatchObject({ name: "ImageRefused", reason: "unreadable" });
  });
});
