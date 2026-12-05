import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {useAccess} from '../lib/access';
import {automationApi as api,buttonClass,formClass,sectionClass} from '../lib/automation_client';
import bundle from '../../config/ui/source-access.json';
import {useUiText} from '../lib/ui_text';
import {AccessStatus,type SourceAccessOverview,type SourceAccessRow,type SourceAccessProfile,type AccessDecision,type AccessRequestDraft,type AccessRevision,type SourceCandidate,type SourceRequest} from '../../shared/source_access';

function download(name:string,text:string,type='application/json'){
  const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
/**
 * The catalog's texts in the reader's language. config/source-access.json stays as it is (its entries are
 * hashed into assessments and its commercial texts go into stored drafts); each text is shown through
 * config/ui/source-access.json by id, and an id without a label there shows the configuration's own text.
 */
const snake=(k:string)=>k.replace(/[A-Z]/g,c=>`_${c.toLowerCase()}`);
function useCatalogText(profile:SourceAccessProfile|null){
  const u=useUiText(bundle);
  const map=<K extends string>(prefix:string,source:Record<K,string>|undefined,key:(k:string)=>string=k=>k)=>Object.fromEntries(Object.entries<string>(source??{}).map(([k,v])=>{const s=u.tCode(prefix,key(k));return [k,s===key(k)?v:s];})) as Record<K,string>;
  return {...u,L:map('label_',profile?.labels,snake),families:map('family_',profile?.families),channels:map('channel_',profile?.channels),states:map('state_',profile?.states),acquisition:map('acq_',profile?.acquisition),commercial:map('commercial_',profile?.commercial)};
}
export function SourceAccess() {
  const access = useAccess();
  const [sessionRevision, setSessionRevision] = useState(0);
  useEffect(() => {
    const changed = () => setSessionRevision(value => value + 1);
    window.addEventListener('watchdog-session-changed', changed);
    return () => window.removeEventListener('watchdog-session-changed', changed);
  }, []);
  const { t } = useUiText(bundle);
  if (access.loading) return <p role="status">{t('label_loading')}</p>;
  return <Catalog key={JSON.stringify([access.principalId, sessionRevision])} editable={access.capabilities.includes('run.create')}/>;
}
type Actions={busy:boolean;act:(fn:()=>Promise<unknown>,success?:string)=>Promise<void>};
type OverviewRead = { state: 'loading' | 'ready' } | { state: 'failed'; error: unknown };
type CatalogView = {
  overview: SourceAccessOverview | null;
  selected: string | null;
  removedLabel: string | null;
  read: OverviewRead;
};

function Catalog({editable}:{editable:boolean}){
  const [view, setView] = useState<CatalogView>({
    overview: null, selected: null, removedLabel: null, read: { state: 'loading' },
  });
  const [search,setSearch]=useState(''),[family,setFamily]=useState(''),[channel,setChannel]=useState(''),[state,setState]=useState('');
  const [error,setError]=useState<unknown>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),epoch=useRef(0),alive=useRef(true);

  async function loadOverview() {
    const token = ++epoch.current;
    setView(current => ({ ...current, read: { state: 'loading' } }));
    try {
      const overview = await api<SourceAccessOverview>('/api/source-access');
      if (!alive.current || token !== epoch.current) return;
      setView(current => {
        const previous = current.overview?.rows.find(row => row.source.entry.id === current.selected);
        const removed = previous && !overview.rows.some(row => row.source.entry.id === current.selected);
        return {
          overview,
          selected: removed ? null : current.selected,
          removedLabel: removed ? previous.source.entry.label : current.removedLabel,
          read: { state: 'ready' },
        };
      });
    } catch (error) {
      if (alive.current && token === epoch.current) {
        setView(current => ({ ...current, read: { state: 'failed', error } }));
      }
    }
  }

  useEffect(() => {
    alive.current = true;
    void loadOverview();
    return () => { alive.current = false; epoch.current++; };
  }, []);

  function select(id: string | null) {
    setView(current => ({ ...current, selected: id, removedLabel: null }));
  }

  const act:Actions['act']=async(fn,success='')=>{setBusy(true);setError(null);setMessage('');try{await fn();if(alive.current){setMessage(success);await loadOverview();}}catch(e){if(alive.current)setError(e);}finally{if(alive.current)setBusy(false);}};
  const {overview, selected, removedLabel, read} = view;
  const {t,errorText,L,families,channels,states,acquisition}=useCatalogText(overview?.profile??null);
  const loading = read.state === 'loading';
  const readStatus = <>
    {loading && <p role="status">{t('overview_loading')}</p>}
    {read.state === 'failed' && <>
      <p role="alert" className="text-red-800 break-words">{t('overview_load_failed', { reason: errorText(read.error) })}</p>
      <button type="button" className="underline" disabled={busy} onClick={() => void loadOverview()}>{t('overview_retry')}</button>
    </>}
    {removedLabel !== null && <p role="status">{t('overview_source_removed', { source: removedLabel })}</p>}
    {read.state === 'ready' && overview?.rows.length === 0 && <p role="status">{t('overview_empty')}</p>}
  </>;
  const header = <header><h1 className="text-2xl font-semibold">{overview ? L.title : t('label_title')}</h1><p className="mt-2 text-slate-600">{overview ? L.intro : t('label_intro')}</p></header>;
  if(!overview)return <div className="p-6 space-y-3" data-testid="source-access-page">{header}{readStatus}</div>;
  const {profile,stats,rows}=overview,row=rows.find(r=>r.source.entry.id===selected);
  const filtered=rows.filter(r=>{const e=r.source.entry;return (!family||e.family===family)&&(!channel||e.channels.includes(channel as any))&&(!state||r.accessState===state)&&`${e.id} ${e.label} ${e.description}`.toLocaleLowerCase().includes(search.toLocaleLowerCase());});
  return <div className="p-4 md:p-8 max-w-7xl mx-auto space-y-5" data-testid="source-access-page">
    {header}
    {readStatus}
    {error!==null&&<p role="alert" className="p-3 bg-red-50 text-red-800 break-words">{errorText(error)}</p>}{message&&<p role="status" className="text-emerald-800">{message}</p>}
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{(['total','implemented','candidates','withData'] as const).map(k=><div key={k} className={sectionClass}><strong className="text-2xl block" data-testid={`source-stat-${k}`}>{stats[k]}</strong><span className="text-sm break-words">{L[k]}</span></div>)}</div>
    <details className={sectionClass}><summary>{L.accessStats}</summary><div className="grid sm:grid-cols-2 gap-2 text-sm">{Object.entries(stats.access).map(([k,v])=><button key={k} className="text-left underline" disabled={busy} onClick={()=>{setState(k);select(null);}}>{states[k as keyof typeof states]}: {v}</button>)}</div><p>{L.documentedApi}: {stats.documentedApi} · {L.unreviewedTerms}: {stats.unreviewedTerms} · {L.drafts}: {stats.drafts}</p></details>
    <p className="text-sm text-slate-600">{L.scopeNote}</p>
    <div className="flex flex-wrap gap-4 text-sm"><button className="underline" disabled={busy || loading || read.state === 'failed'} onClick={() => void loadOverview()}>{L.refresh}</button><button className="underline" onClick={()=>download('watchdog-source-access.json',JSON.stringify(overview,null,2))}>{L.export}</button>{editable&&<><Link className="underline" to="/automation">{L.automation}</Link><Link className="underline" to="/research">{L.workshop}</Link></>}</div>
    {row?<><button className="underline" disabled={busy} onClick={()=>select(null)}>{L.close}</button><SourceDetail key={JSON.stringify([row.source.entry.id, row.sourceHash, row.access?.id])} row={row} profile={profile} editable={editable} busy={busy || loading} act={act}/></>:<>
      <section className={`${sectionClass} grid sm:grid-cols-2 lg:grid-cols-4 gap-3`}><label>{L.search}<input className={formClass} value={search} onChange={e=>setSearch(e.target.value)}/></label>
        {([[L.family,family,setFamily,families],[L.channel,channel,setChannel,channels],[L.accessFilter,state,setState,states]] as const).map(([label,value,set,options])=><label key={label}>{label}<select aria-label={label} className={formClass} value={value} onChange={e=>set(e.target.value)}><option value="">{L.all}</option>{Object.entries(options).map(([id,text])=><option key={id} value={id}>{text}</option>)}</select></label>)}
      </section>
      <div className="grid md:grid-cols-2 gap-3">{filtered.map(r=><article className={sectionClass} key={r.source.entry.id} data-testid={`source-card-${r.source.entry.id}`}><button className="text-lg font-semibold text-indigo-800 underline text-left" disabled={busy} onClick={()=>{select(r.source.entry.id);setMessage('');setError(null);}}>{r.source.entry.label}</button><p className="text-sm">{families[r.source.entry.family]} · {r.source.entry.channels.map(c=>channels[c]).join(' · ')}</p><p className="text-sm">{L.integration}: <strong>{acquisition[r.acquisition]}</strong></p><p className="text-sm">{L.access}: {states[r.accessState]}</p><p className="text-xs text-slate-600">{L.requests}: {r.activity.requests} · {L.failed}: {r.activity.failed}</p></article>)}</div>{rows.length > 0 && !filtered.length && <p>{L.empty}</p>}
      {editable&&<CandidateForm profile={profile} busy={busy || loading} act={act}/>}
    </>}
    <details className={sectionClass}><summary>{L.details}</summary><p className="text-sm">{L.defaultNote}</p><p className="text-sm">{L.llmNote}</p></details>
    <details className={sectionClass}><summary>{L.debug}</summary><pre className="text-xs whitespace-pre-wrap break-all">{JSON.stringify({profileHash:profile.contentHash,generatedAt:overview.generatedAt,acquisition:stats.acquisition},null,2)}</pre></details>
  </div>;
}
function SourceDetail({row,profile,editable,busy,act}:{row:SourceAccessRow;profile:SourceAccessProfile;editable:boolean}&Actions){
  const {L,states,acquisition,commercial}=useCatalogText(profile),entry=row.source.entry;
  const [decision,setDecision]=useState<AccessDecision>(row.access?.decision??{status:'unreviewed',scope:'catalog_only',basis:'',reference:'',validUntil:null}),[until,setUntil]=useState(row.access?.decision.validUntil?.slice(0,16)??'');
  const [request,setRequest]=useState<SourceRequest>({purpose:'',data:'',operations:'',retention:'',applicant:'',commercial:'undecided'});
  const [revision,setRevision]=useState(0),[draft,setDraft]=useState<AccessRequestDraft|null>(null);
  return <section className={sectionClass} data-testid="source-detail"><h2 className="text-xl font-semibold">{entry.label}</h2><p>{entry.description}</p><a className="underline break-all" href={entry.homepage} target="_blank" rel="noreferrer">{entry.homepage}</a>
    <p>{L.integration}: <b>{acquisition[row.acquisition]}</b> · {states[row.accessState]}</p>{row.source.adapter&&<p className="text-sm">{row.source.adapter.purpose}<br/>{row.source.adapter.license}</p>}
    <div className="grid sm:grid-cols-2 gap-2 text-sm"><p>{L.requests}: {row.activity.requests} · {L.successful}: {row.activity.successful} · {L.failed}: {row.activity.failed}</p><p>{L.lastAttempt}: {row.activity.lastAttempt??L.noDate}<br/>{L.lastSuccess}: {row.activity.lastSuccess??L.noDate}</p></div>{row.activity.lastError&&<p className="text-amber-800">{row.activity.lastError}</p>}
    <h3 className="font-semibold">{L.evidence}</h3>{!entry.evidence.length&&<p className="text-sm">{L.noEvidence}</p>}{entry.evidence.map((e,i)=><article key={i} className="border-l-2 pl-3 text-sm"><a className="underline break-all" href={e.url} target="_blank" rel="noreferrer">{L[e.kind]}</a> · {e.checkedOn?`${L.checked} ${e.checkedOn}`:L.unchecked}<p>{e.note}</p></article>)}
    {editable&&<div className="grid lg:grid-cols-2 gap-5">
      <form onSubmit={e=>{e.preventDefault();void act(()=>api(`/api/source-access/${entry.id}/assessments`,{sourceHash:row.sourceHash,previousId:row.access?.id??null,decision:{...decision,validUntil:until?new Date(`${until}Z`).toISOString():null}}),L.saved);}}><fieldset disabled={busy} className="space-y-3"><legend className="font-semibold">{L.decision}</legend>
        <label className="block">{L.status}<select aria-label={L.status} className={formClass} value={decision.status} onChange={e=>setDecision({...decision,status:e.target.value as AccessDecision['status']})}>{AccessStatus.options.map(s=><option key={s} value={s}>{states[s]}</option>)}</select></label>
        <label className="block">{L.decisionScope}<select aria-label={L.decisionScope} className={formClass} value={decision.scope} onChange={e=>setDecision({...decision,scope:e.target.value as AccessDecision['scope']})}><option value="catalog_only">{L.catalog_only}</option>{row.source.adapter?.implemented&&<option value="public_adapter">{L.public_adapter}</option>}</select></label>
        <label className="block">{L.basis}<textarea className={formClass} required minLength={10} maxLength={4000} value={decision.basis} onChange={e=>setDecision({...decision,basis:e.target.value})}/></label><label className="block">{L.reference}<input className={formClass} required maxLength={2000} value={decision.reference} onChange={e=>setDecision({...decision,reference:e.target.value})}/></label>
        <label className="block">{L.validUntil}<input className={formClass} type="datetime-local" value={until} onChange={e=>setUntil(e.target.value)}/></label><p className="text-xs text-slate-600">{L.decisionNote}</p><button className={buttonClass}>{L.save}</button>
      </fieldset></form>
      <form onSubmit={e=>{e.preventDefault();void act(async()=>{const result=await api(`/api/source-access/${entry.id}/drafts`,{sourceHash:row.sourceHash,request});setDraft(result.draft);setRevision(r=>r+1);},L.unsent);}}><fieldset disabled={busy} className="space-y-3"><legend className="font-semibold">{L.draft}</legend><p className="text-sm">{L.draftNote}</p>
        {(['purpose','data','operations','retention','applicant'] as const).map(k=><label key={k} className="block">{L[k]}<textarea className={formClass} required minLength={k==='purpose'?10:k==='applicant'?2:3} maxLength={k==='retention'?1000:k==='applicant'?500:2000} value={request[k]} onChange={e=>setRequest({...request,[k]:e.target.value})}/></label>)}
        <label className="block">{L.commercial}<select aria-label={L.commercial} className={formClass} value={request.commercial} onChange={e=>setRequest({...request,commercial:e.target.value as SourceRequest['commercial']})}>{Object.entries(commercial).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><button className={buttonClass}>{L.makeDraft}</button>
      </fieldset></form>
    </div>}
    {draft&&<article className="bg-slate-50 p-3 space-y-2"><p>{L.unsent}</p><pre className="whitespace-pre-wrap break-words text-sm">{draft.text}</pre><button className="underline" onClick={()=>download(`source-request-${entry.id}.txt`,draft.text,'text/plain')}>{L.downloadDraft}</button></article>}
    <SourceHistory key={revision} sourceId={entry.id} profile={profile}/>
    <details><summary>{L.debug}</summary><pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify({sourceHash:row.sourceHash,accessHash:row.access?.contentHash??null,source:row.source},null,2)}</pre></details>
  </section>;
}
type HistoryPage = {
  history: AccessRevision[];
  drafts: AccessRequestDraft[];
  nextHistoryCursor: string | null;
  nextDraftCursor: string | null;
};
type HistoryStream = 'initial' | 'history' | 'drafts';

