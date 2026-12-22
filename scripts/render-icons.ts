// Render every PNG icon from the one source, src/ui/public/favicon.svg:
// the browser favicons, the apple-touch icon, the maskable icon, and the
// hicolor desktop icons under packaging/icons/. Run `bun run icons` after
// editing the SVG. The PNGs are committed, so installing never renders
// anything — this script only runs when the artwork changes.
import { Resvg } from "@resvg/resvg-js";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./paths.ts";

const SOURCE = join(ROOT, "src/ui/public/favicon.svg");
const PUBLIC = join(ROOT, "src/ui/public");
const PACKAGING = join(ROOT, "packaging/icons");

const render = (svg: string, width: number): Buffer =>
  new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();

const svg = readFileSync(SOURCE, "utf8");

// Maskable icons need the artwork inside the centre 80% on a full-bleed
// background, so the mask can crop the rounded corners without eating the
// graph. Embed the favicon as a nested <svg> inset by 20%.
const inner = svg.replace(/<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const maskableSvg =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">` +
  `<rect width="512" height="512" fill="#3b78e7" />` +
  `<svg x="51" y="51" width="410" height="410" viewBox="0 0 512 512">${inner}</svg>` +
  `</svg>`;

mkdirSync(PUBLIC, { recursive: true });
mkdirSync(PACKAGING, { recursive: true });

const browser: [string, number][] = [
  ["favicon-16.png", 16],
  ["favicon-32.png", 32],
  ["favicon-48.png", 48],
  ["favicon-192.png", 192],
  ["favicon-512.png", 512],
  ["apple-touch-icon.png", 180],
];
for (const [name, size] of browser)
  writeFileSync(join(PUBLIC, name), render(svg, size));
writeFileSync(
  join(PUBLIC, "favicon-maskable-512.png"),
  render(maskableSvg, 512),
);

// A multi-resolution .ico from the same renders (16/32/48).
const ico = join(PUBLIC, "favicon.ico");
const { execFileSync } = await import("node:child_process");
try {
  execFileSync("convert", [
    join(PUBLIC, "favicon-16.png"),
    join(PUBLIC, "favicon-32.png"),
    join(PUBLIC, "favicon-48.png"),
    ico,
  ]);
} catch {
  console.warn("convert is missing; favicon.ico was not regenerated.");
}

// Desktop icons for the Arch package and the KDE menu.
for (const size of [16, 32, 48, 64, 128, 256, 512])
  writeFileSync(join(PACKAGING, `git-client-${size}.png`), render(svg, size));
cpSync(SOURCE, join(PACKAGING, "git-client.svg"));

console.log(
  `icons: ${browser.length + 1} browser icons, 7 desktop icons, from favicon.svg`,
);
