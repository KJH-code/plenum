# Plenum

Claude와 Codex를 한 창에서 쓰고, 한 AI가 다른 AI에게 일을 나눠 맡기는 Windows 프로그램. 흡기 플레넘처럼 모았다가 나눠 보낸다.

![대화 화면: 왼쪽에 프로젝트별 세션 목록, 오른쪽에 대화와 승인 카드](docs/images/chat.png)

- **AI와 이야기하면서 파일을 고친다.** AI가 파일을 고치거나 명령을 실행하기 전에 무엇을 하는지 보이고 묻는다
- **다른 AI에게 일을 맡긴다.** Claude와 이야기하면서 코드는 Codex에게 시킨다. 맡은 AI는 복사본에서 일하고, 네가 `합치기`를 눌러야 네 파일이 바뀐다
- **여러 프로젝트의 대화를 한 목록에서 본다.** 확인이 필요한 것과 일하는 중인 것이 위에 온다

## 설치 (Windows)

Node, git, 명령어를 몰라도 된다. 필요한 것은 ChatGPT 계정이나 Claude 유료 구독 가운데 하나다.

1. `Plenum-Setup-<버전>.exe`를 실행한다. 관리자 권한은 필요 없다. 끝나면 Plenum이 저절로 켜진다 (설치 파일은 아직 공개하지 않았다. 지금은 [개발](#개발)에 적힌 대로 직접 만든다)
2. `AI 연결하기`에서 쓰려는 AI의 `설치`를 누른다. 몇 분 걸릴 수 있다. 만든 회사의 설치 프로그램을 그대로 받아서 깐다
3. `로그인`을 누르면 새 창이 열린다. 거기에서 로그인하고 Plenum으로 돌아온다
4. `폴더 고르기`로 AI가 일할 폴더를 고르고, 할 일을 적는다

![처음 켠 화면: AI 연결하기와 폴더 고르기](docs/images/start.png)

- **로그인 정보는 Plenum이 보지 않는다.** 로그인은 새로 열린 창에서 Claude Code와 Codex가 직접 한다. Plenum은 로그인됐는지만 묻는다
- 지우려면 Windows 설정 › 앱에서 Plenum을 제거한다. 설정과 맡긴 일의 기록(`%APPDATA%\plenum`)은 남는다. Claude Code와 Codex도 따로 남는다
- 새 버전이 나와도 저절로 바뀌지 않는다. 새 설치 파일을 받아 다시 실행한다
- Claude Code와 Codex는 각각 Anthropic과 OpenAI의 프로그램이다. Plenum은 두 회사와 관계없는 개인 프로젝트이고, 두 프로그램을 설치 파일에 넣지 않는다. 각 회사의 약관은 각자 확인한다

### 경고가 뜨거나 안 켜지면

Plenum에는 돈을 내고 사는 서명이 없다. 그래서 Windows가 처음 보는 프로그램이라고 알린다.

- **`Windows의 PC 보호` 파란 창**: `추가 정보`를 누르면 `실행` 단추가 나온다. 이 레포에서 받은 파일일 때만 누른다
- **스마트 앱 컨트롤이 켜져 있으면 실행되지 않는다.** Windows 11의 보호 기능이고, [프로그램 하나만 허용하는 방법이 없다](https://support.microsoft.com/en-us/windows/smart-app-control-frequently-asked-questions-285ea03d-fa88-4d56-882e-6698afdb7003). Windows 보안 › 앱 및 브라우저 컨트롤에서 켜져 있는지 볼 수 있다. 끄면 컴퓨터 전체의 보호가 약해지므로, Plenum 하나 때문에 끄는 것은 권하지 않는다
- 학교나 회사 컴퓨터는 관리자가 막아 두었을 수 있다

## 화면

| 새 세션 | 답 |
| --- | --- |
| ![새 세션 화면: 누구한테 맡길지(Claude·Codex) 고르고 할 일을 적는다](docs/images/new.png) | ![답 화면: 표와 코드 칸](docs/images/answer.png) |

| Codex 대화 |
| --- |
| ![Codex 대화 화면: 파일을 고치기 전에 바뀌는 내용을 보이고 묻는 카드](docs/images/codex.png) |

| 다른 AI에게 맡긴 일 |
| --- |
| ![맡긴 일 화면: 오른쪽에 맡긴 일 두 개. 하나는 끝나서 합칠지 묻고 하나는 작업 중이다](docs/images/runs.png) |

- **AI 고르기**: 새 세션에서 Claude와 Codex 중에 고른다. 카드에 준비됐는지와 한도가 나오고, 안 깔렸거나 로그인이 필요하면 무엇을 하면 되는지 나온다. 고른 AI와 모델·노력도는 기억한다
- **도구 기록**은 `파일 2개 읽음 · 명령 1개 실행 · 9초`처럼 한 줄이다. 누르면 이름·입력·결과가 나온다
- **승인 카드**는 무엇을 허용하는지 명령·경로를 그대로 보인다. 허용, 이 세션 동안 허용, 거부(이유를 적을 수 있다). 답하면 한 줄로 줄어든다
- **입력창** 아래 줄에서 모델·노력도를 고른다. 채팅이 살아 있는 동안에는 바꿀 수 없어서 지금 모델만 보인다. Enter로 보내고 Shift+Enter로 줄을 바꾼다
- 위를 읽는 중이면 새 글이 와도 화면이 움직이지 않는다. `아래로`를 누르면 맨 아래로 간다

그림은 지어낸 데이터다. 다시 찍기: `app/`에서 `npx vite build && npx tsx e2e/readme.ts`

## Codex 쓰기

새 세션에서 Codex를 고르고 할 일을 적는다. 설치와 로그인은 첫 화면이나 설정 › AI 연결의 단추로 한다. 로그인하고 돌아왔는데 `로그인 필요`가 남아 있으면 `다시 확인`을 누른다. Codex는 0.166.0 이상이어야 한다.

직접 하려면 [설치 안내](https://developers.openai.com/codex/cli)대로 깔고 PowerShell에서 `codex login`을 한다. macOS와 Linux는 이 방법으로만 된다.

- **고치기 전에 늘 묻는다.** Codex를 혼자 쓰면 프로젝트 안의 파일은 안 묻고 고치는데, Plenum은 채팅을 열 때마다 승인 방식을 `read-only`로 정한다. Codex 설정(`config.toml`)에 적힌 값보다 먼저다. 지금 방식은 대화 화면 위에 `고치기 전에 물어봄`처럼 나온다
- 바꾸려면 `<설정 폴더>/providers/codex.json`(Windows는 `%APPDATA%\plenum\providers\codex.json`)에 `{ "schema": 1, "id": "codex", "permissionMode": "agent" }`를 적는다. `agent`는 프로젝트 안의 파일을 안 묻고 고치고, 프로젝트 밖 일은 AI가 대신 심사한다. `agent-full-access`는 모두 안 묻고 실행한다
- 파일 카드는 무엇을 하는지 묻는다: 지움·새로 만듦·덮어씀·옮김·고침. 이미 있는 내용이 없어지면 경고하고, 무엇이 바뀌는지 받지 못한 파일(아주 큰 파일)은 그렇다고 말한다
- AI에게 못 보낸 글(시작 실패, 답하는 중에 보냈는데 AI가 먼저 끝남)은 입력창으로 돌아온다. 다른 화면에 있었어도 그 세션이나 새 세션의 입력창에 들어간다
- 거부하면 그 명령만이 아니라 Codex의 이번 작업도 멈춘다. 적은 이유는 다음 글과 함께 간다
- Codex 세션에는 터미널로 열기와 `/jh-kit:start` 단추가 없다
- 모델만 가짜로 두고 진짜 Codex를 CI의 ubuntu·windows에서 돌린다(대화, 허용·거부, 한글 이름 파일 고치기, 중단, 이어하기, 끝난 뒤 남는 프로세스 0). **진짜 ChatGPT 계정으로는 아직 안 돌려 봤다**
- **Windows에서는 파일을 읽을 때도 묻는다.** 안 묻게 하려면 Codex의 샌드박스를 켜야 하는데, 그러면 PowerShell이 한글을 깨뜨려서 AI에게 준다. 깨진 글을 보고 고치면 파일이 망가진다. `config.toml`에 `windows.sandbox`를 스스로 적었으면 Plenum은 건드리지 않는다

## 다른 AI에게 맡기기

Claude와 이야기하면서 코드는 Codex에게 시킬 수 있다. 반대도 된다. 맡은 AI는 **네 폴더의 복사본**에서 일하고, 네가 `합치기`를 눌러야 네 파일이 바뀐다.

**1. AI를 등록한다 (처음 한 번).** 설정 › 맡길 AI › `AI 추가`. 칸은 다 채워져 있으니 이름만 `코덱스`로 바꾸고 `시험하고 추가`를 누른다. 짧은 질문을 하나 보내서 정말 되는지 본다(사용량을 아주 조금 쓴다).

![맡길 AI 등록 화면: AI, 이름, 모델, 하는 일, 권한을 고른다](docs/images/hire.png)

**2. 대화창에서 맡기라고 말한다.** 등록하기 전에 연 대화에서도 된다. 등록한 뒤에 보내는 글부터 맡길 수 있다(그때 AI를 한 번 다시 켠다). 그 대화에서 AI가 켜 둔 명령이 뒤에서 돌고 있으면 끄지 않고 기다린다. 명령을 끝내고 다시 보내거나 새 세션을 연다.

> 점수판을 만들고, 설명서도 써줘. 코덱스한테 나눠서 맡겨

**3. 오른쪽 `맡긴 일`을 본다.** 누가 무엇을 하는 중인지 나온다. `확인 필요`가 보이면 카드에 답한다. 멈추려면 `중단`. 창이 좁으면 입력창 위의 한 줄을 눌러서 연다.

**4. 합친다.** 일이 끝나면 `네 폴더에 합칠까?` 카드에 바뀌는 내용이 나온다. `합치기`를 누르면 그때 네 폴더가 바뀐다. 마음에 안 들면 `되돌리기`를 누른다.

알아 둘 것:

- 동시에 세 개까지 돌고, 하나는 30분까지다. 대화를 끝내거나 Plenum을 끄면 맡긴 일도 멈춘다. 그때까지 바꾼 것은 남아 있어서 나중에 합칠 수 있다. 그 대화를 이어서 하면 AI가 못 받은 결과도 그때 받는다
- 권한은 등록할 때 고른다. `읽기만`은 파일을 못 바꾼다. `이 폴더에 바로 쓰기`는 복사본 없이 네 파일을 바로, 묻지 않고 고친다
- git을 몰라도 된다. 폴더가 git이 아니어도 복사본을 만든다. git이 안 깔려 있으면 바로 쓰게 할지 묻는다. 네 git 기록에는 아무것도 남기지 않는다

한계:

- **Claude에게 맡긴 일에는 샌드박스가 없다.** 복사본 밖을 건드리려고 하면 묻지만, 네 Claude 설정에 `Bash`를 모두 허용해 두었으면 안 묻고 할 수 있다. Codex는 샌드박스가 인터넷과 복사본 밖에 쓰는 명령을 막고, 밖의 파일을 고치려면 묻는다
- 네 Codex 설정에 적어 둔 MCP 서버는 맡은 Codex에도 붙는다. 그 서버가 하는 일은 샌드박스가 막지 못한다
- 맡은 Claude가 `명령 &`처럼 뒤로 돌려 둔 프로그램은 일이 끝나도 남을 수 있다. Claude Code의 배경 실행 기능으로 띄운 것은 일이 끝날 때 같이 끈다
- 두 일이 같은 파일을 고치면 먼저 합친 것만 들어가고 두 번째는 안 합쳐진다. 네 폴더는 그대로고 두 번째 것도 안 없어진다. 대화창에 "안 맞는 파일을 맞춰서 합쳐 줘"라고 쓴다. 네가 직접 맞췄으면 `다 맞췄다`를 누른다
- **`.gitignore`에 없는 비밀 파일(예: `.env`)도 복사본에 들어가서 맡은 AI가 읽을 수 있다.** 비밀 파일은 `.gitignore`에 적는다
- 복사본에는 `node_modules`처럼 설치한 것과 옛 git 기록이 없다. 그래서 맡은 AI가 테스트를 못 돌릴 때가 있다
- 디스크: 맡길 때마다 폴더 크기만큼(`.gitignore`에 적힌 것과 `node_modules`는 빼고) 복사하고, 비슷한 크기를 프로젝트마다 한 번 더 쓴다. 20,000개 파일이나 1GB를 넘으면 시작하지 않는다. 복사본 폴더는 일이 끝나면 지운다. 합치지 않은 파일이 복사본에만 남았으면 `지우기`를 누를 때까지 둔다. 합친 일의 기록과 되돌리기 자료는 30일·200개까지 두고 Plenum을 켤 때 지운다. **안 합친 변경은 `지우기`를 누를 때까지 안 지운다.** 자리는 `<설정 폴더>`의 `copies`·`git`·`runs`다
- 모델만 가짜로 두고 진짜 Claude Code와 진짜 Codex를 CI의 ubuntu·windows에서 돌린다(둘을 겹쳐 돌리기, 합치기, 되돌리기, 도중에 끄기). 진짜 모델이 일을 얼마나 잘 나누는지는 이 검사로 알 수 없다

## 브라우저로 쓰기 (macOS·Linux·개발, Node 20.19 이상)

설치 파일은 Windows만 있다. 그 밖에서는 레포를 받아서 켜고 브라우저로 연다. 새 클론에서 이대로 하면 된다. `app/`의 `npm ci`가 루트(컴파일러) 의존성까지 같이 설치한다(postinstall).

Windows PowerShell — `npm`이 "스크립트를 실행할 수 없으므로"로 막히면 `npm.cmd`로 부른다:

```powershell
node -v
git clone https://github.com/KJH-code/plenum
cd plenum\app
npm.cmd ci
npm.cmd start
```

macOS·Linux:

```bash
git clone https://github.com/KJH-code/plenum && cd plenum/app && npm ci && npm start
```

터미널에 `Plenum: http://127.0.0.1:4317/?k=…` 줄이 나온다. **처음 한 번은 `?k=`까지 붙은 그 주소를 통째로 연다.** 그 주소는 처음 연 뒤 10분만 통한다. 그 브라우저는 다음부터 `http://127.0.0.1:4317`만 열어도 된다(4317이 사용 중이면 다음 빈 포트로 켜진다. 그때도 찍힌 주소를 연다). `이 브라우저는 아직 연결되지 않았다`가 나오면 찍힌 주소를 다시 연다. 10분이 지났으면 Plenum을 껐다 켜서 새로 찍힌 주소를 연다.

- `?k=` 뒤는 이 서버의 열쇠다. AI가 돌리는 명령이 Plenum에 몰래 말을 걸어 승인 카드를 스스로 허용하지 못하게 막는다. 다른 사람이나 AI에게 붙여 넣지 않는다
- Plenum은 디스크에 열쇠의 해시만 최근 10개 남긴다(`<설정 폴더>/keys.json`). 이 파일을 지우고 다시 켜면 모든 브라우저가 새 주소로 한 번 들어와야 한다

- `npm install` 대신 `npm ci`를 쓴다. lock 파일 그대로 설치한다(npm 10에서 lock 파일 없이 `npm install` 하면 vitest 4 의존성 계산 중 `Cannot read properties of null (reading 'edgesOut')`로 멈춘다)
- 외부 에디터 기본 명령은 `code`(VS Code). 설정 › 일반에서 바꾼다. 실패하면 종료 코드와 메시지를 보여 준다

## kit 컴파일러와 워커 편집

사람이 고치는 원본 `kit/`(중립 형식)을 Claude Code 플러그인 `build/claude-code/`로 만든다. 워커 하나의 모델을 바꾸면 고치는 파일은 하나다. kit 레포가 없으면 이 절은 필요 없다.

처음에는 설정에 kit이 안 보인다. 설정 › 일반 맨 아래의 `개발자용`을 펼쳐 `kit 레포 연결`을 누르고, kit 레포를 clone한 폴더의 **전체 경로**(예: `C:\Users\<이름>\Documents\GitHub\jh-kit`)를 넣는다. 그러면 설정에 `kit`과 `kit 워커`, 위쪽에 버전 비교가 생긴다.

설정 › kit 워커에서 모델과 노력도를 바꾸면 빌드·commit·push까지 하고, 설정 화면 위쪽에서 설치본에 반영한다.

### 컴파일러 쓰기

kit 레포의 `package.json`:

```json
{
  "scripts": { "build": "plenum-compile", "pack": "plenum-pack" },
  "dependencies": { "plenum": "github:KJH-code/plenum#v0.1.0" }
}
```

```bash
npm run build
```

### providers.yaml

`kit/providers.yaml`은 참조(3단)만 담는다. 항목 칸은 `id`(필수, `^[a-z0-9-]+$`, 중복 금지)와 `used_by`(선택, 그 프로바이더를 외부 실행기로 부르는 워커 이름 목록)뿐이다. 실행 방법(`headless` 같은 명령 칸)은 Plenum 프로바이더 설정(1·2단)에 두며, kit에 있으면 빌드 ERROR다. 워커 머리말 `provider`는 그 워커 자체를 돌리는 실행기로, 여기 `id` 중 하나여야 한다. 빌드는 하네스 출력 루트에 `providers.json`(`{ providers: [{id, used_by?}], schema: 1 }`, id·used_by 정렬, 빈 `used_by`는 생략)을 만든다. 판에서 빼려면 `exclude.files: [providers.json]`.

```yaml
providers:
  - id: claude
  - id: codex
    used_by: [w-external]
```

### 판(variant)

판은 한 하네스(지금은 `claude-code`)의 출력에서 일부를 빼고 글자를 바꾼 묶음이다. 친구용 공유판처럼 같은 kit에서 다른 zip을 만들 때 쓴다. `kit/variants/<이름>.yaml`에 두고, 이 폴더는 출력에 들어가지 않는다.

```yaml
harness: claude-code
exclude:
  skills: [extra]            # skills/extra/ 전부
  hooks: [guard]             # hooks/guard.js + hooks.json의 호출 항목
  files: [docs/]             # 정확한 경로 또는 /로 끝나는 폴더
replace:
  - from: "개인 문구"
    to: "공유 문구"
manifest:
  name: demo-share
  version: "1.0.0"
```

```bash
npm run pack -- --variant <이름>        # 또는 --variant-file <경로>
```

`--variant`를 안 주면 `kit/variants/`가 없을 때는 판 없이(하네스 출력 그대로), 있으면 `variants/<kit.yaml name>.yaml`이 기본 판이다. 빼고 남은 파일에 뺀 이름 언급이 있으면 WARN으로 알려 준다.

판 엔진은 파일을 빼고 글자를 바꿀 수만 있고 **새 파일을 더하지 못한다**(예: 공유판 zip에 마켓플레이스 `marketplace.json`을 넣기). 그런 일은 kit 레포 쪽 도구가 pack 결과를 감싸서 한다(jh-kit `tools/pack-kjh-lyj.js`, 2026-11-25).

`kit/` 형식은 [KJH-code/jh-kit](https://github.com/KJH-code/jh-kit)의 README가 기준이다.

## 개발

```bash
npm test
```

```bash
cd app && npm run typecheck && npm test && npm run e2e
CODEX_PATH=<codex 실행 파일> npm run e2e:codex     # 진짜 Codex + 가짜 모델
CODEX_PATH=<codex 실행 파일> npm run e2e:sandbox   # Codex 가 폴더 밖을 못 건드리는지
CLAUDE_PATH=<claude 실행 파일> CODEX_PATH=<codex 실행 파일> npm run e2e:orch   # 맡기기 → 합치기, 둘 다 진짜 + 가짜 모델
```

설치 파일은 `desktop/`에서 만든다. Electron과 electron-builder는 여기에만 있다.

```bash
cd desktop && npm ci
npm run dist       # Windows에서: out/Plenum-Setup-<버전>.exe
npm run pack       # 설치 파일 없이 폴더만 (다른 OS에서도 된다)
CODEX_PATH=<codex 실행 파일> npm run e2e   # 만든 것을 켜서 끝까지 본다. 화면 없는 Linux는 xvfb-run -a 를 앞에
```

CI의 `desktop` 작업이 Windows에서 설치 파일을 만들고, 한글 폴더에 깔고, `설치` 단추로 진짜 Codex와 Claude Code를 깔고, 가짜 모델로 파일을 고치고, 닫고, 지운다. Actions의 `test`를 손으로 켜면서 `draft`를 고르면, 모두 통과한 뒤 그렇게 깔아 본 설치 파일을 `v<버전>` 비공개 초안 Release에 올린다. 공개하는 것은 사람이 GitHub에서 한다.

화면만 고칠 때는 `npm run serve`와 `npm run dev`를 켜고, `npm run serve`가 찍은 주소에서 포트만 바꾼 `http://127.0.0.1:5173/?k=…`를 한 번 연다. `localhost:5173`은 다른 주소로 쳐서 안 된다. 서버를 다시 켠 뒤 새 주소로 4317과 5173 중 하나만 들어가면 다른 하나는 끊긴다(쿠키는 같이 쓰고 화면 값은 따로다). 둘 다 쓰려면 둘 다 새 주소로 연다.

Node 18 이상 (컴파일러), Node 20.19 이상 (앱). GitHub Actions가 ubuntu·windows에서 한글 이름 임시 폴더로 돌린다(`.github/workflows/test.yml`).

## 남은 일
- 설치 파일: 서명(없어서 Windows 경고가 뜨고, 스마트 앱 컨트롤이 켜진 PC에서는 안 켜진다), 자동 업데이트, macOS·Linux용
- 설치 프로그램을 디버깅 스위치(`--remote-debugging-port`)로 켜면 같은 컴퓨터의 다른 프로그램이 화면을 조종할 수 있다. Plenum을 끄고 다시 켤 수 있는 프로그램만 할 수 있는 일이라, 그 프로그램은 이미 네 계정으로 무엇이든 할 수 있다
- AI를 설치하는 중에 Plenum의 서버가 갑자기 죽으면 설치하던 PowerShell이 남을 수 있다. 설치가 끝나면 사라진다
- 맡긴 일: 줄 단위로 합치기(지금은 같은 파일이면 떨어진 줄이어도 안 합쳐진다)
- 맡긴 일: 끝나면 지휘하는 AI를 깨우기(지금은 대화의 턴이 끝난 뒤에 끝난 일은 오른쪽에만 보이고, 다음 글을 보내야 AI가 안다)
- Codex: 터미널로 열기. 진짜 ChatGPT 계정으로 돌려 보기(한도 숫자, 실제 모델의 답)
- (브라우저로 쓸 때) 열쇠의 두 값을 한 프로그램이 다 모으면 들어올 수 있다: 사용자가 그 프로그램이 띄운 `http://127.0.0.1:<다른 포트>` 를 열고(쿠키가 간다), 그 프로그램이 브라우저 프로필 폴더도 읽을 때(화면 값이 평문으로 있다). Chromium 에서 재현함
- (브라우저로 쓸 때) Plenum을 끈 뒤 AI가 띄워 둔 프로그램이 같은 포트를 잡으면, 열려 있던 Plenum 탭이 그 프로그램에 앱 열쇠를 넘겨준다. 그러면 다음에 켤 때 그 프로그램이 승인 카드를 스스로 허용할 수 있다. **Plenum을 끄면 탭도 닫는다.** 설치 프로그램은 켤 때마다 열쇠가 바뀌어서 이 일이 없다
- 새 대화를 여는 아주 짧은 동안 그 대화의 도구 비밀 값이 설정 폴더에 파일로 있다. 그 순간 돌던 AI가 그 파일을 읽으면 그 대화 이름으로 다른 AI에게 일을 맡길 수 있다
- Codex가 뒤에서 돌려 둔 명령 가운데 읽기·찾기만 하는 것(`tail -n 5 -f` 등)은 셸 명령인지 가를 수 없어서, 맡길 수 있게 다시 켤 때 말없이 꺼진다
- (Windows에서 브라우저로 쓸 때) 같은 사용자로 도는 프로그램이 Plenum 서버의 Node 디버거를 켤 수 있다(`process._debugProcess`). 그러면 서버 안의 열쇠를 읽을 수 있다. 설치 프로그램과 macOS·Linux 에서는 막았다
- 훅이 부르는 `POST /api/hook` 은 열쇠 없이 된다. 할 수 있는 것이 셋이다: 이 컴퓨터의 다른 프로그램이 세션을 "터미널에서 열림"으로 만들어 이어하기를 막거나(`SessionStart`), 그 막음을 풀거나(`SessionEnd`), `sessions.json` 에 모드를 계속 쌓을 수 있다. 카드 허용·실행은 안 된다
- 끝난 채팅과 이벤트 버퍼가 서버가 도는 동안 메모리에 계속 남는다 — 개수·시간 상한을 두고 버리기
- PowerShell 세션 허용: Plenum 이 (도구 Bash·PowerShell, description 뺀 입력, 실제 폴더, blocked_path)를 기억해 같은 요청을 카드 없이 대신 허용하게 바꿨다(D안). 실제 폴더는 Plenum 이 채팅에 붙인 PreToolUse 훅(`--include-hook-events` + `--settings`)이 알려 준 셸 cwd. 노트북 녹화 07(2026-11-26, claude 2.1.248)에서 훅 cwd 가 `Set-Location` 을 따라가는 것까지 확인했고 계약 테스트가 재생한다
- 자동 허용은 Plenum 이 붙인 PreToolUse 훅이 알려 준 실제 폴더가 있을 때만 — 훅이 안 돌거나 `--include-hook-events` 가 없는 버전이면 같은 명령도 매번 카드. 훅 설정은 채팅마다 `<설정 폴더>/hooks/<chatId>.json` 파일로 써서 `--settings <경로>` 로 넘기고(.cmd·.exe 같은 길) 채팅이 끝나면·서버가 다시 켜지면 지운다. 설정 폴더 경로에 `"`·`%` 가 있으면(cmd 가 해석) 훅을 안 붙인다 → 자동 허용 꺼짐
- 하위 에이전트(Agent·Task) 호출이 나오면 세션 허용 기억을 모두 비운다(하위 에이전트 도구 호출의 훅 cwd 가 그 호출의 실제 폴더인지 진짜 claude 로 확인 전 — 안전한 쪽)
- 같은 request_id 로 거절 답과 첫 카드 답이 둘 다 갈 수 있다(진짜 claude 는 id 가 UUID 라 실제로 생기기 어렵다)
- 훅 nonce 는 설정 파일(0600)과 훅 명령줄(`node -e … <nonce>`)에 들어가 같은 사용자의 프로세스 목록·파일에서는 보일 수 있다(같은 사용자 권한의 다른 프로세스는 원래 믿는 범위)
- Plenum 서버를 같은 설정 폴더로 둘 띄우면 나중 서버가 시작할 때 앞 서버의 훅 설정 파일을 지운다(이미 띄운 claude 는 시작 때 읽었으면 영향 없음 — 확인 전)
- Bash 는 addRules 를 session 으로 보내므로 Claude Code 규칙이 명령 글자만 보고, 다른 폴더에서도 다시 묻지 않는다(0.3.x 부터 같음)
- 같은 프로젝트 동시 응답 경고가 아직 init 전(`starting`) 채팅과 훅으로 보이는 터미널 세션을 세지 않는다
- 계약 테스트 07 은 사람 답을 녹화 글자만으로 못 가른다(기억으로 처리되는 세션 허용 답이 한 번 허용과 글자가 같다) → `tools/probe/scenes/<장면>.json` 의 답 규칙으로 다시 고른다. 다음 녹화부터는 녹화 도구가 고른 답을 녹화에 남기기
- Windows 에서 막 끝난 pid 의 시작 시각이 잠깐 더 읽힐 수 있다(`procStartTime`) — 테스트는 5초까지 기다리고 그래도 읽히면 Windows 에서만 그 단언을 건너뛴다. 호출마다 PowerShell 을 띄워 실제 기다림은 더 길 수 있다(고아 정리는 살아 있는지를 먼저 보고 시작 시각을 기록과 대조하므로 영향 없음)
- 계약 테스트 decode 검사의 거부 답은 녹화 문구 전체를 이유로 넘겨 문구가 겹친다(모양만 비교해서 영향 없음, 0.4.0-dev 전부터)
- 계약 테스트는 `providers/claude/` 만 돈다 — 다른 제공자 폴더가 생기면 (a) 에 넣기
- `main.ts` 의 SIGINT·SIGHUP 연결(그리고 `node --import tsx` 신호 전달)을 자동 테스트로 검사하기(지금은 수동 측정만)
- 고아 정리(`cleanupOrphans`)가 끝난 뒤에 서버가 포트를 연다. Windows 에서 PowerShell 이 계속 못 읽는 PC 면 남은 항목 하나에 최대 90초쯤(15초 제한 × 6번, 끝났는지 기다리는 3초 별도) 시작이 늦어질 수 있다 — 포트를 먼저 열고 정리는 뒤에서 하기
- 고아를 놓칠 수 있는 경우 둘(코드로만 의심, 재현 전): Linux 는 시작 시각을 `/proc/stat` btime 으로 계산해 시계가 2초 넘게 보정되면 다른 프로세스로 본다 / macOS `ps -o command=` 에 `-ww` 가 없어 긴 명령줄이 잘리면 채팅 claude 로 못 알아본다
- (0.3.x) 설치본 비교가 Claude Code 관리 파일까지 센다: 캐시 폴더의 `.in_use/<pid>`(세션마다)·`.orphaned_at`(새 버전 설치 때) 때문에 파일 수가 54→56→57 로 늘고 "내용 다름" 오표시 → 비교에서 점으로 시작하는 Claude Code 관리 항목 제외(노트북 2026-11-15)
- (0.3.x) 설정 › kit 에 "다시 확인" 버튼 — kit 레포를 pull 한 뒤 새로고침해야 소스 버전이 갱신된다(노트북 2026-11-15)
- 목록 항목 안의 코드 울타리(```)는 코드 칸이 안 된다
- 작은 아이콘 단추 높이가 28px이다
- 글을 보내는 중에 다른 화면으로 가면 보내기가 실패해도 알림이 없다(글은 입력창에 남는다)
- 글을 보내는 사이 앞부분이 같은 다른 글로 바꿔 쓰면 앞부분이 잘린다("계속" → "계속하지 말고"). 그사이 프로젝트를 바꿔 쓴 글은 앞 프로젝트 채팅의 입력창으로 간다
- 승인 카드의 숨은 글자 표시가 보통 빈칸처럼 보이는 글자(U+00A0·U+3000)와 U+FFFC 는 표시하지 않는다

## 변경 기록

### 0.7.0
- **Windows 설치 파일 하나로 쓴다.** 켜면 창이 뜨고 서버는 그 안에서 돈다. Node와 터미널이 필요 없다. 창을 닫을 때 하던 일이 있으면 묻고, 끄면 AI 프로세스를 모두 정리한다
- 첫 화면이 Claude와 Codex가 있는지 보고 `설치`·`업데이트`·`로그인` 단추를 준다. 만든 회사의 공식 설치 명령을 돌리고, 로그인은 새로 열린 창에서 그 회사의 프로그램이 직접 한다. 설정 › AI 연결에서도 된다. git도 거기에서 깐다
- 폴더를 탐색기 창에서 고른다
- 새 세션이 바로 쓸 수 있는 AI로 열린다
- 설정의 `kit`·`kit 워커`는 kit 레포를 연결한 사람에게만 보인다. 연결은 설정 › 일반의 `개발자용`에서 한다
- GitHub 레포를 받다가 실패하거나 끄면 만들다 만 폴더를 지운다. 받는 동안은 그 폴더를 프로젝트로 넣을 수 없다. git이 없으면 무엇을 깔지 알려 준다
- 대화하다가 AI의 로그인이 풀리거나 만료되면 그 자리에 `로그인` 단추가 나오고, 로그인한 뒤 다시 보내면 같은 대화가 이어진다. 설정 › AI 연결에는 `다시 로그인`이 있다(Windows). 다른 OS에서는 쓸 명령을 알려 준다
- 새로고침하거나 서버를 다시 켜도 쓰던 글이 남는다
- Windows에서 코드 칸의 한글이 각진 옛 글씨로 나오던 것을 고쳤다
- 설치 프로그램은 열쇠를 디스크와 화면에 두지 않는다. 디버거로 들어오는 길도 막았다
- LICENSE(MIT)를 넣었다. 다른 사람 코드의 라이선스 글은 프로그램 폴더의 `THIRD-PARTY.txt`에 있다
- `npm start`로 브라우저에서 쓰는 것은 그대로다

### 0.6.0
- 다른 AI에게 맡기기: 채팅 중인 AI(Claude·Codex)가 설정 › 맡길 AI에 등록한 AI에게 일을 나눠 맡긴다. 맡은 AI는 복사본에서 일하고 진행은 대화 오른쪽 `맡긴 일`에 나온다. 합치기 카드를 허용해야 폴더가 바뀌고, 합친 뒤에 되돌릴 수 있다
- 앱 열쇠: 서버가 찍은 주소로 한 번 들어온 브라우저만 쓸 수 있다. AI가 돌리는 명령이 자기 승인 카드를 스스로 허용하지 못한다. **0.5.0에서 올리면 찍힌 주소를 한 번 열어야 한다**
- Codex가 Windows에서 맡은 일을 할 때 Codex 샌드박스를 켠다. 사용자의 `config.toml`은 고치지 않는다. 프로젝트가 임시 폴더 아래면 임시 폴더에 쓰는 예외를 끈다
- 설정 › 워커의 이름이 kit 워커로 바뀌었다
- Windows에서 Plenum이 강제로 꺼지면 npm으로 깐 Claude의 안쪽 프로세스(`claude.exe`)가 남아 계속 돌던 것을 고쳤다. 다음에 켤 때 찾아서 끝낸다

### 0.5.0
- Codex 채팅: 새 세션 화면에서 "누구한테 맡길까?"로 Claude와 Codex를 고른다. 안 깔림·업데이트 필요·로그인 필요를 구분해 알리고, `다시 확인`을 누르거나 창으로 돌아오면 다시 본다. 확인이 늦어도 글은 바로 쓸 수 있다
- 모델·노력도를 AI마다 따로 기억한다. 이어하기는 그 세션의 AI로 간다. 왼쪽 목록에 AI 표시(Claude 동그라미, Codex 네모)
- 승인 카드가 Codex의 명령·파일 고치기를 읽는다: 지움·새로 만듦·덮어씀·옮김·고침을 나눠 묻고, 여러 파일의 바뀌는 내용을 모두 보이고, 거부하면 작업도 멈춘다고 알린다. 바뀌는 내용에서 그대로인 줄은 회색으로 나온다(Claude 카드도)
- 한도는 AI마다 따로 본다. 한쪽이 막혀도 다른 쪽으로 보낼 수 있다

### 0.4.0
- 대화 화면: 도구 기록을 하는 일로 묶은 한 줄로, 승인 카드는 테두리 대신 면으로(답하면 한 줄), 모델·노력도 고르기는 입력창 안으로. 입력창은 10줄까지 늘어난다. 맨 아래에 있을 때만 새 글을 따라가고 `아래로` 단추가 생겼다. 코드 칸에 복사 단추, `---` 구분선. 위 줄 상태는 목록과 같은 말(확인 필요·작업 중)이고 끝나면 비운다. `/jh-kit:start` 단추는 kit 레포가 있을 때만 보인다
- 승인 카드: 모르는 도구는 경로만이 아니라 입력 전체를 보이고, 샌드박스 밖 실행·뒤에서 실행·모두 바꾸기를 따로 알린다
- 승인 카드에 보이는 것과 허용되는 것을 같게: 카드에 안 나온 입력 칸은 "그 밖의 입력"에 모두 보이고, 칸이 넘치면 "아래에 더 있다"와 `전부 펼치기`가 나온다. 안 보이는 문자는 `[U+202E]`처럼 표시한다. "이 세션 동안 허용"은 무엇이 허용되는지 목록으로 말하고, 노트북 셀은 지우기·넣기·바꾸기를 나눠 묻는다
- 승인 카드의 작업 폴더는 명령이 실제로 도는 폴더다(앞에서 `cd` 했으면 그 폴더). 프로젝트 밖이면 경고하고, 모르면 모른다고 쓴다. 줄바꿈 문자만 바뀌는 수정도 말한다
- 채팅이 끝나면 돌던 워커의 시계가 멈춘다. 터미널에 막힌 글을 고쳐 쓰고 `이미 닫았다`를 누르면 고친 글이 간다
- 화면 틀: 홈 화면을 없애고 왼쪽 고정 목록에 모든 프로젝트의 세션을 모았다. 지난 세션은 누르면 바로 열리고 글을 쓰면 이어진다. 주소가 세션까지 가리켜서(`#/project/<id>/chat/<chatId>`·`/session/<sid>`·`/new`) 새로고침·뒤로 가기에서 같은 세션이 나온다. 프로젝트 추가·빼기는 설정 › 프로젝트. 폭 900px 미만에서는 목록이 접힌다
- 앱 내부: Claude 채팅 해석을 드라이버(`app/server/provider/claude.ts`, 내부 이벤트 모델 `provider/events.ts`)로 옮겼다. 화면·API는 그대로. 녹화 fixture는 `app/test/fixtures/providers/claude/2.1.323/`, 계약 테스트 `app/test/contract.test.ts`. 컴파일러(루트 패키지)는 바뀌지 않아 0.3.1 그대로
- PowerShell 도 "이 세션 동안 허용"이 듣는다: Plenum 이 같은 요청을 기억해 대신 허용(폴더는 Plenum 이 붙인 PreToolUse 훅이 알려 준 실제 cwd, nonce 로 흉내 막음, 모르면 자동 허용 안 함). 기억하는 카드는 "허용 · 이 세션 동안 같은 명령은 Plenum이 대신 허용"
- 녹화 도구 `tools/probe/`(record·redact·scan, 스트리밍 조각 이어 붙여 치환·검사), 녹화 07 `providers/claude/2.1.248/`, 계약 테스트가 버전 폴더 여러 개와 폴더 훅 재생을 지원. 루트에서도 `npm run probe`·`probe:redact`·`probe:scan`(위임 — 경로 인자는 `app/` 기준이라 `../tools/probe/…` 꼴로)
- 고아 정리: 명령줄을 못 읽었거나 종료를 시켰는데 안 죽었으면 기록(`chat-pids.json`)을 남기고 다음 시작 때 다시 본다. 서버를 끌 때도 죽은 것을 확인한 것만 지운다. Windows 의 시작 시각·명령줄 읽기는 한 번 더 시도한다
- 모델 목록에 fable

### 0.3.2
- 컴파일러: `providers.yaml` 검증(칸은 `id`·`used_by`만 — `headless` 같은 실행 방법 칸은 ERROR, `used_by`에 없는 워커·id 형식·중복 ERROR)과 출력 루트 `providers.json`(schema 1) 생성. 앱의 워커 화면은 옛 kit 의 `headless` 칸을 빼고 읽어서 그대로 열린다(빌드·저장은 kit 레포가 고정한 컴파일러가 하므로 영향 없음)
- 호환 주의: 패치 버전이지만 `providers.yaml` 에 `headless` 등 실행 방법 칸이 있는 kit 은 이 버전부터 빌드 ERROR — 그 칸을 지우고 올린다. 판(variant)이 워커를 빼도 `providers.json` 의 `used_by` 에는 이름이 남는다(판 엔진은 파일 내용을 고치지 않음, 필요하면 판에서 `providers.json` 을 뺀다)

### 0.3.1
- 컴파일러: 판(variant) 틀. `kit/variants/<이름>.yaml`(하네스 출력에서 빼기·치환·매니페스트 덮어쓰기, 뺀 이름이 남으면 WARN), `plenum-pack --kit/--variant/--variant-file`. 기본은 `kit.yaml` `name`과 같은 판, `variants/`가 없으면 지금과 같은 zip. 앱은 바뀌지 않았다

### 0.3.0
- 프로젝트 창 = 세션 화면. 새 세션은 앱 안 채팅: `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio`(구독 로그인, `--bare` 없음). 모델·노력도 고르기(노력도는 `claude --help`에 `--effort`가 있을 때만)
  - 질문 카드(AskUserQuestion): 선택지 버튼, 추천 강조, 기타 직접 입력. 답은 `updatedInput.answers`
  - 승인 카드: 허용 / 이 세션 동안 허용 / 거부… + 이유(Claude에 전달). "이 세션 동안"은 `permission_suggestions` 중 `addRules`의 규칙만 destination `session`으로 보낸다 — `setMode acceptEdits`까지 보내면 그 뒤 `rm`이 묻지 않고 실행됐다(녹화로 확인). Edit·Write는 접힌 diff
  - 도구 호출은 "도구 N번 · 이름들" 한 줄로 접고, Agent 호출은 턴마다 워커 표. 마크다운은 직접 렌더(HTML 이스케이프, http·https 링크만)
  - 처리 못 하는 요청은 "터미널로 열기" 안내 카드. `system/init`의 `claude_code_version`이 2.1.248보다 낮으면 경고
  - 새로고침·재연결해도 서버가 들고 있던 이벤트를 다시 받아 답 안 한 카드가 다시 뜬다. 같은 프로젝트에서 응답 중인 세션이 있으면 경고(막지 않음)
- 지난 세션: `~/.claude/projects`의 기록을 줄 안 `cwd`로 프로젝트와 대조(폴더 이름은 한글이 `-`로 바뀌어 겹친다). 제목은 AI 제목(기록 줄 `{"type":"ai-title","aiTitle":…}`) 우선, 없으면 첫 질문. AI 제목은 터미널 세션에만 생기고 `-p` 채팅 세션에는 생기지 않아서(2.1.248 노트북 확인) 채팅으로 시작한 세션은 첫 질문이 제목이다. 명령만 친 세션은 숨김. 이어하기(`--resume`)는 지난 기록을 다시 그린다
- 터미널로 열기: 채팅 프로세스를 먼저 끝내고(interrupt → stdin 닫기 → 시간 넘으면 트리째) Windows Terminal(없으면 cmd `start`)의 PowerShell에서 `claude --resume <ID>`. 처음 여는 폴더는 trust 창 안내. 터미널에서 열려 있는 세션은 채팅 이어하기를 막는다
- 작동 중: 채팅 세션은 stream(`system/task_*`), 터미널 세션은 jh-kit 2.2.0 알림 훅(`POST /api/hook`, 설정 폴더 `server.json`의 포트). 워커는 id로 짝, 턴 끝에 끝난 워커를 지우고 백그라운드 워커는 결과까지 남긴다. 12시간 소식 없는 터미널 세션은 빠진다
- 한도: `rate_limit_event.rate_limit_info.unifiedWindows`의 5시간·주간 %를 상단에 "HH:MM 기준"과 함께(값 없으면 "—", 마지막 값은 설정 폴더 `limits.json`). 한도 rejected면 보내기를 막고 리셋 시각
- 서버 종료: Ctrl+C·창 닫기(SIGHUP)·SIGTERM에 채팅 claude를 정리하고, 비정상 종료로 남은 claude는 다음 시작 때 정리(`chat-pids.json`). `npm start`·`npm run serve`는 `node --import tsx`(tsx CLI는 SIGHUP을 서버에 넘기지 않아 서버가 고아로 남았다)
- 서버가 꺼진 탭에서 요청하면 "Failed to fetch" 대신 "Plenum 서버가 꺼져 있음 — 터미널에서 다시 켜기"
- 테스트 fixture는 진짜 claude 2.1.323 녹화(`app/test/fixtures/`, 개인 정보 검사 포함). 커밋 이메일 검사(`.githooks/pre-push`, CI `emails`)

### 0.2.0
- 설정 › 워커 편집: 행을 고르면 아래 수정란에 열린다. AI·노력도만 드롭다운으로 바꾸고(도구·턴·격리·하는 일은 보기 + 외부 에디터), 바꾼 칸 강조·"수정 중"·쓰는 모드 안내·Fable 경고. 행 펼치기와 오른쪽 동작 버튼 줄은 없앴다
- 저장: 확인창(바뀌는 줄·커밋 메시지·작성자) → 검사(git 상태·저장 직전 fetch·버전 일치·kit 사본을 kit 레포 자기 컴파일러로 임시 빌드) → 빌드 → commit → push. 워커 파일은 머리말 `model:`·`effort:` 줄만 바뀌고, 저장마다 버전 patch +1(`kit/kit.yaml` 줄 + `npm version patch --no-git-tag-version`)
  - 검사·빌드가 실패하면 레포는 그대로. 처음 쓰는 계층은 빌드 ERROR + `kit.yaml` 열기, 산문 WARN은 `파일:줄`로 보여 주고 막지 않는다
  - main이 아님·작업 트리 변경·push 안 된 커밋·뒤처짐·갈라짐이면 저장을 막는다. 뒤처짐은 "받아오기"(`git pull --ff-only`)
  - push 거부는 자동으로 합치지 않고 멈춘다: "받아와서 다시 push"(우리 커밋을 되돌리고 받은 뒤 새 버전으로 다시) / "커밋 취소". 작업 트리에 변경이 있으면 되돌리지 않는다. 되돌리기 전에 fetch 해서 우리 커밋이 이미 원격에 있으면 되돌리지 않고 끝난 저장으로 친다(확인 못 하면 되돌리지 않는다)
  - 저장 중에는 받아오기를 거부하고, 레포에 쓰기 직전·commit 직전에 HEAD와 워커 파일·kit.yaml이 검사 때와 같은지 다시 본다(다르면 "다시 저장"). 작업 트리 변경이 `kit/kit.yaml` 수정 하나뿐이면(tiers 행 추가 등) 막지 않고 같은 커밋에 넣으며, 실패하면 kit.yaml은 사용자 편집 그대로 둔다. `GET /api/kit/remote`(git fetch)도 `X-Plenum` 헤더가 있어야 한다
- 설치본에 반영: `claude plugin marketplace update kjh-code` → `claude plugin update <kit>@kjh-code`(명령당 2분), `installed_plugins.json` 버전이 소스와 같아야 성공. `claude`는 실행할 때마다 PATH에서 찾는다. 버전을 올리지 않으면 `plugin update`가 설치본을 안 바꾼다(실측)
- 외부 프로그램 실행 공용화: Windows `.cmd`만 cmd.exe를 거치고, 시간 초과는 프로세스 트리째 죽인다(`taskkill /T /F`, POSIX 프로세스 그룹). VS Code는 `-g 파일:줄`로 그 줄을 연다

### 0.1.2
- 외부 에디터가 Windows에서 안 열리던 원인: `code.cmd`를 따옴표 붙은 이름(`"code"`)으로 PATH에서 찾아 부르면 cmd가 배치 파일 안의 `%~dp0`를 현재 폴더로 잡아서 `"%~dp0..\Code.exe"`를 못 찾았다(종료 코드 9009). 이제 PATH·PATHEXT에서 절대 경로를 먼저 찾아 그 경로로 부른다. `.exe`는 cmd 없이 바로. PATH에 없으면 실행 전에 이유를 보여 준다
- cmd 오류 메시지(한국어 Windows는 CP949)를 깨지지 않게 읽는다

### 0.1.1
- 새 클론에서 `app/`만 설치하면 `Cannot find module 'js-yaml'` — app의 postinstall이 루트를 설치한다
- kit 레포·clone 폴더·로컬 프로젝트 경로: 상대 경로·`owner/repo`·URL은 이유와 함께 거부, kit은 `kit/kit.yaml`·`build/claude-code`가 있어야 저장. 상단 버전 표시는 "지정 안 됨" 대신 실제 문제를 보여 준다
- 소스와 설치본이 줄바꿈(CRLF/LF)만 다르면 "줄바꿈만 다름"과 해결 명령(설정 › kit)
- 외부 에디터: 끝날 때까지 기다려 종료 코드·stderr로 실패를 잡는다 (전에는 실행만 되면 "열었다")
- 폴더 자체엔 `.git`이 없는데 상위 폴더가 레포면 경고
- 개발 의존성 보안: vite 6.4.5, vitest 4.1.12 (npm audit 0)
- GitHub Actions: ubuntu·windows, 한글 임시 폴더, 새 클론 연기 테스트

## 라이선스

MIT ([LICENSE](LICENSE)). `app/vendor/codex-acp`는 Apache-2.0, 글꼴 IBM Plex Sans KR은 OFL이다.
