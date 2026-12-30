# 진짜 codex-acp 녹화 (ACP, JSON-RPC)

`@agentclientprotocol/codex-acp` 2.18.0 을 드라이버 `server/provider/acp.ts` 로 몰아 주고받은 줄 그대로다. 한 줄 = `{"dir":"in"|"out","msg"}`.
`in` 은 Plenum 이 보낸 것, `out` 은 어댑터가 보낸 것. 버전은 어댑터의 버전이다.
모델은 **가짜 Responses 서버**다(진짜 OpenAI 서버에 요청하지 않았다). 사용자 글의 `@[...]` 는 가짜 서버에게 시킬 일이고, 모델 이름·답 글에는 뜻이 없다. `sandbox_mode = "read-only"`, `approval_policy = "on-request"`.
치환: 작업 폴더 → `/tmp/홍길동/프로젝트`, 명령 목록(`available_commands_update`)의 설명은 지웠다.

| 파일 | 장면 | 확인된 것 |
|---|---|---|
| 01-chat | 모델·노력도 고르기 → 두 턴 | `session/set_config_option` 답에 바뀐 `configOptions` 전체 |
| 02-allow | 명령 승인 허용 | 선택지는 `allow_once`·`accept_execpolicy_amendment`·`cancel`. 세션 허용이 없다. 명령은 `rawInput.command` 글자, 폴더는 `rawInput.cwd` |
| 03-deny | 거부 + 이유 → 다음 글 | 거부가 `cancel` 뿐이라 턴도 `cancelled` 로 끝난다. 이유는 다음 글 앞에 붙는다 |
| 04-session | `touch b.txt` 세션 허용 → 같은 명령 → `touch c.txt` | 두 번째 `touch b.txt` 는 Plenum 이 대신 `allow_once` 로 답한다. `touch c.txt` 는 다시 묻는다 |
| 05-edit | 파일 고치기 + 새 파일 → 읽기 → 명령 | 승인 요청에는 경로만 있고 바뀌는 내용은 앞의 `tool_call` 에만 있다. 선택지에 `allow_for_session` 이 있다 |
| 06-interrupt | 승인을 기다리는 중에 중단 → 다음 글 | `session/cancel` + 승인에 `cancelled`. 어댑터가 `$/cancel_request` 도 보낸다 |
| 07-resume | 새 프로세스에서 02 를 `session/load` | 재생이 끝난 뒤 load 답이 온다. 이어서 대화된다 |
| 08-login | 로그인 안 한 `CODEX_HOME` | `session/new` 가 `-32000` |

`<장면>.golden.json` 은 드라이버가 낸 이벤트다. `UPDATE_ACP_GOLDEN=1 npx vitest run test/acp-replay.test.ts` 로 다시 쓴다.
