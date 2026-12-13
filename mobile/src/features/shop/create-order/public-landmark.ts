// Local match only. Never put a free-form address, phone or contact into a URL.
const landmarks = new Map([
  ["cho ben thanh", "ben-thanh"],
  ["cho da lat", "da-lat"],
  ["ga sai gon", "sai-gon"],
  ["cau long bien", "long-bien"],
  ["ho hoan kiem", "hoan-kiem"],
]);

export function publicLandmark(address: string) {
  const key = address.trim().toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/ +/g, " ");
  return landmarks.get(key);
}
