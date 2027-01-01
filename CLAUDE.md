# Plenum

Claude Code 세션 런처. 왼쪽 목록에 모든 프로젝트의 세션을 모으고 오른쪽에서 채팅 세션을 돌리며(홈 화면 없음), 채팅 중인 AI 가 다른 AI 에게 일을 나눠 맡긴다. 설정에서 kit 레포의 워커 정의를 본다. 루트 패키지는 kit 컴파일러이고, 앱은 `app/`, 그것을 Windows 프로그램으로 묶는 껍데기는 `desktop/`에 따로 있다. 공개 레포.

DevVault: Projects/jh-kit

## 스택
- 컴파일러(`compiler/`, `bin/`): Node 18 이상, CommonJS JS. 의존성은 `js-yaml` 하나. kit 레포가 `github:KJH-code/plenum#<태그>`로 가져다 쓴다
- 앱(`app/`): TypeScript + React(Vite) + 로컬 Node 서버(`node:http`). Node 20.19 이상. 별도 package.json — 루트에 앱 의존성을 넣지 않는다(kit 레포 설치에 딸려 간다)
- 데스크톱(`desktop/`): Electron 창 + electron-builder(NSIS). 별도 package.json. 서버와 화면은 `app/` 것을 그대로 쓴다
- 테스트: 컴파일러는 `node --test`(`compiler/run-tests.js`), 앱은 Vitest, 화면은 Playwright
- 새 의존성은 재혁 확인 후

