# Clepsydra icon

Vessel is the [approved mark](../../docs/design-notes/2026-12-17-compact-desktop/vessel.svg): a reservoir, suspended drop and bowl. Use the unboxed glyph for the header, favicon and inline links. The favicon follows the OS scheme; the header and links use the application's foreground via a mask.

For installed apps use white on #101010. The maskable icon fits the 80% safe circle. The macOS icon uses an 824px tile on a 1024px grid. The extension uses the same opaque field so the mark stays legible on either browser toolbar.

## Regenerating rasters

Run from the repo root with Inkscape 1.4+.

```sh
inkscape design/icon/clepsydra-icon.svg -w 512 -h 512 -o ui/public/pwa-maskable-512.png
inkscape design/icon/clepsydra-icon.svg -w 180 -h 180 -o ui/public/apple-touch-icon.png
cp ui/public/pwa-maskable-512.png ui/public/pwa-512.png
inkscape design/icon/clepsydra-icon.svg -w 192 -h 192 -o ui/public/pwa-192.png
inkscape design/icon/clepsydra-icon.svg -w 128 -h 128 -o extension/src/public/icons/icon-128.png

mkdir -p /tmp/clepsydra.iconset
for s in 16 32 128 256 512; do
  inkscape design/icon/clepsydra-icon-macos.svg -w $s -h $s -o /tmp/clepsydra.iconset/icon_${s}x${s}.png
  inkscape design/icon/clepsydra-icon-macos.svg -w $((s*2)) -h $((s*2)) -o /tmp/clepsydra.iconset/icon_${s}x${s}@2x.png
done
iconutil -c icns /tmp/clepsydra.iconset -o crates/clep/assets/clepsydra.icns
```

`crates/clep/assets/clepsydra.icns` is embedded in the `clep` binary. It becomes the icon of the macOS URL-handler applet (`macos_url_handler.rs`).
