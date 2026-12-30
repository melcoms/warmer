/** Makes the address new each time, so that no reply comes from a cache. */
export function bust(url: string): string {
  return url + (url.includes("?") ? "&" : "?") + "r=" + Math.random().toString(36).slice(2);
}
