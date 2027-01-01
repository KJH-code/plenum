// icon.svg → icon.png(512) · icon.ico(Windows 가 쓰는 크기들). 그림은 app/ 의 Playwright 로 그린다. 결과를 커밋한다(빌드 때 다시 그리지 않는다)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const here = import.meta.dirname;
const { chromium } = createRequire(path.join(here, '..', '..', 'app', 'package.json'))('playwright');
const svg = fs.readFileSync(path.join(here, 'icon.svg'), 'utf8').replace(/<!--.*?-->\s*/s, '');
const browser = await chromium.launch();
const draw = async (size) => {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  const png = await page.screenshot({ omitBackground: true });
  await page.close();
  return png;
};
fs.writeFileSync(path.join(here, 'icon.png'), await draw(512));

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const pngs = [];
for (const s of SIZES) pngs.push(await draw(s));
await browser.close();
// ICO: 머리 6바이트 + 그림마다 16바이트 + PNG 들
const head = Buffer.alloc(6 + 16 * SIZES.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(SIZES.length, 4);
let at = head.length;
SIZES.forEach((s, i) => {
  const o = 6 + 16 * i;
  head.writeUInt8(s % 256, o); head.writeUInt8(s % 256, o + 1); // 256 은 0 으로 적는다
  head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
  head.writeUInt32LE(pngs[i].length, o + 8); head.writeUInt32LE(at, o + 12);
  at += pngs[i].length;
});
fs.writeFileSync(path.join(here, 'icon.ico'), Buffer.concat([head, ...pngs]));
