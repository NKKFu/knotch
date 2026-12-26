import { execFile } from 'node:child_process'

/** Electron gives a blank icon for apps on recent versions of macOS, so the system draws it. Without its transparent margin. */
const SCRIPT = `ObjC.import('AppKit');
function run([path]) {
  const icon = $.NSWorkspace.sharedWorkspace.iconForFile(path), size = 96, full = size * 1024 / 824, m = (full - size) / 2;
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, size, size, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
  const c = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep); c.imageInterpolation = 3;
  $.NSGraphicsContext.setCurrentContext(c);
  icon.drawInRectFromRectOperationFraction($.NSMakeRect(-m, -m, full, full), $.NSZeroRect, 2, 1);
  return ObjC.unwrap(rep.representationUsingTypeProperties(4, $()).base64EncodedStringWithOptions(0));
}`
const drawn = new Map<string, Promise<string | undefined>>()
export function appIcon(path: string): Promise<string | undefined> {
  let icon = drawn.get(path)
  if (!icon) drawn.set(path, icon = new Promise(done => execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT, path], { timeout: 8000, maxBuffer: 1 << 20 }, (error, out) => {
    const data = error ? '' : out.trim()
    if (!data) drawn.delete(path)
    done(data ? `data:image/png;base64,${data}` : undefined)
  })))
  return icon
}
