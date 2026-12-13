export function searchKey(text: string) {
  return text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replaceAll("ı", "i").trim();
}
