import {useEffect, useState} from 'react';
import type {FormEvent, ReactNode} from 'react';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {apiHeaders} from './apiHeaders';
import {Activity, ArrowUpRight, Boxes, ChartNoAxesColumnIncreasing, ChevronRight, CircleAlert,
  ClipboardList, Download, Gauge, LogIn, LogOut, Map, Menu, Radio, Route, Search, Settings, Truck} from 'lucide-react';

type Page = 'dashboard' | 'routes' | 'dispatch' | 'orders' | 'access' | 'fleet' | 'analytics' | 'admin' | 'login';
type Role = 'CITIZEN' | 'PARTNER' | 'OFFICER' | 'ADMIN';
type Kind = 'ORDER' | 'INCIDENT' | 'VEHICLE' | 'WAREHOUSE' | 'ROAD';
type User = {id: string; email: string; role: Role};
type Session = {user: User; token: string};
type Row = {id: string; kind: Kind; title: string; location: string; notes: string; status: string;
  priority: number; longitude?: number; latitude?: number; created_at: string; updated_at: string};
type Event = {event: string; detail: string; occurred_at: string};
type Daily = {day: string; orders: number; incidents: number};
type Summary = {active_deliveries: number; delivered: number; cancelled: number; emergency_requests: number;
  available_vehicles: number; open_warehouses: number; daily: Daily[]};
type Dataset = {datasetId: string; datasetName: string; version: string; recordCount: number; processingDate: string};
type RoadReport = Pick<Row,'id' | 'title' | 'location' | 'status' | 'updated_at'>;
const nav = [
  {id:'dashboard', label:'Overview', icon:Gauge}, {id:'routes', label:'Smart routes', icon:Route},
  {id:'dispatch', label:'Dispatch', icon:Radio}, {id:'orders', label:'Orders', icon:ClipboardList},
  {id:'access', label:'Accessibility', icon:Map}, {id:'fleet', label:'Fleet & warehouses', icon:Truck},
  {id:'analytics', label:'Analytics', icon:ChartNoAxesColumnIncreasing}, {id:'admin', label:'Administration', icon:Settings},
] as const;
const roles: Record<Role,string> = {CITIZEN:'Citizen', PARTNER:'Logistics partner', OFFICER:'Emergency officer', ADMIN:'Administrator'};
const kinds: Record<Kind,{title:string; single:string; statuses:string[]}> = {
  ORDER:{title:'Orders', single:'order', statuses:['QUEUED','IN_TRANSIT','DELIVERED','CANCELLED']},
  INCIDENT:{title:'Incident queue',single:'incident report',statuses:['REPORTED','ACKNOWLEDGED','ASSIGNED','RESOLVED']},
  VEHICLE:{title:'Vehicle board',single:'vehicle',statuses:['AVAILABLE','ON_ROUTE','OFFLINE','MAINTENANCE']},
  WAREHOUSE:{title:'Warehouse directory',single:'warehouse',statuses:['OPEN','AT_CAPACITY','CLOSED']},
  ROAD:{title:'Road conditions',single:'road observation',statuses:['UNDER_REVIEW','CAUTION','CLOSED','CLEARED']},
};
const number = new Intl.NumberFormat('en-IN');
const label = (value:string) => value.replaceAll('_',' ').toLowerCase().replace(/^./,(c)=>c.toUpperCase());
const date = (value:string) => new Date(value).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'});
const roleCanEdit = (role:Role, kind:Kind) => role==='ADMIN' || role==='OFFICER' && ['INCIDENT','ROAD'].includes(kind)
  || role==='PARTNER' && ['ORDER','VEHICLE','WAREHOUSE'].includes(kind);
