// Gera os ícones a partir do "M" do Gestão (assets/logo-m.svg) no fundo azul-marinho do tema (#262C3B):
//   - site: public/favicon.ico (16/32/48, fundo transparente), apple-touch-icon.png, icon-192.png, icon-512.png;
//   - aplicativos: imagens-fonte em assets/. Depois: npx capacitor-assets generate --ios --android (ícones/splash nativos).
import sharp from "sharp";
import { readFileSync, writeFileSync } from "node:fs";

const BG = "#262C3B";
const m = readFileSync("assets/logo-m.svg");
const logo = (size: number) => sharp(m, { density: 600 }).resize(size, size).png().toBuffer();

async function compose(size: number, logoSize: number, bg: string | null): Promise<Buffer> {
  return sharp({ create: { width: size, height: size, channels: 4, background: bg ?? { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await logo(logoSize), gravity: "center" }])
    .png()
    .toBuffer();
}

/** ICO com imagens PNG dentro (aceito por todos os navegadores atuais). */
function ico(pngs: Array<{ size: number; data: Buffer }>): Buffer {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach((p, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(p.size >= 256 ? 0 : p.size, e); header.writeUInt8(p.size >= 256 ? 0 : p.size, e + 1);
    header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(p.data.length, e + 8); header.writeUInt32LE(offset, e + 12);
    offset += p.data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

// Site
writeFileSync("public/favicon.ico", ico(await Promise.all([16, 32, 48].map(async (s) => ({ size: s, data: await compose(s, s, null) })))));
writeFileSync("public/apple-touch-icon.png", await compose(180, 132, BG));
writeFileSync("public/icon-192.png", await compose(192, 140, BG));
writeFileSync("public/icon-512.png", await compose(512, 330, BG)); // maskable: M dentro da zona segura

// Aplicativos (fontes do capacitor-assets)
writeFileSync("assets/icon-only.png", await compose(1024, 760, BG)); // ícone completo (iOS e Android antigo)
writeFileSync("assets/icon-foreground.png", await compose(1024, 600, null)); // Android adaptativo: só o M (zona segura)
writeFileSync("assets/icon-background.png", await sharp({ create: { width: 1024, height: 1024, channels: 4, background: BG } }).png().toBuffer());
writeFileSync("assets/splash.png", await compose(2732, 700, BG)); // tela de abertura
writeFileSync("assets/splash-dark.png", await compose(2732, 700, BG));
console.log("ícones do site e assets/ prontos");
