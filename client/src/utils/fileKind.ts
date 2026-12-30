const HEIF = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

/** What a picture or a video says of itself in its first bytes; "" for anything else. */
export function kindOf(bytes: Uint8Array): string {
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && text(1, 4) === "PNG") return "image/png";
  if (text(0, 4) === "GIF8") return "image/gif";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "video/webm";
  if (text(4, 8) !== "ftyp") return "";
  const brand = text(8, 12);
  if (HEIF.has(brand)) return "image/heic";
  if (brand === "avif" || brand === "avis") return "image/avif";
  if (brand.startsWith("M4A")) return "audio/mp4";
  return brand === "qt  " ? "video/quicktime" : "video/mp4";
}