## 구조
- `compiler/compile.js` — `plenum-compile [--kit <dir>] [--out <dir>] [--json]`. 기본 `<cwd>/kit` → `<cwd>/build/claude-code`
- `compiler/pack.js` — `plenum-pack [--kit <dir>] [--variant <이름> | --variant-file <경로>] [--out <file>]`(kit을 메모리에서 컴파일 + 판 적용) 또는 `plenum-pack --build <dir> [--out <file>]`(폴더 그대로). 기본 kit `<cwd>/kit`, 출력 `<cwd>/dist/<name>-<version>.zip`
- `compiler/lib/` — `kit.js`(kit 읽기·모델), `claude-code.js`(타깃 컴파일러·검증), `render.js`(토큰), `prose.js`(산문 경고), `variant.js`(판: 빼기·치환·매니페스트·남은 언급 경고)
- `compiler/test/` — fixture kit(`fixtures/kit`)으로 도는 컴파일러·pack 테스트
- `app/server/` — `node:http` 서버. config(설정·목록), git(감지·레포 받기 `createClones`: 끄기·실패 때 git 을 트리째 끝내고 이번에 만든 폴더만 지운다. 받는 중인 폴더는 `receiving` 으로 로컬 추가도 막는다), projects, kit(워커: 컴파일러의 `loadKit` 재사용), versions(트리 해시), open(폴더·에디터·외부 명령 실행 `commandFor`·`runCommand`), kitedit(워커 머리말·버전 줄 고치기, 미리보기), kitgit(원격 비교·받아오기·우리 커밋 되돌리기), kitsave(저장 job: 검사→빌드→commit→push), install(설치본 반영). 3단계: chat(`claude -p` stream-json·ACP 어댑터 매니저·카드·SSE `chatRoutes`), proc(트리 종료·`chat-pids.json`·맡긴 일의 claude 가 남긴 배경 명령 정리), claudecaps(`--effort` 감지), history(지난 세션·기록, `cwd` 대조), activity(작동 중: 훅 + 채팅 이벤트), serverfile(`server.json` 포트), terminal(터미널로 열기), store(`sessions.json`·`limits.json` 은 Claude 만, `provider-limits.json` 은 그 밖 AI), pathkey, 공용 타입 `chatTypes.ts`, `provider/`(`events.ts` 내부 이벤트 모델, `claude.ts` Claude 드라이버: stream-json 줄 → 내부 이벤트·stdin 답 원문, `acp.ts` ACP 드라이버(Codex 등). 둘 다 chat 이 쓴다, `changes.ts` ACP 승인 카드의 파일 변경(지움·옮김·덮어씀은 디스크까지 보고 가른다), `helper.ts` 채팅 밖 ACP 도우미: 지난 세션 목록·기록·한도, `config.ts` AI 설정 두 단 읽기·승인 선택지 표, `launch.ts` ACP 띄우는 명령·CLI 찾기, `detect.ts` 설치·버전·로그인 감지 `GET /api/providers`·`rememberModels`, `sandbox.ts` Codex 샌드박스 설정을 `CODEX_CONFIG` 로 덮기). key(앱 열쇠). 모듈 연결은 `app.ts` `createHandler`, 켜기·끄기·도는 일 세기는 `start.ts`(브라우저용 `main.ts` 와 `desktop/server.ts` 가 같이 쓴다)
- 설치 단추(`app/server/`) — setup(공식 스크립트로 Claude Code·Codex 깔기, 로그인·git 창 열기, `process.env` 의 PATH 고치기, 깐 뒤 `--version` 으로 켜 보기, 안 된 이유 `failMessage`(PowerShell 이 오류를 접거나 앞에 명령을 붙이지 않게 `wholeErrors` 로 감싸 글과 위치만 쓴다). Windows 만), setupRoutes(`/api/setup`). 화면은 `web/src/Setup.tsx`(첫 화면·설정 › AI 연결)와 규칙 `setupState.ts`. 단추가 있는 곳을 알려 줄지 터미널 명령을 알려 줄지는 `provider/config.ts` `hasSetup`·`loginThen` 한 곳에서 정한다. 만료된 로그인은 상태를 확인하면 준비됨으로 나온다(로그인 파일이 그대로다) → 대화가 거절당한 것(`turnEnd.authLost` → 알림 code `login`)을 보고 단추를 준다(`AiPick.tsx` `LoginLost`). 떠 있는 codex 는 다른 계정으로 바꾼 것을 모르므로 다음 글에서 다시 띄운다(`chat.ts` `restart`: 보내기와 이어하기가 같이 쓰는 규칙)
- `desktop/` — `main.ts`(창·서버 프로세스·열쇠 붙이기·"끌까?"), `server.ts`(utilityProcess 에서 도는 서버), `preload.cjs`(`window.plenumDesktop.pickFolder` 하나), `lib.ts`(Electron 없이 시험하는 순수 함수), `build.mjs`(필요한 것만 `stage/` 에 레포와 같은 폴더 모양으로 모아 `out/` 으로 묶는다), `icon/`, `e2e/installed.ts`(포장된 프로그램을 켜서 끝까지). 설치된 컴퓨터에는 node 가 없다 → node 스크립트는 `provider/launch.ts` `asNode()` 로 Plenum.exe 자신이 돌리고(`provider/asnode.js`), Claude 폴더 훅은 `server/hook/plenum-hook.cmd` 를 PATH 의 이름으로 부른다
- 맡기기(`app/server/`) — workers(맡길 AI 목록 `workers.json`), orchestra(맡긴 일의 시작·기다리기·합치기·되돌리기·다시 켜기, `runs.json`), copies(복사본. git 만 쓰는 모듈, 사용자의 `.git` 은 읽기만), mcp(지휘하는 AI 가 쓰는 도구 `POST /mcp`, 채팅마다 다른 비밀 값), workerRoutes(화면의 단추), 사이의 약속 `orchestraTypes.ts`. 맡은 AI 도 채팅이다(`chat.ts` `start` 의 `internal`, 목록에는 안 나온다)
- `app/providers/<id>.json` — AI 설정 앱 기본(플러그인 스크립트도 `$PLENUM_APP_DIR/providers` 로 읽는다). 사용자는 `<설정 폴더>/providers/<id>.json` 으로 키 단위로 덮는다. `app/vendor/codex-acp/` — Codex 어댑터 원본 한 파일(고치지 않는다, 올리는 법은 그 README)
- `app/web/src/` — React. 화면 틀은 `App.tsx`(왼쪽 목록 + 본문, 모습은 `shell.css`), 주소는 `route.ts`, 목록 데이터는 `live.ts`(폴링)·`sessionList.ts`(묶기·정렬), 프로젝트 ⋯ 메뉴는 `ProjectMenu.tsx`, `drafts.ts`는 쓰던 글을 세션마다 기억(새로고침은 sessionStorage 로 넘긴다). 설정 › kit 워커 편집은 `WorkerEdit.tsx`, 설정 › 맡길 AI 는 `Helpers.tsx`(규칙 `helperform.ts`), 대화 오른쪽 맡긴 일은 `Runs.tsx`(말과 규칙 `runlist.ts`, 모습 `runpanel.css`), 설치본 반영은 `InstallPanel.tsx`. AI 고르기는 `ais.ts`(목록·기억·상태 글·한도) + `AiPick.tsx`(카드·안내). 세션 화면은 `Project.tsx` + `Chat.tsx`·`Cards.tsx`·`SessionSide.tsx`·`Limits.tsx`·`Markdown.tsx`(`mdparse.ts` 파서), 순수 함수 `toolsum.ts`(도구 기록 한 줄)·`follow.ts`(자동 스크롤 판단)·`linediff.ts`(승인 카드의 바뀌는 줄)·`safetext.ts`(승인 카드의 안 보이는 문자 표시)·`changes.ts`(승인 카드의 파일 변경 문구)·`longtext.ts`(긴 글 나눠 그리기)·`lookup.ts`(지난 세션의 AI 찾기), `unsent.ts`는 못 보낸 글을 입력창으로 되돌린다, 모습은 `talk.css`(새 클래스 접두어 `c-`). `api.ts` `call()`이 서버 꺼짐(`ServerDownError`)을 공통 처리. `theme.css` 색 토큰 접두어 `--bg-*`·`--fg-*`·`--line-*`·`--ai-*`(대비 테스트가 모든 쌍을 잰다)·`--sep-*`(장식용 구분선, 안 잰다), 해시 라우팅
- `app/test/` — Vitest, `contract.test.ts`(녹화 재생 = golden 완전 일치, decode 요약 = expect, unknown 수는 래칫) + `contract/replay.ts`(재생기). `app/test/fixtures/` — `providers/claude/<버전>/`(진짜 claude 녹화 jsonl·`*.golden.json`·`*.expect.json`·meta.json. 2.1.323 = 01~06, 2.1.248 = 07 폴더 훅 — 훅 폴더 장면은 `tools/probe/scenes/<장면>.json` 답 규칙으로 재생)·세션 기록(history), 가짜 claude stream 모드 `fakeclaudeStream.ts`. `app/e2e/screens.ts` — Playwright 스크린샷, `e2e/readme.ts` — README 그림(`docs/images/`, 가짜 데이터), `e2e/all.ts` — `npm run e2e` 실행기(setup → flows → chat → cards → codex → runsfix → workers → key), `e2e/chat.ts` — 채팅 흐름, `e2e/codex.ts` — Codex 흐름(가짜 에이전트. `E2E_SLOW=<ms>`로 화면 갱신을 늦춰 느린 CI를 흉내 낸다), `e2e/cards.ts` — 승인 카드 흐름, `e2e/codexreal.ts` — 진짜 codex-acp + 가짜 모델 서버, `e2e/orchreal.ts` — 진짜 Claude Code·Codex 로 맡기기 → 합치기(가짜 모델), `e2e/sandboxreal.mjs` — Codex 샌드박스가 폴더 밖을 막는지, `e2e/runsfix.ts` — 맡길 AI·맡긴 일 화면(가짜 서버), `e2e/workers.ts` — 등록부터 합치기·되돌리기·다시 켜기까지(진짜 서버, 가짜 AI), `e2e/key.ts` — 앱 열쇠, `e2e/enter.mjs` — 진짜 서버에 열쇠로 들어가기. 매니저의 ACP 테스트는 `acpchat.test.ts`(가짜 에이전트 `fakeacp.ts`)