function allowedNext(row:Row) {
  const {kind,status}=row;
  if (kind==='ORDER') return status==='QUEUED' ? ['IN_TRANSIT','CANCELLED'] : status==='IN_TRANSIT' ? ['DELIVERED','CANCELLED'] : [];
  if (kind==='INCIDENT') return kinds.INCIDENT.statuses.slice(kinds.INCIDENT.statuses.indexOf(status)+1,kinds.INCIDENT.statuses.indexOf(status)+2);
  if (kind==='ROAD') return status==='CLEARED' ? [] : ['CAUTION','CLOSED','CLEARED'].filter(next=>next!==status);
  return kinds[kind].statuses.filter(next=>next!==status);
}
async function api<T>(path:string,token?:string,method='GET',data?:unknown):Promise<T> {
  const headers=new Headers(apiHeaders());
  if(token) headers.set('Authorization','Bearer '+token);
  if(data!==undefined) headers.set('Content-Type','application/json');
  const response=await fetch(path,{method,headers,body:data!==undefined ? JSON.stringify(data) : undefined,cache:'no-store'});
  if(!response.ok) {
    const body=await response.json().catch(()=>null);
    throw new Error(body?.detail ?? (response.status===429 ? 'Too many requests. Try again shortly.' : 'Request failed (HTTP '+response.status+').'));
  }
  const body=await response.text();
  return body ? JSON.parse(body) as T : undefined as T;
}
function getPage():Page {
  const selected=new URLSearchParams(location.search).get('view');
  if(selected==='login' || nav.some(item=>item.id===selected)) return selected as Page;
  return location.hash.startsWith('#origin=') ? 'routes' : 'dashboard';
}
function storedToken() { try {return sessionStorage.getItem('ner-workspace-token') ?? undefined;} catch {return undefined;} }
function persist(token?:string) {
  try {if(token) sessionStorage.setItem('ner-workspace-token',token); else sessionStorage.removeItem('ner-workspace-token');} catch {}
}
function saveCsv(name:string,rows:(string|number)[][]) {
  const csv=rows.map(row=>row.map(value=>{
    const text=String(value);
    const safe=typeof value==='string' && /^[\s]*[=+\-@]/.test(text) ? "'"+text : text;
    return '"'+safe.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a'); link.href=url; link.download=name; link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function PageTitle({eyebrow,title,detail,action}:{eyebrow:string;title:string;detail:string;action?:ReactNode}) {
  return <header className="ops-heading"><div><div className="ops-kicker">{eyebrow}</div><h1>{title}</h1><p>{detail}</p></div>{action}</header>;
}
function Badge({value}:{value:string}) {
  const semantic=['DELIVERED','RESOLVED','AVAILABLE','OPEN','CLEARED'].includes(value) ? 'good'
    : ['CLOSED','CANCELLED','OFFLINE'].includes(value) ? 'critical'
    : ['CAUTION','MAINTENANCE','AT_CAPACITY'].includes(value) ? 'warn' : 'neutral';
  return <span className={'ops-badge '+semantic}><span aria-hidden="true"/>{label(value)}</span>;
}
function Gate({go,children}:{go:()=>void;children:ReactNode}) {
  return <div className="ops-card ops-empty"><LogIn size={22}/><p>{children}</p><button className="ops-primary" onClick={go}>Sign in</button></div>;
}
function Login({setSession,openMap}:{setSession:(session:Session)=>void;openMap:()=>void}) {
  const [register,setRegister]=useState(false);
  const action=useMutation({mutationFn:(values:{email:string;password:string})=> api<Session>('/api/auth/'+(register?'register':'login'),undefined,'POST',values),onSuccess:setSession});
  function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    action.mutate({email:String(form.get('email')),password:String(form.get('password'))});
  }
  return <section className="ops-login">
    <div className="ops-login-intro"><div className="ops-kicker">NER Logistics Intelligence</div><h1>Plan routes.<br/>Understand access.</h1><p>One workspace for road intelligence, dispatch, orders and fleet coordination across Northeast India.</p><button onClick={openMap}>Open public explorer <ArrowUpRight size={15}/></button></div>
    <form className="ops-card ops-form" onSubmit={submit}><h2>{register?'Create a citizen account':'Sign in to the workspace'}</h2>
      <label>Email<input name="email" type="email" required maxLength={200} autoComplete="username"/></label>
      <label>Password<input name="password" type="password" required minLength={register?12:undefined} maxLength={128} autoComplete={register?'new-password':'current-password'}/></label>
      {action.isError && <p role="alert">{action.error.message}</p>}
      <button className="ops-primary" disabled={action.isPending}>{action.isPending?'Please wait…':register?'Create account':'Sign in'}</button>
      <button type="button" onClick={()=>{action.reset();setRegister(!register);}}>{register?'Use an existing account':'Create a citizen account'}</button>
    </form>
  </section>;
}
function Overview({summary,datasets,roads,go}:{summary?:Summary;datasets?:Dataset[];roads:RoadReport[];go:(page:Page)=>void}) {
  const closed=summary ? summary.delivered+summary.cancelled : 0;
  const kpis=[['Active deliveries',summary?.active_deliveries,'orders'],['Open incidents',summary?.emergency_requests,'dispatch'],
    ['Vehicles available',summary?.available_vehicles,'fleet'],['Order success rate',closed && summary ? Math.round(100*summary.delivered/closed)+'%' : undefined,'analytics'],
    ['Road segments',datasets?.find(d=>d.datasetId==='osm-northeast-roads')?.recordCount,'routes']] as const;
  return <div className="ops-content">
    <PageTitle eyebrow="Regional overview" title="Northeast India" detail="Road intelligence and operational activity in one workspace."
      action={<button className="ops-primary" onClick={()=>go('routes')}>Plan a route <ChevronRight size={16}/></button>}/>
    <div className="ops-kpis">{kpis.map(([name,value,target])=><button key={name} className="ops-card ops-kpi" onClick={()=>go(target)}>
      <span>{name}</span><strong>{typeof value==='number'?number.format(value):value??'—'}</strong><ChevronRight size={15}/>
    </button>)}</div>
    <div className="ops-grid">
      <section className="ops-card ops-callout"><div className="ops-kicker">Road coverage</div><h2>District road access</h2>
        <p>Analyze mapped road length, compare districts, and inspect the road-class breakdown.</p>
        <button onClick={()=>go('access')}>Open accessibility map <ArrowUpRight size={15}/></button>
      </section>
      <section className="ops-card"><h2><CircleAlert size={17}/> Road condition reports</h2>
        {roads.length ? <ul className="ops-feed">{roads.slice(0,6).map(road=><li key={road.id}><Badge value={road.status}/><b>{road.title}</b><span>{road.location} · {date(road.updated_at)}</span></li>)}</ul>
          : <p>No published road condition reports are listed.</p>}
        <p className="ops-muted">Reports are entered by authorized operators.</p>
      </section>
    </div>
  </div>;
}
function RecordWorkspace({kind,token,user}:{kind:Kind;token:string;user:User}) {
  const cache=useQueryClient();
  const [search,setSearch]=useState('');
  const [filter,setFilter]=useState('');
  const [selected,setSelected]=useState<string>();
  const [adding,setAdding]=useState(false);
  const data=useQuery({queryKey:['operations',kind,token],queryFn:()=>api<Row[]>('/api/ops/records/'+kind,token),refetchInterval:15000});
  const selectedRow=data.data?.find(row=>row.id===selected);
  const timeline=useQuery({queryKey:['timeline',selectedRow?.id,token],enabled:!!selectedRow,
    queryFn:()=>api<Event[]>('/api/ops/timeline/'+selectedRow?.id,token)});
  const edit=roleCanEdit(user.role,kind);
  const refresh=()=>{void cache.invalidateQueries({queryKey:['operations']});void cache.invalidateQueries({queryKey:['timeline']});
    void cache.invalidateQueries({queryKey:['summary']});void cache.invalidateQueries({queryKey:['conditions']});};
  const create=useMutation({mutationFn:(record:unknown)=>api<{id:string}>('/api/ops/records/'+kind,token,'POST',record),
    onSuccess:(result)=>{setAdding(false);setSelected(result.id);refresh();}});
  const update=useMutation({mutationFn:(change:{id:string;status:string;note:string})=>api<void>('/api/ops/status/'+change.id,token,'PATCH',{status:change.status,note:change.note}),onSuccess:refresh});
  const rows=(data.data??[]).filter(row=>(!filter||row.status===filter) && (row.title+' '+row.location).toLowerCase().includes(search.trim().toLowerCase()));
  function add(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); const form=new FormData(e.currentTarget);
    const coordinates=(key:string)=> {const value=String(form.get(key)??'').trim();return value ? Number(value):undefined;};
    create.mutate({title:form.get('title'),location:form.get('location'),notes:form.get('notes'),priority:Number(form.get('priority')),
      longitude:coordinates('longitude'),latitude:coordinates('latitude')});
  }
  return <>
    <div className="ops-filters"><label className="ops-search"><Search size={16}/><input aria-label="Search records" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search title or location"/></label>
      <select aria-label="Filter by status" value={filter} onChange={e=>setFilter(e.target.value)}><option value="">All statuses</option>{kinds[kind].statuses.map(status=><option key={status} value={status}>{label(status)}</option>)}</select>
      {(edit||kind==='INCIDENT')&&<button className="ops-primary" aria-expanded={adding} onClick={()=>{setAdding(!adding);create.reset();}}>{adding?'Close form':'New '+kinds[kind].single}</button>}
    </div>
    {adding&&<form className="ops-card ops-form ops-create" onSubmit={add}>
      <h2>New {kinds[kind].single}</h2><div className="ops-form-grid">
      <label>Title<input required name="title" maxLength={120}/></label><label>Location<input required name="location" maxLength={120}/></label>
      <label>Priority<select name="priority" defaultValue="2"><option value="1">1 · Routine</option><option value="2">2 · Standard</option><option value="3">3 · Urgent</option><option value="4">4 · Critical</option></select></label>
      <label>Longitude (optional)<input name="longitude" type="number" step="any" min="87" max="98"/></label>
      <label>Latitude (optional)<input name="latitude" type="number" step="any" min="21" max="30.5"/></label></div>
      <label>Notes<textarea name="notes" rows={3} maxLength={1200}/></label>
      {create.isError&&<p role="alert">{create.error.message}</p>}<button className="ops-primary" disabled={create.isPending}>{create.isPending?'Saving…':'Create '+kinds[kind].single}</button>
    </form>}
    <div className={'ops-record-layout'+(selectedRow?' with-detail':'')}>
      <section className="ops-card ops-table-card">
        <div className="ops-table-title"><h2>{kinds[kind].title}</h2><span>{rows.length} records</span></div>
        {data.isPending&&<p className="ops-empty" role="status">Loading records…</p>}
        {data.isError&&<p className="ops-empty" role="alert">{data.error.message} <button onClick={()=>data.refetch()}>Retry</button></p>}
        {data.isSuccess&&(!rows.length?<p className="ops-empty">No records match this view.</p>:<div className="ops-table-scroll"><table><thead><tr>
          <th>Record</th><th>Location</th><th>Priority</th><th>Status</th><th>Updated (IST)</th></tr></thead><tbody>{rows.map(row=><tr key={row.id} data-selected={row.id===selected}>
            <td><button className="ops-row-link" onClick={()=>{setSelected(row.id);update.reset();}}>{row.title}</button></td><td>{row.location}</td>
            <td><span className={'ops-priority p'+row.priority}>P{row.priority}</span></td><td><Badge value={row.status}/></td><td>{date(row.updated_at)}</td>
          </tr>)}</tbody></table></div>)}
      </section>
      {selectedRow&&<aside className="ops-card ops-details"><button onClick={()=>setSelected(undefined)}>Close details</button>
        <h2>{selectedRow.title}</h2><Badge value={selectedRow.status}/><p>{selectedRow.location}</p>
        {selectedRow.longitude!=null&&<p className="ops-coordinates">{selectedRow.latitude}, {selectedRow.longitude}</p>}
        {selectedRow.notes&&<p>{selectedRow.notes}</p>}
        {edit&&allowedNext(selectedRow).length>0&&<form className="ops-form" key={selectedRow.id+selectedRow.status} onSubmit={e=>{
          e.preventDefault();const form=new FormData(e.currentTarget);update.mutate({id:selectedRow.id,status:String(form.get('status')),note:String(form.get('note'))});
        }}><label>Next status<select name="status">{allowedNext(selectedRow).map(status=><option key={status} value={status}>{label(status)}</option>)}</select></label>
          <label>{kind==='INCIDENT'?'Update note or assigned team':'Update note'}<textarea name="note" maxLength={1200} rows={2}/></label>
          <button className="ops-primary" disabled={update.isPending}>{update.isPending?'Updating…':'Update status'}</button>
          {update.isError&&<p role="alert">{update.error.message}</p>}
        </form>}
        <h3>Activity timeline</h3>
        {timeline.isError&&<p role="alert">{timeline.error.message}</p>}
        {timeline.isPending&&<p role="status">Loading activity…</p>}
        <ol className="ops-timeline">{timeline.data?.map((event,index)=><li key={event.occurred_at+index}><b>{label(event.event)}</b><time>{date(event.occurred_at)}</time>{event.detail&&<p>{event.detail}</p>}</li>)}</ol>
      </aside>}
    </div>
  </>;
}
function Analytics({summary}:{summary:Summary|undefined}) {
  const daily=summary?.daily??[];
  const max=Math.max(1,...daily.map(day=>day.orders+day.incidents));
  return <div className="ops-content"><PageTitle eyebrow="Performance" title="Analytics" detail="Order and incident activity over the last 30 days."
    action={<button disabled={!daily.length} onClick={()=>saveCsv('ner-logix-activity.csv',[['Date (IST)','Orders','Incidents'],...daily.map(day=>[day.day,day.orders,day.incidents])])}><Download size={16}/> Export CSV</button>}/>
    <section className="ops-card"><h2>Daily activity</h2>{daily.length?<div className="ops-chart">{daily.map(day=><div key={day.day}>
      <span>{day.day}</span><meter min={0} max={max} value={day.orders+day.incidents} aria-label={day.day+' total activity'}/><span>{day.orders} orders · {day.incidents} incidents</span></div>)}</div>:<p>No activity has been recorded for this period.</p>}</section></div>;
}
function Admin({token,datasets}:{token:string;datasets:Dataset[]}) {
  const cache=useQueryClient();
  const users=useQuery({queryKey:['admin-users',token],queryFn:()=>api<(User&{created_at:string})[]>('/api/ops/admin/users',token)});
  const update=useMutation({mutationFn:(change:{id:string;role:Role})=>api<void>('/api/ops/admin/users/'+change.id,token,'PATCH',{role:change.role}),
    onSuccess:()=>{void cache.invalidateQueries({queryKey:['admin-users']});}});
  return <div className="ops-content"><PageTitle eyebrow="Configuration" title="Administration" detail="Manage workspace roles and review the active geospatial datasets."/>
    <div className="ops-grid"><section className="ops-card"><h2><Settings size={17}/> User roles</h2>
      {users.isError&&<p role="alert">{users.error.message}</p>}{update.isError&&<p role="alert">{update.error.message}</p>}
      {users.isPending&&<p role="status">Loading accounts…</p>}
      <div className="ops-table-scroll"><table><thead><tr><th>Account</th><th>Role</th><th>Action</th></tr></thead>
      <tbody>{users.data?.map(user=><tr key={user.id}><td>{user.email}</td><td>{roles[user.role]}</td><td><form className="ops-inline" onSubmit={e=>{
        e.preventDefault();const form=new FormData(e.currentTarget);update.mutate({id:user.id,role:form.get('role') as Role});
      }}><select name="role" aria-label={'Role for '+user.email} defaultValue={user.role}>{Object.entries(roles).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select><button disabled={update.isPending}>Apply</button></form></td></tr>)}</tbody></table></div>
    </section><section className="ops-card"><h2><Boxes size={17}/> Active graph and boundaries</h2><ul className="ops-feed">{datasets.map(d=><li key={d.datasetId}><b>{d.datasetName}</b><span>{number.format(d.recordCount)} records · {date(d.processingDate)}</span><code>{d.version}</code></li>)}</ul></section></div>
    <RecordWorkspace key="road" kind="ROAD" token={token} user={{id:'',email:'',role:'ADMIN'}}/>
  </div>;
}
export function Workspace({explorer}:{explorer:(view:'routes'|'access')=>ReactNode}) {
  const [page,setPage]=useState<Page>(getPage);
  const [token,setToken]=useState(storedToken);
  const [menu,setMenu]=useState(false);
  const [fleet,setFleet]=useState<Kind>('VEHICLE');
  const [dispatch,setDispatch]=useState<Kind>('INCIDENT');
  const me=useQuery({queryKey:['workspace-user',token],queryFn:()=>api<User>('/api/auth/me',token),enabled:!!token,retry:false});
  const user=me.data;
  const summary=useQuery({queryKey:['summary',token],queryFn:()=>api<Summary>('/api/ops/summary',token),enabled:!!user,refetchInterval:15000});
  const datasets=useQuery({queryKey:['ops-datasets'],queryFn:()=>api<Dataset[]>('/api/datasets')});
  const roads=useQuery({queryKey:['conditions'],queryFn:()=>api<RoadReport[]>('/api/road-conditions'),refetchInterval:30000});
  useEffect(()=>{const change=()=>setPage(getPage());window.addEventListener('popstate',change);return()=>window.removeEventListener('popstate',change);},[]);
  function go(target:Page) {
    const url=new URL(location.href);url.searchParams.set('view',target);
    if(target!=='routes')url.hash='';
    history.pushState(null,'',url);
    setPage(target);setMenu(false);window.scrollTo(0,0);
  }
  const signin=()=>go('login');
  const logout=async()=>{if(token) await api('/api/auth/logout',token,'POST').catch(()=>null);persist();setToken(undefined);go('dashboard');};
  const gated=(message:string,content:ReactNode)=>user?content:<Gate go={signin}>{message}</Gate>;
  return <div className="ops-shell">
    <aside className={'ops-sidebar'+(menu?' is-open':'')}>
      <button className="ops-brand" onClick={()=>go('dashboard')}><span><Map size={19}/></span><b>NER LOGIX <em>AI</em></b></button>
      <nav aria-label="Main navigation">{nav.map(({id,label:text,icon:Icon})=><button key={id} aria-current={page===id?'page':undefined} onClick={()=>go(id)}><Icon size={17}/>{text}</button>)}</nav>
      <div className="ops-sidebar-foot">{user?<button onClick={logout}><LogOut size={16}/> Sign out</button>:<button onClick={signin}><LogIn size={16}/> Sign in</button>}</div>
    </aside>
    <div className="ops-stage">
      <header className="ops-top"><button className="ops-menu" aria-expanded={menu} aria-label="Toggle navigation" onClick={()=>setMenu(!menu)}><Menu size={20}/></button>
        <div><span>NER Workspace</span><ChevronRight size={13}/><b>{nav.find(item=>item.id===page)?.label??'Sign in'}</b></div>
        <div className="ops-account">{user?<span>{roles[user.role]}</span>:<button onClick={signin}><LogIn size={14}/> Sign in</button>}</div>
      </header>
      {page==='login'&&<Login setSession={session=>{persist(session.token);setToken(session.token);go('dashboard');}} openMap={()=>go('routes')}/>}
      {page==='dashboard'&&<Overview summary={summary.data} datasets={datasets.data} roads={roads.data??[]} go={go}/>}
      {(page==='routes'||page==='access')&&<div className="regional-explorer">{explorer(page)}</div>}
      {page==='dispatch'&&<div className="ops-content"><PageTitle eyebrow="Operations" title="Emergency dispatch" detail="Review reports in priority order and track acknowledgement, assignment, and resolution."/>
        {gated('Sign in to submit or review incident reports.',user&&token&&<>
          {(user.role==='OFFICER'||user.role==='ADMIN')&&<div className="ops-tabs"><button aria-pressed={dispatch==='INCIDENT'} onClick={()=>setDispatch('INCIDENT')}><Radio size={15}/> Incident queue</button><button aria-pressed={dispatch==='ROAD'} onClick={()=>setDispatch('ROAD')}><Activity size={15}/> Road conditions</button></div>}
          <RecordWorkspace key={dispatch} kind={dispatch} token={token} user={user}/></>)}
      </div>}
      {page==='orders'&&<div className="ops-content"><PageTitle eyebrow="Operations" title="Orders management" detail="Review delivery status and order activity."/>
        {gated('Sign in to access order records.',user&&token&&<RecordWorkspace kind="ORDER" token={token} user={user}/>)}</div>}
      {page==='fleet'&&<div className="ops-content"><PageTitle eyebrow="Operations" title="Fleet & warehouses" detail="Manage manually reported fleet availability and warehouse status."/>
        {gated('Sign in to access assets.',user&&token&&<><div className="ops-tabs"><button aria-pressed={fleet==='VEHICLE'} onClick={()=>setFleet('VEHICLE')}><Truck size={15}/> Vehicles</button><button aria-pressed={fleet==='WAREHOUSE'} onClick={()=>setFleet('WAREHOUSE')}><Boxes size={15}/> Warehouses</button></div>
          <RecordWorkspace key={fleet} kind={fleet} token={token} user={user}/></>)}</div>}
      {page==='analytics'&&(user?<Analytics summary={summary.data}/>:<div className="ops-content"><PageTitle eyebrow="Performance" title="Analytics" detail="Activity trends and exports."/><Gate go={signin}>Sign in to view workspace activity and export reports.</Gate></div>)}
      {page==='admin'&&(token&&user?.role==='ADMIN'?<Admin token={token} datasets={datasets.data??[]}/>:<div className="ops-content"><PageTitle eyebrow="Configuration" title="Administration" detail="Workspace roles, road updates, and data provenance."/>
        {user?<p className="ops-card">Administrator access required.</p>:<Gate go={signin}>Sign in with an administrator account to continue.</Gate>}</div>)}
    </div>
  </div>;
}