function appendNewRows<T extends { id: string }>(current: T[], next: T[]) {
  const seen = new Set(current.map(row => row.id));
  const result = [...current];
  for (const row of next) {
    if (!seen.has(row.id)) {
      result.push(row);
      seen.add(row.id);
    }
  }
  return result;
}

function SourceHistory({ sourceId, profile }: { sourceId: string; profile: SourceAccessProfile }) {
  const { t, L, states, errorText } = useCatalogText(profile);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [requests, setRequests] = useState<Partial<Record<HistoryStream, { loading: boolean; error?: unknown }>>>({});
  const active = useRef(true);
  const pending = useRef(new Set<HistoryStream>());

  async function load(stream: HistoryStream, cursor?: string) {
    if (!active.current || pending.current.has(stream)) return;
    pending.current.add(stream);
    setRequests(current => ({ ...current, [stream]: { loading: true } }));
    const query = cursor === undefined ? '' : '?' + new URLSearchParams({
      [stream === 'history' ? 'historyCursor' : 'draftCursor']: cursor,
    }).toString();
    try {
      const result = await api<HistoryPage>(`/api/source-access/${encodeURIComponent(sourceId)}/history${query}`);
      if (!active.current) return;
      setPage(current => {
        if (stream === 'initial') return {
          ...result, history: appendNewRows([], result.history), drafts: appendNewRows([], result.drafts),
        };
        if (!current) return current;
        if (stream === 'history') return {
          ...current, history: appendNewRows(current.history, result.history), nextHistoryCursor: result.nextHistoryCursor,
        };
        return { ...current, drafts: appendNewRows(current.drafts, result.drafts), nextDraftCursor: result.nextDraftCursor };
      });
      setRequests(current => ({ ...current, [stream]: { loading: false } }));
    } catch (error) {
      if (active.current) setRequests(current => ({ ...current, [stream]: { loading: false, error } }));
    } finally {
      pending.current.delete(stream);
    }
  }

  // This component is remounted for a source, session, assessment or saved-draft change.
  useEffect(() => {
    active.current = true;
    void load('initial');
    return () => { active.current = false; };
  }, []);

  function pageError(stream: HistoryStream) {
    const reason = requests[stream]?.error;
    return reason !== undefined && <p role="alert">{t('page_load_failed', { reason: errorText(reason) })}</p>;
  }
  return <details>
    <summary>{L.history}</summary>
    {pageError('initial')}
    {requests.initial?.error !== undefined &&
      <button type="button" className="underline" onClick={() => void load('initial')}>{t('retry_history')}</button>}
    {requests.initial?.loading && <p role="status">{t('label_loading')}</p>}
    {page?.history.map(r => <article key={r.id} className="border-t py-2 text-sm break-words">
      <b>{states[r.decision.status]}</b> · {r.createdAt}<p>{r.decision.basis}</p><p>{r.decision.reference}</p>
      <details><summary>{L.debug}</summary><pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(r,null,2)}</pre></details>
    </article>)}
    {pageError('history')}
    {page?.nextHistoryCursor && <button type="button" className="underline" disabled={requests.history?.loading}
      onClick={() => void load('history', page.nextHistoryCursor!)}>{t('load_more_assessments')}</button>}
    {page?.drafts.map(d => <article key={d.id} className="border-t py-2 text-sm">
      <p>{L.unsent} · {d.createdAt}</p>
      <button type="button" className="underline" onClick={() => download(`source-request-${sourceId}-${d.id}.txt`,d.text,'text/plain')}>{L.downloadDraft}</button>
    </article>)}
    {pageError('drafts')}
    {page?.nextDraftCursor && <button type="button" className="underline" disabled={requests.drafts?.loading}
      onClick={() => void load('drafts', page.nextDraftCursor!)}>{t('load_more_drafts')}</button>}
  </details>;
}
function CandidateForm({profile,busy,act}:{profile:SourceAccessProfile}&Actions){
  const {L,families,channels}=useCatalogText(profile),[candidate,setCandidate]=useState<SourceCandidate>({label:'',homepage:'',family:'community',channels:['manual'],description:''});
  return <details className={sectionClass}><summary>{L.addCandidate}</summary><p className="text-sm">{L.customNote}</p><form onSubmit={e=>{e.preventDefault();void act(async()=>{await api('/api/source-access/candidates',candidate);setCandidate({...candidate,label:'',homepage:'',description:''});},L.added);}}><fieldset disabled={busy} className="space-y-3">
    <label className="block">{L.label}<input className={formClass} required minLength={2} maxLength={160} value={candidate.label} onChange={e=>setCandidate({...candidate,label:e.target.value})}/></label><label className="block">{L.homepage}<input className={formClass} type="url" required maxLength={2000} value={candidate.homepage} onChange={e=>setCandidate({...candidate,homepage:e.target.value})}/></label>
    <label className="block">{L.family}<select aria-label={L.family} className={formClass} value={candidate.family} onChange={e=>setCandidate({...candidate,family:e.target.value as SourceCandidate['family']})}>{Object.entries(families).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    <fieldset><legend>{L.channel}</legend><div className="flex flex-wrap gap-3">{Object.entries(channels).map(([id,label])=><label key={id}><input type="checkbox" checked={candidate.channels.includes(id as any)} onChange={e=>setCandidate({...candidate,channels:e.target.checked?[...candidate.channels,id as any]:candidate.channels.filter(c=>c!==id)})}/> {label}</label>)}</div></fieldset>
    <label className="block">{L.description}<textarea className={formClass} required minLength={10} maxLength={2000} value={candidate.description} onChange={e=>setCandidate({...candidate,description:e.target.value})}/></label><button className={buttonClass}>{L.add}</button>
  </fieldset></form></details>;
}
