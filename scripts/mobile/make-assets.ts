// Gera as imagens-fonte do ícone e da tela de abertura dos aplicativos a partir do "M" do Gestão (assets/logo-m.svg),
// nas cores atuais (fundo #1C1D22, dourado #C49A55). Depois: npx capacitor-assets generate (ícones/splash nativos).
import sharp from "sharp";
import { readFileSync } from "node:fs";

const BG = "#1C1D22";
const m = readFileSync("assets/logo-m.svg");
const logo = (size: number) => sharp(m, { density: 600 }).resize(size, size).png().toBuffer();

async function compose(file: string, size: number, logoSize: number, bg: string | null) {
  const base = sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: bg ?? { r: 0, g: 0, b: 0, alpha: 0 },
    },
  });
  await base
    .composite([{ input: await logo(logoSize), gravity: "center" }])
    .png()
    .toFile(file);
}

await compose("assets/icon-only.png", 1024, 1024, BG); // ícone completo (iOS e Android antigo)
await compose("assets/icon-foreground.png", 1024, 700, null); // Android adaptativo: só o M (zona segura)
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: BG } })
  .png()
  .toFile("assets/icon-background.png");
await compose("assets/splash.png", 2732, 900, BG); // tela de abertura
await compose("assets/splash-dark.png", 2732, 900, BG);
console.log("assets/ prontos");