## 명령
- 컴파일러 테스트: `npm test` (루트)
- 앱 (`app/`에서): `npm ci`(postinstall이 루트도 설치) → `npm start`(웹 빌드 + 서버 127.0.0.1:4317, 사용 중이면 다음 빈 포트) · 개발은 `npm run serve` + `npm run dev`
- 앱 테스트: `npm test`(Vitest), `npm run typecheck`. 워커 대조 테스트는 옆 폴더 `../jh-kit`(또는 `PLENUM_TEST_KIT_REPO`)이 있어야 돈다. 없으면 건너뛴다고 표시된다
- 화면: `npm run screens -- <kit 레포> <출력 폴더>` (Playwright, 다크) · 브라우저 흐름: `npm run e2e [-- <kit 레포>]`
- 진짜 Codex 흐름: `CODEX_PATH=<codex 실행 파일> npm run e2e:codex` (가짜 모델 서버, 로그인·OpenAI 요청 없음)
- 맡기기 진짜 흐름: `CLAUDE_PATH=<claude 실행 파일> CODEX_PATH=<codex 실행 파일> npm run e2e:orch` (모델만 가짜, 사용자 설정은 안 읽는다). 샌드박스: `CODEX_PATH=… npm run e2e:sandbox [-- --all]`. 둘 다 홈 아래에 임시 프로젝트를 만든다(임시 폴더는 Codex 가 원래 쓸 수 있는 곳이라 검사가 안 된다)
- 데스크톱(`desktop/`에서): `npm ci` → `npm run pack`(이 OS 의 폴더만) → `CODEX_PATH=<codex> npm run e2e`(화면 없는 Linux 는 `xvfb-run -a` 를 앞에). 설치 파일은 `npm run dist` — NSIS 가 Windows(또는 wine)를 써서 클라우드 세션에서는 CI 로만 만든다. 창만 띄우기 `npm start`
- CI: `.github/workflows/test.yml` (ubuntu·windows, 한글 임시 폴더, 새 클론 연기 테스트. `desktop` 작업은 Windows 에서 설치 파일을 만들어 깔고, 첫 화면의 단추로 진짜 Codex·Claude Code 를 깔고, 파일을 고치고, 지운다. 화면 그림은 artifact `desktop-shots`. 손으로 켜면서 `draft` 를 고르면 `draft` 작업이 깔아 본 설치 파일을 비공개 초안 Release 에 올린다. 설치 파일을 artifact 로 올리지 않는다 — 공개 레포라 누구나 받는다)
- 설정 파일: `%APPDATA%\plenum\config.json` (그 밖 `~/.config/plenum`, 테스트는 `PLENUM_CONFIG_DIR`). 설치본은 `~/.claude/plugins/installed_plugins.json`(`CLAUDE_CONFIG_DIR`)

