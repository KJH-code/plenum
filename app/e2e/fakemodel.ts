// 가짜 Responses 서버: 진짜 Codex 본체를 모델 없이 돌린다(e2e/codexreal.ts, desktop/e2e/installed.ts).
// 마지막 사용자 글의 "@[...]" 가 할 일이다. 도구 결과가 돌아온 수만큼 앞으로 간다. 다 했으면 "끝났다"
import http from 'node:http';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Step = { say?: string; cmd?: string; patch?: string; wait?: number };
export const seen: string[] = [];                         // 모델이 받은 사용자 글
export function fakeModel(): Promise<{ port: number; close(): void }> {
  let n = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d: Buffer) => chunks.push(d));
    req.on('end', async () => {
      if (req.method !== 'POST' || !/\/responses$/.test((req.url ?? '').split('?')[0])) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{}'); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const input: any[] = body.input;
      const textOf = (x: any) => x.content.map((c: any) => c.text ?? '').join('');
      const users = input.map((x, i) => ({ x, i })).filter(({ x }) => x.type === 'message' && x.role === 'user');
      const last = users.at(-1);
      const text = last ? textOf(last.x) : '';
      if (!/generate a very short title/.test(text)) seen.push(text); // Codex 가 첫 글 뒤에 따로 보내는 제목 짓기 요청은 세지 않는다
      const at = text.lastIndexOf('@[');
      const steps: Step[] = at < 0 ? [] : JSON.parse(text.slice(at + 1));
      const step = steps[last ? input.slice(last.i + 1).filter((x) => /_call_output$/.test(x.type)).length : 0];
      const id = `r${++n}`;
      const send = (e: { type: string; [k: string]: unknown }) => { if (!res.destroyed) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      send({ type: 'response.created', response: { id } });
      if (step?.wait) await Promise.race([sleep(step.wait), new Promise((r) => res.once('close', r))]);
      const say = step ? step.say : '끝났다';
      if (say) {
        const item = { type: 'message', role: 'assistant', id: `m${n}`, content: [{ type: 'output_text', text: '' }] };
        send({ type: 'response.output_item.added', output_index: 0, item });
        for (const delta of say.match(/.{1,4}/gsu) ?? []) send({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta });
        item.content[0].text = say;
        send({ type: 'response.output_item.done', output_index: 0, item });
      }
      if (step?.cmd) {
        // 명령 도구의 이름과 칸은 OS·버전마다 다르다 → 받은 도구 설명에서 고른다. 샌드박스 밖 실행을 부탁해서 늘 승인을 묻게 한다
        const tools = JSON.stringify([body.tools, input.filter((x) => x.type === 'additional_tools')]);
        const name = tools.includes('exec_command') ? 'exec_command' : 'shell_command';
        const command = name === 'exec_command' ? { cmd: step.cmd } : { command: step.cmd };
        send({ type: 'response.output_item.done', item: { type: 'function_call', call_id: `c${n}`, name, arguments: JSON.stringify({ ...command, sandbox_permissions: 'require_escalated', justification: '파일을 만들려고' }) } });
      }
      if (step?.patch) send({ type: 'response.output_item.done', item: { type: 'custom_tool_call', call_id: `c${n}`, name: 'apply_patch', input: step.patch } });
      send({ type: 'response.completed', response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as any).port, close: () => { server.closeAllConnections(); server.close(); } })));
}
export const task = (say: string, steps: Step[]) => `${say} @${JSON.stringify(steps)}`;
