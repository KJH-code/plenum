// 설정 › 맡길 AI: 채팅 중인 AI 가 일을 나눠 맡길 다른 AI 의 목록과 추가·고치기 칸 (규칙은 helperform.ts)
import { useContext, useEffect, useRef, useState } from 'react';
import './runpanel.css';
import { api, type ClaudeCaps, type HiredWorker, type Limits } from './api';
import { AiPicker, AiProblem } from './AiPick';
import { choicesOf, PROBLEM, type AiLimits, type Ais } from './ais';
import { Line, Mark } from './Cards';
import { effortName, modelName } from './Chat';
import { AiMark } from './common';
import { aiKey, firstAi, freeName, JOBS, mustTest, permFor, permName, PERMS, taken, usable, type Draft } from './helperform';
import { SetupContext, workText } from './setupState';

export function Helpers({ ais, limits, aiLimits }: { ais: Ais; limits: Limits | null; aiLimits: AiLimits }) {
  const [list, setList] = useState<HiredWorker[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<{ old: HiredWorker | null } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [caps, setCaps] = useState<ClaudeCaps | null>(null);
  const [busy, setBusy] = useState<string | null>(null);   // 켜고 끄거나 지우는 중인 것
  const add = useRef<HTMLButtonElement>(null);
  const setup = useContext(SetupContext);
  const read = () => { setErr(null); api.helpers().then((r) => setList(r.workers)).catch((e) => setErr(e.message)); };
  useEffect(read, []);
  useEffect(() => { api.caps().then(setCaps).catch(() => {}); }, []);

  const run = async (id: string, f: () => Promise<{ workers: HiredWorker[] }>) => {
    setBusy(id); setErr(null); setSaid(null);
    try { setList((await f()).workers); } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  };
  const toggle = ({ id, ...w }: HiredWorker) => run(id, () => api.saveHelper(id, { ...w, enabled: !w.enabled }));
  const remove = (w: HiredWorker) => { if (window.confirm(`"${w.name}"을 맡길 AI에서 지울까? 이미 맡긴 일은 그대로 있다.`)) void run(w.id, () => api.removeHelper(w.id)); };
  const close = () => { setForm(null); setTimeout(() => add.current?.focus()); };

  return (
    <>
      <div className="title-row plist-head">
        <h1>맡길 AI</h1>
        {!!list?.length && !form && <button ref={add} type="button" className="btn" onClick={() => { setSaid(null); setForm({ old: null }); }}>AI 추가</button>}
      </div>
      {err && <p className="error" role="alert">{err}{!list && <> <button type="button" className="btn small" onClick={read}>다시 읽기</button></>}</p>}
      {!list && !err && <p className="hint">불러오는 중…</p>}
      {list?.length === 0 && !form && (
        <>
          <p className="muted">여기에 AI를 추가하면, 채팅 중인 AI가 일을 나눠서 맡긴다. 예: Claude와 이야기하면서 코드는 Codex에게.</p>
          <div><button ref={add} type="button" className="btn primary" onClick={() => setForm({ old: null })}>AI 추가</button></div>
        </>
      )}
      {said && <p className="ok-text" role="status">{said}</p>}
      {form && list && <Form key={form.old?.id ?? 'new'} old={form.old} list={list} ais={ais} caps={caps} limits={limits} aiLimits={aiLimits} onClose={close} onSaved={(ws, text) => { setList(ws); setSaid(text); close(); }} />}
      {!!list?.length && (
        <>
          <ul className="plist" aria-label="맡길 AI 목록">
            {list.map((w) => {
              const ai = ais.of(w.provider), problem = ai.info?.problem;
              return (
                <li key={w.id} className="r-helper" data-testid="helper" data-on={w.enabled}>
                  <div className="pinfo">
                    <div className="pname"><AiMark ai={w.provider} name={ai.name} /><b>{w.name}</b>{problem && <span className="badge warn">{workText(setup, w.provider) ?? PROBLEM[problem]}</span>}</div>
                    <div className="hint">{[ai.name, labelOf(ais, w), ...(w.effort ? [effortName(w.effort)] : [])].join(' · ')}</div>
                    <div className="hint">{w.job} · {permName(w.permission)}</div>
                  </div>
                  <label className="r-switch"><input type="checkbox" role="switch" aria-label={`${w.name} 켜기`} checked={w.enabled} disabled={busy !== null} onChange={() => void toggle(w)} />{w.enabled ? '켬' : '끔'}</label>
                  <button type="button" className="btn ghost" aria-label={`${w.name} 고치기`} disabled={busy !== null} onClick={() => { setSaid(null); setForm({ old: w }); }}>고치기</button>
                  <button type="button" className="btn ghost" aria-label={`${w.name} 지우기`} disabled={busy !== null} onClick={() => remove(w)}>지우기</button>
                </li>
              );
            })}
          </ul>
          <p className="hint">켜 둔 AI만 일을 맡는다. 바꾼 것은 이미 열려 있는 대화에서도 다음 글부터 쓴다.</p>
        </>
      )}
    </>
  );
}
const labelOf = (ais: Ais, w: HiredWorker) => (!w.model ? '기본 모델' : ais.of(w.provider).models.find((m) => m.id === w.model)?.label ?? modelName(w.model));

type Phase = { k: 'edit' } | { k: 'test'; since: number } | { k: 'failed'; why: string } | { k: 'save' };
function Form({ old, list, ais, caps, limits, aiLimits, onClose, onSaved }: {
  old: HiredWorker | null; list: HiredWorker[]; ais: Ais; caps: ClaudeCaps | null; limits: Limits | null; aiLimits: AiLimits; onClose(): void; onSaved(list: HiredWorker[], text: string): void;
}) {
  // 사용자가 고른 것만 들고 있는다. 나머지는 지금 쓸 수 있는 AI 를 보고 채운다(확인이 늦게 끝나도 맞게)
  const [mine, setMine] = useState<Partial<Draft>>(old ? { ...old } : {});
  const [writing, setWriting] = useState(!!old && !JOBS.includes(old.job));
  const [permChosen, setPermChosen] = useState(!!old);
  const [phase, setPhase] = useState<Phase>({ k: 'edit' });
  const [err, setErr] = useState<string | null>(null);
  const passed = useRef<string | null>(null);     // 시험을 통과한 AI·모델·노력도
  const turn = useRef(0);                         // 취소한 시험의 답은 버린다
  useEffect(() => () => { turn.current++; }, []);
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest' }); box.current?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true }); }, []);

  const provider = mine.provider ?? firstAi(ais.list)?.id ?? null;
  const ai = provider ? ais.of(provider) : null;
  const c = ai && choicesOf(ai, { model: mine.model ?? '', effort: mine.effort ?? '' }, !!caps?.effort);
  // 목록에 없는 모델·노력도도 고치기 전 것이면 그대로 둔다(목록을 아직 못 받았을 수 있다)
  const kept = old && provider === old.provider ? old : null;
  const models = c ? [...c.models, ...(kept?.model && !c.models.some((m) => m.id === kept.model) ? [{ id: kept.model, label: null }] : [])] : [];
  const model = models.some((m) => m.id === mine.model) ? mine.model! : '';
  const efforts = c ? [...c.efforts, ...(kept?.effort && model === (kept.model ?? '') && !c.efforts.includes(kept.effort) ? [kept.effort] : [])] : [];
  const effort = mine.effort && efforts.includes(mine.effort) ? mine.effort : '';
  const job = mine.job ?? JOBS[0];
  const draft: Draft = {
    name: mine.name ?? (ai ? freeName(ai.name, list) : ''), provider: provider ?? '', model: model || null, effort: effort || null,
    job, permission: mine.permission ?? 'copy', enabled: old?.enabled ?? true,
  };
  const set = (p: Partial<Draft>) => { setErr(null); setPhase((x) => (x.k === 'failed' ? { k: 'edit' } : x)); setMine((m) => ({ ...m, ...p })); };
  const pickJob = (j: string | null) => { setWriting(j === null); set({ job: j ?? '', permission: permFor(j ?? '', draft.permission, permChosen) }); };

  const busy = phase.k === 'test' || phase.k === 'save';
  const testing = mustTest(draft, old) && passed.current !== aiKey(draft);
  const dup = taken(draft.name, list, old?.id);
  const wrong = !provider ? '지금 쓸 수 있는 AI가 없다. 위 안내대로 하면 추가할 수 있다' : !draft.name.trim() ? '이름을 적는다' : dup ? '같은 이름이 이미 있다' : !job.trim() ? '하는 일을 적는다' : null;

  const save = async (d: Draft, tested: boolean) => {
    setPhase({ k: 'save' });
    const body = { ...d, name: d.name.trim(), job: d.job.trim() };
    try {
      const r = old ? await api.saveHelper(old.id, body) : await api.addHelper(body);
      onSaved(r.workers, `"${body.name}" ${old ? '저장했다' : '추가했다'}${tested ? '. 시험도 잘 됐다' : ''}`);
    } catch (e: any) { setErr(e.message); setPhase({ k: 'edit' }); }
  };
  const go = async (force = false) => {
    if (wrong || busy) return;
    setErr(null);
    setMine((m) => ({ ...m, provider: draft.provider }));   // 안 골랐던 것도 여기서 정해진다: 시험이 실패해서 상태가 바뀌어도 다른 AI 로 넘어가지 않게
    if (force || !testing) return save(draft, false);
    const n = ++turn.current;
    setPhase({ k: 'test', since: Date.now() });
    try {
      const r = await api.testHelper({ provider: draft.provider, model: draft.model, effort: draft.effort });
      if (n !== turn.current) return;
      if (!r.ok || ai?.info?.problem) ais.recheck();   // 시험의 결과가 위의 상태와 다르다
      if (!r.ok) return setPhase({ k: 'failed', why: r.message });
      passed.current = aiKey(draft);
      await save(draft, true);
    } catch (e: any) { if (n === turn.current) setPhase({ k: 'failed', why: e.message }); }
  };
  const verb = old ? '저장' : '추가';
  // 고칠 때는 지금 쓰는 AI 의 문제만, 새로 추가할 때는 못 고르는 AI 가 왜 그런지 모두
  const broken = ais.list.filter((a) => !usable(a) && (!old || a.id === provider));

  return (
    <form ref={box} className="r-form" data-testid="helper-form" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <h2 tabIndex={-1}>{old ? `${old.name} 고치기` : 'AI 추가'}</h2>
      <fieldset className="r-field" disabled={busy}>
        <span className="r-label" id="helper-ai">AI</span>
        <AiPicker ais={ais} picked={provider ?? ''} limits={limits} aiLimits={aiLimits} labelId="helper-ai" off={(a) => !usable(a) && a.id !== old?.provider} onPick={(id) => set({ provider: id, model: null, effort: null })} />
        {broken.map((a) => <AiProblem key={a.id} ai={a} ais={ais} id={`helper-problem-${a.id}`} />)}
        {!broken.length && ais.error && ai && <AiProblem ai={ai} ais={ais} />}
      </fieldset>
      <fieldset className="r-field" disabled={busy}>
        <div className="r-two">
          <label className="field">이름<input className="input" value={draft.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} aria-invalid={dup || undefined} /></label>
          <label className="field">모델
            <select className="input pick" value={model} disabled={!ai} onChange={(e) => set({ model: e.target.value || null })}>
              <option value="">기본 모델</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.label ?? modelName(m.id)}</option>)}
            </select>
          </label>
          {efforts.length > 0 && (
            <label className="field">노력도
              <select className="input pick" value={effort} onChange={(e) => set({ effort: e.target.value || null })}>
                <option value="">기본 노력도</option>
                {efforts.map((x) => <option key={x} value={x}>{effortName(x)}</option>)}
              </select>
            </label>
          )}
        </div>
      </fieldset>
      <fieldset className="r-field" disabled={busy}>
        <span className="r-label" id="helper-job">하는 일</span>
        <div className="r-jobs" role="group" aria-labelledby="helper-job">
          {JOBS.map((j) => <button key={j} type="button" className="btn r-job" aria-pressed={!writing && job === j} onClick={() => pickJob(j)}>{j}</button>)}
          <button type="button" className="btn r-job" aria-pressed={writing} onClick={() => { if (!writing) pickJob(null); }}>직접 쓰기</button>
        </div>
        {writing && <input className="input" aria-label="하는 일 직접 쓰기" autoFocus={!old} value={job} maxLength={200} placeholder="예: 테스트 만들기" onChange={(e) => set({ job: e.target.value })} />}
      </fieldset>
      <fieldset className="r-field" disabled={busy}>
        <span className="r-label" id="helper-perm">권한 — 맡기면 <b>묻지 않고 일을 시작한다</b></span>
        <div className="r-perms" role="radiogroup" aria-labelledby="helper-perm">
          {PERMS.map((p) => (
            <label key={p.id} className="r-perm">
              <input type="radio" name="perm" value={p.id} checked={draft.permission === p.id} aria-describedby={`perm-${p.id}`} onChange={() => { setPermChosen(true); set({ permission: p.id }); }} />
              <b>{p.name}</b>
              <span id={`perm-${p.id}`} className={p.warn && draft.permission === p.id ? 'warn-text' : undefined}>{p.desc}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="r-foot">
        {phase.k === 'failed' && <div className="r-why" data-testid="test-failed"><Line level="error">시험해 보니 안 된다. {phase.why}</Line></div>}
        {err && <div className="r-why"><Line level="error">{err}</Line></div>}
        {phase.k === 'test' ? (
          <>
            <Testing since={phase.since} />
            <button type="button" className="btn" onClick={() => { turn.current++; setPhase({ k: 'edit' }); }}>취소</button>
          </>
        ) : (
          <>
            <button type="submit" className="btn primary" disabled={busy || !!wrong}>{phase.k === 'save' ? '저장하는 중…' : phase.k === 'failed' ? '다시 시험' : testing ? `시험하고 ${verb}` : verb}</button>
            {phase.k === 'failed' && <button type="button" className="btn" disabled={!!wrong} onClick={() => void go(true)}>그래도 {verb}</button>}
            <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>취소</button>
            {wrong ? <span className="warn-text hint" role="status"><Mark kind="warn" /> {wrong}</span> : testing && phase.k === 'edit' && <span className="hint">짧은 질문을 하나 보내서 되는지 본다</span>}
          </>
        )}
      </div>
    </form>
  );
}
function Testing({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <span className="muted"><span role="status">짧은 질문을 보내고 답을 기다리는 중…</span> {Math.floor((now - since) / 1000)}초</span>;
}
