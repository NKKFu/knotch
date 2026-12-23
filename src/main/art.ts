import { execFile } from 'node:child_process'
import type { Art } from '@shared/types'

/**
 * Icons read from this Mac while running, each tool's icon from its installed app,
 * and the system symbols. Other systems get the bundled ones.
 * `KNOTCH_PLAIN=1` shows those on a Mac, for development.
 */
const SCRIPT = `ObjC.import('AppKit');
const png = (w, h, draw) => {
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, w, h, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
  $.NSGraphicsContext.saveGraphicsState;
  const c = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep); c.imageInterpolation = 3;
  $.NSGraphicsContext.setCurrentContext(c); draw(); $.NSGraphicsContext.restoreGraphicsState;
  return 'data:image/png;base64,' + ObjC.unwrap(rep.representationUsingTypeProperties(4, $()).base64EncodedStringWithOptions(0));
};
const out = { apps: {}, symbols: {} };
const apps = { claude: ['com.anthropic.claudefordesktop'], codex: ['com.openai.codex'], antigravity: ['com.google.antigravity', 'com.google.antigravity-ide'], opencode: ['ai.opencode.desktop'], cursor: ['com.todesktop.230313mzl4w4u92'] };
for (const k in apps) {
  const url = apps[k].map(id => $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(id)).find(u => !u.isNil());
  if (!url) continue;
  const path = ObjC.unwrap(url.path);
  // The OpenAI app uses the ChatGPT icon and keeps the Codex one separately.
  let icon = k === 'codex' ? $.NSImage.alloc.initWithContentsOfFile(path + '/Contents/Resources/icon-codex-dark-color.png') : $();
  if (icon.isNil()) icon = $.NSWorkspace.sharedWorkspace.iconForFile(path);
  // Trims the standard transparent margin of macOS icons (100 of 1024 points per side).
  const full = 128 * 1024 / 824, m = (full - 128) / 2;
  out.apps[k] = png(128, 128, () => icon.drawInRectFromRectOperationFraction($.NSMakeRect(-m, -m, full, full), $.NSZeroRect, 2, 1));
}
const symbols = { agents: ['sparkles', .3], sparkles: ['sparkles', 0], history: ['clock.arrow.circlepath', 0], gear: ['gearshape.fill', .3], refresh: ['arrow.clockwise', .3],
  close: ['xmark', .3], open: ['arrow.up.forward', .4], check: ['checkmark', .4], hand: ['hand.raised.fill', .4], alert: ['exclamationmark', .4], next: ['chevron.right', .4], link: ['link', .4] };
for (const k in symbols) {
  let i = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(symbols[k][0], $());
  if (i.isNil()) continue;
  i = i.imageWithSymbolConfiguration($.NSImageSymbolConfiguration.configurationWithPointSizeWeight(20, symbols[k][1]));
  const w = Math.ceil(i.size.width * 3), h = Math.ceil(i.size.height * 3);
  out.symbols[k] = { width: w / 60, height: h / 60, image: png(w, h, () => i.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, w, h), $.NSZeroRect, 2, 1)) };
}
JSON.stringify(out)`

export const NO_ART: Art = { apps: {}, symbols: {} }

export function readArt(): Promise<Art> {
  if (process.platform !== 'darwin' || process.env['KNOTCH_PLAIN']) return Promise.resolve(NO_ART)
  return new Promise(resolve => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT], { timeout: 8000, maxBuffer: 8_000_000 }, (error, stdout) => {
      try { resolve(error ? NO_ART : JSON.parse(stdout) as Art) } catch { resolve(NO_ART) }
    })
  })
}