## 규칙
- codex 는 한 세션을 한 프로세스만 연다. `session/close` 로는 안 놓고 프로세스가 끝나야 놓는다 → 기록을 읽는 프로세스는 그때마다 띄우고 끈다(`provider/helper.ts`)
- 일부러 망가뜨려 보는 검증(수정을 끄고 테스트가 실패하는지 보기 등)은 로컬 임시 브랜치 `claude/verify-<무엇>-<YYYYMMDD>`에서만 하고 push 하지 않는다. 확인이 끝나면 로컬에서 지운다. 작업 브랜치·main 에는 검증 커밋을 올리지 않는다(노트북이 중간 상태를 받는다, 2026-11-21 재혁 결정 · 2026-11-23 원격에 올리지 않기로 바꿈)
- 생성물은 결정적이어야 한다 (날짜·시각·정렬 안 된 순회 금지)
- 머리말은 YAML로 다시 직렬화하지 않는다 (원문 줄 유지)
- 컴파일러를 바꾸면 jh-kit 레포에서 `plenum-compile` 결과가 커밋된 `build/`와 같은지(또는 의도한 차이만 있는지) 확인한다. 태그를 올려야 kit 레포에 반영된다
- 경로·명령 인자는 셸 없이 `execFile`에 배열로 넘긴다 (Windows 한글 사용자 이름 홈, 예: `C:\Users\홍길동`)
- 색은 `theme.css` `:root` 토큰에만 쓴다. 글자(`--fg-*`) 4.5:1, 버튼·입력칸·체크·포커스 테두리(`--line-*`)와 AI 색(`--ai-*`) 3:1 (contrast 테스트). 장식용 구분선은 `--sep-*`로 쓰고 재지 않는다(버튼·입력칸에는 금지). 글자 크기는 `--fs-*`, 모서리는 `--r-*`만. 모르는 값은 지어내지 않고 `없음`·`모름`이라고 쓴다
- 로컬 서버: 127.0.0.1에만, 바꾸는 요청은 `X-Plenum: 1` 헤더 필수, Host 검사, CORS 허용 헤더는 보내지 않는다. `/api/*` 는 앱 열쇠 둘(쿠키 + 헤더 `X-Plenum-Page`)이 다 있어야 한다(`server/key.ts`. 훅의 `POST /api/hook` 만 예외). 열쇠는 서버가 찍는 주소에만 있고 디스크에는 해시만 둔다. 환경 변수·명령줄·자식 프로세스로 넘기지 않는다
- 데스크톱의 열쇠는 메인 프로세스 메모리에만 있다. 우리 창에서 우리 서버로 가는 요청에 `webRequest` 로 붙인다. 화면·디스크·기록·자식 프로세스에 주지 않는다
- `ELECTRON_RUN_AS_NODE` 는 그 명령의 env 에만 넣는다. 물려주면 AI 가 실행하는 다른 Electron 앱(code 등)이 창 없이 node 로 켜진다
- Claude Code·Codex 본체와 두 회사의 로고를 설치 파일에 넣지 않는다. 로그인 화면을 만들거나 로그인 창의 글을 읽지 않는다(Anthropic 약관)
- 사용자가 넣는 경로는 절대 경로만(`server/paths.ts`). 상대 경로는 서버 cwd 기준이 돼서 엉뚱한 곳이 된다
- 개발 의존성은 lock 파일(npm 11로 생성)로 고정. npm 10에서 lock 없이 `npm install` 하면 vitest 4에서 멈춘다
- 커밋 메시지는 한국어. 커밋 본문에 모델 이름을 넣지 않는다. 예외: 끝의 `Co-Authored-By: Claude …` 트레일러
- 커밋 작성자: author = `KJH-code <248580898+KJH-code@users.noreply.github.com>`, committer = `Claude <noreply@anthropic.com>` (클라우드 세션 SSH 서명이 Verified로 뜬다). `--reset-author`는 쓰지 않는다(프로필 기여에서 빠진다)
- 이메일 검사: push 할 때 `.githooks/pre-push`가 범위 커밋의 author·committer 이메일을 noreply 목록과 대조한다. 클론마다 한 번 `git config core.hooksPath .githooks`. 클라우드 세션은 환경 변수 `GIT_AUTHOR_EMAIL`·`GIT_COMMITTER_EMAIL`이 개인 이메일이라 git config 보다 우선한다 — 커밋마다 덮어쓴다. CI `emails` 작업도 같은 검사
