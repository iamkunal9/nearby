import type { DeviceType } from "./protocol";

export const MAX_DEVICE_NAME_LENGTH = 40;

const DEVICE_NAME_KEY = "p2p-device-name";

const ADJECTIVES = [
  "Swift", "Quiet", "Amber", "Cosmic", "Nimble", "Velvet", "Copper", "Misty", "Sunny", "Clever",
  "Gentle", "Bold", "Frosty", "Golden", "Lucky", "Merry", "Rustic", "Silver", "Tidy", "Witty",
  "Breezy", "Coral", "Dusty", "Jolly", "Mellow", "Plucky", "Polar", "Royal", "Scarlet", "Woolly",
];
const NOUNS = [
  "Falcon", "Otter", "Comet", "Maple", "Lynx", "Badger", "Heron", "Willow", "Panda", "Puffin",
  "Cedar", "Dolphin", "Ember", "Fox", "Gecko", "Harbor", "Ibis", "Juniper", "Koala", "Lantern",
  "Marmot", "Nebula", "Orchid", "Pebble", "Quail", "Raven", "Sparrow", "Tulip", "Walrus", "Yak",
];

// Storage throws when cookies are blocked or in some private windows. The app
// works fine without it, so preferences just stop being remembered.
export function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSetting(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; see above.
  }
}

export function randomDeviceName(): string {
  const pick = (words: string[]) => words[Math.floor(Math.random() * words.length)];
  return `${pick(ADJECTIVES)} ${pick(NOUNS)}`;
}

export function cleanDeviceName(value: string): string {
  return value
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim()
    .slice(0, MAX_DEVICE_NAME_LENGTH)
    // The cut can land inside an emoji; a lone surrogate breaks encodeURIComponent.
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();
}

export function initialDeviceName(): string {
  return cleanDeviceName(readSetting(DEVICE_NAME_KEY) ?? "") || randomDeviceName();
}

export function rememberDeviceName(name: string): void {
  writeSetting(DEVICE_NAME_KEY, name);
}

export function detectDeviceType(nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator): DeviceType {
  const ua = nav.userAgent;
  // iPadOS reports itself as a Mac; no Mac has a touch screen.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1)) return "tablet";
  if (/iPhone|iPod/.test(ua)) return "phone";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "phone" : "tablet";
  return "desktop";
}

export const DEVICE_LABELS: Record<DeviceType, string> = {
  phone: "Phone",
  tablet: "Tablet",
  desktop: "Computer",
};
