import type { PlaywrightChromiumModule } from "@zcode/adapters/browser";

export async function loadCliPlaywrightChromium(): Promise<PlaywrightChromiumModule> {
  throw new Error("Headless browser runtime is not bundled in slim-zcode.");
}
