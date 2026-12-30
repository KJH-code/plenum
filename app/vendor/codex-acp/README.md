# codex-acp 2.18.0

Codex 를 ACP 로 이어 주는 공식 어댑터. npm 의존성으로 넣으면 `@openai/codex`(약 417MB)가 딸려 와서, 필요한 한 파일만 넣었다. Codex 본체는 들어 있지 않다(사용자가 설치한 것을 쓴다).

- 받은 곳: https://registry.npmjs.org/@agentclientprotocol/codex-acp/-/codex-acp-2.18.0.tgz (소스 https://github.com/agentclientprotocol/codex-acp)
- `index.js` = 패키지의 `dist/index.js` 그대로(고치지 않는다). sha256 `7ea64affa5f661e208d8a13edc14283d557331ccc0ca0f67daa721d1e787301f`
- `package.json`·`LICENSE` 도 원본 그대로. `THIRD-PARTY.txt` 는 `index.js` 에 묶인 패키지들의 라이선스

올리는 법:
1. `npm pack @agentclientprotocol/codex-acp@<버전>` 으로 받아 `dist/index.js`·`package.json`·`LICENSE` 를 덮어쓴다.
2. `index.js` 의 `// node_modules/…` 주석에 나오는 패키지로 `THIRD-PARTY.txt` 를 다시 만든다.
3. 이 파일의 버전·주소·sha256 과 `app/providers/codex.json` 의 `minVersion`(= `package.json` 의 `minimumCodexVersion`)을 고치고 `app/` 에서 `npm test`.
