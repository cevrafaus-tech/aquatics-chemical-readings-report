/* ===== Aquatics Chemical Readings Report ===== */
const CFG=window.APP_CONFIG||{};
CFG.SUPABASE_URL=String(CFG.SUPABASE_URL||"").trim().replace(/\/+$/,"").replace(/\/(rest|auth)\/v1$/,"").replace(/\/+$/,"");
CFG.SUPABASE_ANON_KEY=String(CFG.SUPABASE_ANON_KEY||"").trim();
const APP_NAME="Aquatics Chemical Readings Report";
const ALERT_FN="swift-worker"; // name of the Edge Function in Supabase (change if you rename it)
const SHIFTS=[{k:"Morning",from:5,to:12},{k:"Noon",from:12,to:17},{k:"Night",from:17,to:24}];
const LEVELS=["Full","¾","½","¼","Empty"], LOW=["¼","Empty"];
const DEFAULT_PARAMS=[
 {key:"cl",label:"Chlorine test kit",unit:"ppm",kind:"number",min_val:1,max_val:10},
 {key:"phk",label:"pH test kit",unit:"",kind:"number",min_val:7.4,max_val:7.6},
 {key:"phc",label:"pH controller",unit:"",kind:"number",min_val:7.4,max_val:7.6},
 {key:"alk",label:"Total alkalinity",unit:"ppm",kind:"number",min_val:80,max_val:120},
 {key:"ca",label:"Calcium hardness",unit:"ppm",kind:"number",min_val:200,max_val:400},
 {key:"orp",label:"ORP",unit:"mV",kind:"number",min_val:700,max_val:850},
 {key:"inf",label:"Influent",unit:"",kind:"number"},
 {key:"eff",label:"Effluent",unit:"",kind:"number"},
 {key:"flow",label:"Flow meter",unit:"GPM",kind:"number"},
 {key:"temp",label:"Water temperature",unit:"°F",kind:"number"},
 {key:"tank",label:"Chlorine tank",unit:"",kind:"level"},
 {key:"co2",label:"CO₂ tank",unit:"",kind:"level"}];
const SHEET_LABELS={cl:"Chlorine — Test Kit",phk:"pH — Test Kit",phc:"pH — Controller",alk:"Total Alkalinity (ppm)",ca:"Calcium Hardness",orp:"ORP",inf:"Influent",eff:"Effluent",flow:"Flow Meter (GPM)",temp:"Water Temperature",tank:"Chlorine Tank / Supply Level",co2:"CO₂ Tanks / Acid Barrels — Level"};

/* ---------- storage ---------- */
const LS=(k,d)=>{try{const v=JSON.parse(localStorage.getItem("acr_"+k));return v==null?d:v}catch{return d}};
const setLS=(k,v)=>{try{localStorage.setItem("acr_"+k,JSON.stringify(v))}catch{}};
let ovr=LS("ovr",[]),params=LS("params",DEFAULT_PARAMS), facilities=LS("facilities",[]), bodies=LS("bodies",[]);
let me=LS("me",null), cache=LS("cache",{}), outbox=LS("outbox",[]);
const sb=(CFG.SUPABASE_URL&&CFG.SUPABASE_ANON_KEY&&window.supabase)?supabase.createClient(CFG.SUPABASE_URL,CFG.SUPABASE_ANON_KEY):null;

/* ---------- helpers ---------- */
const $=s=>document.querySelector(s);
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const pad=n=>String(n).padStart(2,"0");
const ymd=d=>d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());
const today=()=>ymd(new Date());
const addDays=(s,n)=>{const d=new Date(s+"T12:00");d.setDate(d.getDate()+n);return ymd(d)};
const fmtDate=(s,o)=>new Date(s+"T12:00").toLocaleDateString("en-US",o||{weekday:"short",month:"short",day:"numeric",year:"numeric"});
const mdy=s=>{const[y,m,d]=s.split("-");return `${+m}/${+d}/${y}`};
const t12=t=>{const[h,m]=t.split(":").map(Number);return (h%12||12)+":"+pad(m)+" "+(h<12?"AM":"PM")};
const t12s=t=>{const[h,m]=t.split(":").map(Number);return (h%12||12)+":"+pad(m)};
const uuid=()=>crypto.randomUUID?crypto.randomUUID():"xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,c=>{const r=Math.random()*16|0;return(c==="x"?r:r&3|8).toString(16)});
const P=k=>params.find(p=>p.key===k);
const stepOf=p=>params.indexOf(p)<6?1:2;
const isAdmin=()=>me&&me.role==="admin"&&me.status==="approved";
const approved=()=>me&&me.status==="approved";
const facName=id=>(facilities.find(f=>f.id===id)||{}).name||"";
const allBodiesOf=fid=>bodies.filter(b=>b.facility_id===fid).sort((a,b)=>a.sort-b.sort||a.id-b.id);
const bodiesOf=fid=>allBodiesOf(fid).filter(b=>b.active!==false);
const bodyName=id=>(bodies.find(b=>b.id===id)||{}).name||"Body of water";
const bodyNo=id=>{const b=bodies.find(x=>x.id===id);return b?bodiesOf(b.facility_id).findIndex(x=>x.id===id)+1:0};
function toast(t){const e=document.createElement("div");e.className="toast";e.textContent=t;document.body.appendChild(e);setTimeout(()=>e.remove(),3200)}
function eff(p,bid){
 if(!bid)return p;const b=bodies.find(x=>x.id===bid);
 const o=ovr.find(o=>o.param_key===p.key&&o.body_id===bid)||(b&&ovr.find(o=>o.param_key===p.key&&o.body_id==null&&o.facility_id===b.facility_id));
 return o?{...p,min_val:o.min_val,max_val:o.max_val}:p;
}
function rangeText(p,bid){p=eff(p,bid);
 if(p.kind==="level")return "Alert when ¼ or Empty";
 const a=p.min_val,b=p.max_val;
 if(a!=null&&b!=null)return `Ideal ${a}–${b}${p.unit?" "+p.unit:""}`;
 if(a!=null)return `Minimum ${a}`; if(b!=null)return `Maximum ${b}`;
 return "No range set";
}
function status(p,v,bid){p=eff(p,bid);
 if(v==null||v===""||v==="N/A")return null;
 if(p.kind==="level")return LOW.includes(v)?"low":null;
 const n=parseFloat(v); if(isNaN(n))return null;
 if(p.min_val!=null&&n<+p.min_val)return "low";
 if(p.max_val!=null&&n>+p.max_val)return "high";
 return null;
}
const alertText=(p,st)=>p.kind==="level"?"⚠ Low level — notify supervisor":`⚠ ${st==="low"?"Below":"Above"} range — notify supervisor`;
function rowAlerts(r){return params.map(p=>({p:eff(p,r.body_id),v:r.vals[p.key],st:status(p,r.vals[p.key],r.body_id)})).filter(x=>x.st)}
const allRows=()=>{const m={...cache};outbox.forEach(r=>m[r.id]=r);return Object.values(m)};
const rowsFor=(d,b)=>allRows().filter(r=>r.facility_id===S.fac&&r.reading_date===d&&(b==null||r.body_id===b)).sort((a,b)=>a.sample_time.localeCompare(b.sample_time)||a.body_id-b.body_id);
const isPending=r=>outbox.some(o=>o.id===r.id);

/* ---------- state ---------- */
let S={sf:"All",sb:"all",view:"home",date:today(),fac:LS("fac",null),body:null,step:1,draft:null,modal:null,user:null,online:navigator.onLine,
 auth:{mode:"login",err:"",info:"",busy:false},trend:{body:null,key:"phk",end:today()},missing:[],adm:{tab:"users",users:[],recips:[],msg:""}};

/* ---------- sync ---------- */
async function pull(fid,from,to){
 if(!sb||!navigator.onLine||!S.user||!approved()||!fid)return false;
 try{const{data,error}=await sb.from("readings").select("*").eq("facility_id",fid).gte("reading_date",from).lte("reading_date",to);
  if(error)throw error; data.forEach(r=>cache[r.id]=r); setLS("cache",cache); return true}catch(e){return false}
}
async function loadMe(){
 if(!sb||!S.user)return;
 try{const{data,error}=await sb.from("profiles").select("*").eq("id",S.user.id).single();if(error)throw error;me=data;setLS("me",me)}
 catch(e){if(!me||me.id!==S.user.id)me=null}
}
async function pullConfig(){
 if(!sb||!navigator.onLine||!approved())return;
 try{
  const a=await sb.from("parameters").select("*").order("sort"); if(!a.error&&a.data.length){params=a.data;setLS("params",params)}
  const f=await sb.from("facilities").select("*").order("name"); if(!f.error){facilities=f.data;setLS("facilities",facilities)}
  const b=await sb.from("bodies").select("*").order("sort"); if(!b.error){bodies=b.data;setLS("bodies",bodies)}
  const o=await sb.from("range_overrides").select("*"); if(!o.error){ovr=o.data;setLS("ovr",ovr)}
 }catch(e){}
 if(!facilities.find(f=>f.id===S.fac))S.fac=facilities[0]?.id??null;
 setLS("fac",S.fac);
 const bs=bodiesOf(S.fac);if(!bs.find(b=>b.id===S.body))S.body=bs[0]?.id??null;
}
async function fnError(error){let m=error.message||"error";try{const j=await error.context.json();m=j.error||j.message||m}catch{}return m}
async function notifyAlert(r){
 if(!rowAlerts(r).length)return;
 try{const{error}=await sb.functions.invoke(ALERT_FN,{body:{reading_id:r.id}});
  if(error)toast("Alert email NOT sent: "+await fnError(error))}
 catch(e){toast("Alert email NOT sent: "+e.message)}
}
async function refreshData(){
 if(!sb||!S.user||!approved()||!S.fac)return;
 const t=today();await pull(S.fac,addDays(t,-14),t);
 if(S.date<addDays(t,-14))await pull(S.fac,S.date,S.date);
 render();
}
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshData()});
let flushing=false;
async function flush(){
 if(!sb||!navigator.onLine||!outbox.length||flushing||!approved())return;
 flushing=true;
 for(const r of [...outbox]){
  const row={id:r.id,reading_date:r.reading_date,facility_id:r.facility_id,body_id:r.body_id,shift:r.shift,sample_time:r.sample_time,vals:r.vals,initials:r.initials,notes:r.notes,staff_name:r.staff_name||null};
  const{error}=await sb.from("readings").upsert(row,{onConflict:"id"});
  if(!error){cache[r.id]=row;outbox=outbox.filter(x=>x.id!==r.id);notifyAlert(r)}
  else if(error.code==="23505"){outbox=outbox.filter(x=>x.id!==r.id);toast("A sample already exists for that time and was not saved.")}
  else break;
 }
 setLS("outbox",outbox);setLS("cache",cache);flushing=false;render();
}
async function boot(){
 await loadMe();
 if(!approved()){render();return}
 await pullConfig();
 const t=today(),old=addDays(t,-45);
 Object.keys(cache).forEach(k=>{if(cache[k].reading_date<old)delete cache[k]});
 await pull(S.fac,addDays(t,-14),t);
 await flush();render();
}
async function switchFacility(id){
 S.fac=id;setLS("fac",id);const bs=bodiesOf(id);S.body=bs[0]?.id??null;S.trend.body=S.body;
 render();await pull(id,addDays(today(),-14),today());render();
}
window.addEventListener("online",()=>{S.online=true;if(S.user)boot()});
window.addEventListener("offline",()=>{S.online=false;render()});

/* ---------- draft ---------- */
function defaultShift(){const h=new Date().getHours();return h<12?"Morning":h<17?"Noon":"Night"}
function slots(shift){const s=SHIFTS.find(x=>x.k===shift);const o=[];for(let m=s.from*60;m<s.to*60;m+=15)o.push(pad(Math.floor(m/60))+":"+pad(m%60));return o}
function takenTimes(d){return new Set(allRows().filter(r=>r.facility_id===d.fac&&r.body_id===d.body&&r.reading_date===d.date&&r.shift===d.shift&&r.id!==d.id).map(r=>r.sample_time))}
function pickTime(d){
 const sl=slots(d.shift),taken=takenTimes(d),n=new Date(),nowT=pad(n.getHours())+":"+pad(Math.floor(n.getMinutes()/15)*15);
 const base=sl.includes(nowT)?nowT:sl[0];
 return taken.has(base)?(sl.find(t=>!taken.has(t))||base):base;
}
function newDraft(body){
 const d={id:uuid(),date:(S.date&&S.date<=today())?S.date:today(),fac:S.fac,body:body??S.body,shift:defaultShift(),time:"",vals:{},initials:me?.initials||LS("ini",""),notes:"",editing:false};
 d.time=pickTime(d);S.draft=d;S.step=1;S.missing=[];
}
function editDraft(r){S.draft={id:r.id,date:r.reading_date,fac:r.facility_id,body:r.body_id,shift:r.shift,time:r.sample_time,vals:{...r.vals},initials:r.initials||"",notes:r.notes||"",editing:true};S.step=1;S.missing=[];S.view="new"}

/* ---------- UI pieces ---------- */
const LOGO=`<img class="hlogo" src="logo.png" alt="City of Miami Parks &amp; Recreation" onerror="this.remove()">`;
function header(t,sub,back,logo){
 const pend=outbox.length;
 const sync=!sb?"":(!S.online?`○ Offline${pend?` · ${pend} pending`:""}`:pend?`◐ ${pend} pending`:"● Synced");
 return `<header>${back?`<button class="back" aria-label="Back" data-go="${back}">‹</button>`:""}${logo?LOGO:""}<div class="t"><h1>${t}</h1>${sub?`<small>${sub}</small>`:""}</div><div class="sync" role="status">${sync}</div></header>`;
}
function nav(a){return `<nav aria-label="Main">${[["home","Today"],["new","Record"],["sum","Summary"],["trend","Trends"]].map(([k,l])=>`<button class="${a===k?"on":""}" data-go="${k}">${l}</button>`).join("")}</nav>`}
function seg(opts,sel,attr,extra){return `<div class="seg">${opts.map((o,i)=>`<button data-${attr}="${i}" ${extra||""} class="${i===sel?"on":""}">${o}</button>`).join("")}</div>`}
function facSel(){return `<div class="field"><label for="fsel">Facility</label><select id="fsel">${facilities.map(f=>`<option value="${f.id}" ${f.id===S.fac?"selected":""}>${esc(f.name)}</option>`).join("")}</select></div>`}
function bodySel(id,val){
 const bs=bodiesOf(S.fac);
 if(!bs.length)return `<div class="notice">No bodies of water are set up for ${esc(facName(S.fac))}. Ask an administrator to add them.</div>`;
 return `<div class="bodysel"><select aria-label="Body of water" id="${id}">${bs.map((b,i)=>`<option value="${b.id}" ${b.id===val?"selected":""}>Body of water ${i+1} · ${esc(b.name)}</option>`).join("")}</select></div>`;
}
function alertList(items){return `<ul>${items.map(a=>`<li><b>${esc(a.body)}</b> · ${a.shift} ${t12(a.time)} — ${esc(a.label)}: <b>${esc(a.v)}${a.unit?" "+esc(a.unit):""}</b> (${esc(a.range)})</li>`).join("")}</ul>`}
function collectAlerts(rows){
 const out=[];rows.forEach(r=>rowAlerts(r).forEach(({p,v})=>out.push({body:bodyName(r.body_id),shift:r.shift,time:r.sample_time,label:p.label,v,unit:p.unit,range:rangeText(p)})));
 return out.sort((a,b)=>b.time.localeCompare(a.time));
}

/* ---------- views ---------- */
function vAuth(){
 if(!sb)return header("Setup needed")+`<div class="login"><div class="notice">The app is not connected to a database yet. Open <b>config.js</b> and fill in SUPABASE_URL and SUPABASE_ANON_KEY (see README).</div></div>`;
 const a=S.auth,reg=a.mode==="register";
 return header(APP_NAME,reg?"Create your staff account":"Sign in",null,true)+`<form class="login" data-form="${reg?"register":"login"}">
 ${reg?`<div class="field"><label for="nm">Full name</label><input id="nm" autocomplete="name" required></div><div class="field"><label for="in">Initials (2–4 letters)</label><input id="in" maxlength="4" autocapitalize="characters" required></div>`:""}
 <div class="field"><label for="em">Email</label><input id="em" type="email" autocomplete="username" required></div>
 <div class="field"><label for="pw">Password${reg?" (min. 8 characters)":""}</label><input id="pw" type="password" minlength="${reg?8:1}" autocomplete="${reg?"new-password":"current-password"}" required></div>
 ${a.err?`<div class="err" role="alert">${esc(a.err)}</div>`:""}${a.info?`<div class="notice" role="status">${esc(a.info)}</div>`:""}
 <button class="btn" type="submit" ${a.busy?"disabled":""}>${a.busy?"Please wait…":reg?"Create account":"Sign in"}</button>
 <button class="lnk" type="button" data-mode="${reg?"login":"register"}">${reg?"I already have an account":"New staff member? Create an account"}</button>
 <div class="muted">New accounts must be approved by an administrator before use.</div></form>`;
}
function vPending(){
 const dis=me?.status==="disabled";
 return header(APP_NAME)+`<div class="login"><div class="card"><b>${dis?"Account disabled":"Waiting for approval"}</b><p class="muted">${dis?"Your account has been disabled. Contact an administrator.":"Your account was created. An administrator must approve it before you can record readings."}</p>${me?`<div class="muted">${esc(me.full_name||"")} · ${esc(me.email||"")}</div>`:""}</div><button class="btn" data-refresh>Check approval status</button><button class="btn sec" data-signout>Sign out</button></div>`;
}
function vHome(){
 const t=today(),rows=rowsFor(t),al=collectAlerts(rows),bs=bodiesOf(S.fac);
 return header("Chemical readings",esc(facName(S.fac)),null,true)+`<main>
 <div class="card">${facSel()}<div class="muted" style="margin-top:10px">Date</div><b>${fmtDate(t,{weekday:"long",month:"long",day:"numeric",year:"numeric"})}</b></div>
 ${al.length?`<section class="alerts" aria-label="Out-of-range alerts"><h2>⚠ ${al.length} out-of-range value${al.length>1?"s":""} today</h2>${alertList(al)}<div class="muted">Notify your supervisor and follow the required corrective action.</div></section>`:""}
 <div class="muted">Take readings in the Morning, Noon and Night shifts. You can record several samples per shift.</div>
 ${bs.length?bs.map((b,i)=>{const br=rows.filter(r=>r.body_id===b.id),na=collectAlerts(br).length;return `<button class="card bodycard" data-open="${b.id}"><div><div class="muted">Body of water ${i+1}</div><b>${esc(b.name)}</b>${na?`<span class="badge">⚠ ${na}</span>`:""}</div><div class="row">${SHIFTS.map(s=>{const c=br.filter(r=>r.shift===s.k).length;return `<div class="chip ${c?"ok":""}">${c?"✓ ":""}${s.k}${c?` · ${c}`:""}</div>`}).join("")}</div></button>`}).join(""):`<div class="notice">No bodies of water are set up for this facility yet.${isAdmin()?" Add them in Admin.":" Ask an administrator."}</div>`}
 <button class="btn sec" data-go="report">Daily log report (PDF)</button>
 ${isAdmin()?`<button class="btn sec" data-go="admin">Admin</button>`:""}
 <div class="muted" style="text-align:center">${esc(me?.full_name||"")} · ${esc(me?.role||"")}</div>
 <button class="btn sec" data-signout>Sign out</button></main>`+nav("home");
}
function fieldNum(p,d){
 const v=d.vals[p.key],na=v==="N/A",st=status(p,v,d.body),miss=S.missing.includes(p.key);
 return `<div class="field ${st?"bad":""} ${miss?"missing":""}" id="fld_${p.key}"><label for="f_${p.key}">${esc(p.label)}</label><div class="hint">${rangeText(p,d.body)}</div><div class="inp"><div class="box ${na?"dis":""}"><input id="f_${p.key}" data-k="${p.key}" inputmode="decimal" autocomplete="off" value="${na?"":esc(v)}" ${na?"disabled":""} placeholder="${na?"N/A":"0"}"><span>${esc(p.unit)}</span></div><button class="na ${na?"on":""}" data-na="${p.key}" aria-pressed="${na}" aria-label="Mark ${esc(p.label)} as N/A">N/A</button></div><div class="al" id="al_${p.key}" role="status">${st?alertText(p,st):""}</div></div>`;
}
function fieldLev(p,d){
 const v=d.vals[p.key],st=status(p,v,d.body),miss=S.missing.includes(p.key),na=v==="N/A";
 return `<div class="field ${st?"bad":""} ${miss?"missing":""}" id="fld_${p.key}"><div class="lbl">${esc(p.label)} level</div><div class="hint">${rangeText(p,d.body)}</div><div class="inp"><div style="flex:1">${seg(LEVELS,na?-1:LEVELS.indexOf(v),"lev",`data-k="${p.key}"`)}</div><button class="na ${na?"on":""}" data-na="${p.key}" aria-pressed="${na}" aria-label="Mark ${esc(p.label)} as N/A">N/A</button></div><div class="al" role="status">${st?alertText(p,st):""}</div></div>`;
}
function vNew(){
 const d=S.draft;
 if(!d)return vHome();
 const taken=takenTimes(d),stepT=["Chemicals","System","Initials & notes"][S.step-1];
 let b=bodySel("bsel",d.body)+seg(SHIFTS.map(s=>s.k),SHIFTS.findIndex(s=>s.k===d.shift),"per")
 +`<div class="field"><label for="ddate">Date</label><input type="date" id="ddate" value="${d.date}" max="${today()}"></div>
 <div class="field"><label for="tsel">Sample time</label><select id="tsel">${[...new Set([...slots(d.shift),d.time])].sort().map(t=>`<option value="${t}" ${t===d.time?"selected":""} ${taken.has(t)?"disabled":""}>${t12(t)}${taken.has(t)?" (already recorded)":""}${slots(d.shift).includes(t)?"":" (outside shift window)"}</option>`).join("")}</select>
 <div class="hint" style="margin-top:6px">Late entry? Pick any date and time. Use the exact time below if it is not in the list; the sample stays in the ${d.shift} shift.</div>
 <input type="time" id="tin" aria-label="Exact sample time" value="${d.time}" style="margin-top:6px"></div>`;
 if(S.step===1)b+=params.slice(0,6).map(p=>fieldNum(p,d)).join("")+`<div class="notice">If a value is out of range, notify your supervisor and take the required corrective action. Use N/A only when the parameter does not apply.</div>`;
 if(S.step===2)b+=params.slice(6).map(p=>p.kind==="level"?fieldLev(p,d):fieldNum(p,d)).join("");
 if(S.step===3){
  const al=collectAlerts([{...d,body_id:d.body,sample_time:d.time}]);
  b+=(al.length?`<section class="alerts"><h2>⚠ ${al.length} out-of-range value${al.length>1?"s":""}</h2>${alertList(al)}</section>`:"")
  +`<div class="field"><label for="f_ini">Staff initials · ${d.shift}</label><input id="f_ini" data-top="initials" maxlength="4" autocapitalize="characters" value="${esc(d.initials)}" placeholder="e.g. ABC"></div>
  <div class="field"><label for="f_note">Notes · ${esc(bodyName(d.body))}</label><textarea id="f_note" data-top="notes" rows="3" placeholder="Abbreviations or notes">${esc(d.notes)}</textarea></div>`;
 }
 if(S.missing.length&&S.step<3)b=`<div class="notice" role="alert">Complete every parameter or mark it N/A. Highlighted fields are missing.</div>`+b;
 return header(d.editing?"Edit reading":"New reading",`Step ${S.step} of 3 · ${stepT} · ${esc(facName(d.fac))}`,"home")+`<main>${b}</main><div class="actions">${S.step>1?`<button class="btn sec" style="flex:1" data-step="-1">Back</button>`:""}<button class="btn" style="flex:2" data-step="1">${S.step<3?"Continue":"Save reading"}</button></div>`;
}
function dateNav(){return `<div class="datenav"><button data-day="-1" aria-label="Previous day">‹</button><input type="date" id="dt" value="${S.date}" aria-label="Date"><button data-day="1" aria-label="Next day">›</button></div>`}
function who(r){return r.staff_name?`${esc(r.staff_name)} (${esc(r.initials||"")})`:(esc(r.initials)||"—")}
function vSum(){
 const all=rowsFor(S.date),bs=bodiesOf(S.fac),SH=["All",...SHIFTS.map(s=>s.k)];
 const rows=all.filter(r=>(S.sf==="All"||r.shift===S.sf)&&(S.sb==="all"||r.body_id===+S.sb));
 const nal=collectAlerts(all).length,people=new Set(all.map(r=>r.staff_name||r.initials||"?")).size;
 const grid=bs.length?`<div class="card tw" style="padding:0"><table><tr><th>Body of water</th>${SHIFTS.map(s=>`<th>${s.k}</th>`).join("")}</tr>${bs.map(b=>`<tr><td>${esc(b.name)}</td>${SHIFTS.map(s=>{const rs=all.filter(r=>r.body_id===b.id&&r.shift===s.k),al=collectAlerts(rs).length;return rs.length?`<td class="${al?"x":"v"}">${rs.length}${al?` ⚠ ${al}`:""}</td>`:`<td class="e">—</td>`}).join("")}</tr>`).join("")}</table></div>`:"";
 const cards=rows.map(r=>{
  const al=rowAlerts(r).length;
  return `<details class="card smp"><summary><div class="g"><b>${t12(r.sample_time)} · ${r.shift}</b>${al?`<span class="badge">⚠ ${al}</span>`:""}${isPending(r)?` <span class="muted">(pending sync)</span>`:""}<div>${esc(bodyName(r.body_id))}</div><div class="muted">Recorded by ${who(r)}</div></div><span class="chev" aria-hidden="true">›</span></summary>
  ${params.map(p=>{const v=r.vals[p.key],st=status(p,v,r.body_id);return `<div class="kv"><span>${esc(p.label)}${p.unit?` (${esc(p.unit)})`:""}</span><b class="${st?"bad":""}">${v==null||v===""?"—":(st?"⚠ ":"")+esc(v)}</b></div>`}).join("")}
  ${r.notes?`<div class="muted" style="margin-top:6px">Notes: ${esc(r.notes)}</div>`:""}
  <div style="margin-top:8px"><button class="btn sec sm" data-edit="${r.id}">Edit</button></div></details>`}).join("");
 return header("Daily summary",`${esc(facName(S.fac))} · all staff`)+`<main>${facSel()}${dateNav()}
 <div class="card"><b>${all.length}</b> sample${all.length===1?"":"s"} · <b>${people}</b> staff · <b class="${nal?"bad":""}">${nal?"⚠ "+nal:"0"}</b> out-of-range value${nal===1?"":"s"}</div>
 ${grid}
 <div class="field"><label for="sbsel">Body of water</label><select id="sbsel"><option value="all">All bodies of water</option>${bs.map(b=>`<option value="${b.id}" ${String(b.id)===String(S.sb)?"selected":""}>${esc(b.name)}</option>`).join("")}</select></div>
 ${seg(SH,SH.indexOf(S.sf),"sf")}
 ${rows.length?cards:`<div class="card muted">No samples match on ${fmtDate(S.date)}.</div>`}
 <button class="btn sec" data-refreshdata>Refresh</button>
 <button class="btn" data-go="report">Daily log report (PDF)</button><button class="btn sec" data-export ${all.length?"":"disabled"}>Export day (CSV)</button></main>`+nav("sum");
}
function chart(rows,days,p){
 const W=360,H=230,L=44,RM=12,T=14,B=34,pw=W-L-RM,ph=H-T-B;
 const pts=rows.map(r=>({x:days.indexOf(r.reading_date)+(+r.sample_time.slice(0,2)*60+ +r.sample_time.slice(3))/1440,y:parseFloat(r.vals[p.key]),st:status(p,r.vals[p.key])})).filter(q=>!isNaN(q.y)).sort((a,b)=>a.x-b.x);
 if(!pts.length)return `<div class="card muted">No numeric readings for ${esc(p.label)} in this week.</div>`;
 const ys=pts.map(q=>q.y);if(p.min_val!=null)ys.push(+p.min_val);if(p.max_val!=null)ys.push(+p.max_val);
 let lo=Math.min(...ys),hi=Math.max(...ys);if(lo===hi){lo-=1;hi+=1}const pd=(hi-lo)*.12;lo-=pd;hi+=pd;
 const X=x=>L+x/7*pw,Y=y=>T+ph-(y-lo)/(hi-lo)*ph;
 let g="";for(let i=0;i<=4;i++){const v=lo+(hi-lo)*i/4;g+=`<line x1="${L}" x2="${W-RM}" y1="${Y(v)}" y2="${Y(v)}" stroke="#E3ECF0"/><text x="${L-6}" y="${Y(v)+4}" font-size="10" text-anchor="end" fill="#4A6472">${+v.toFixed(2)}</text>`}
 days.forEach((d,i)=>{g+=`<text x="${X(i+.5)}" y="${H-14}" font-size="10" text-anchor="middle" fill="#4A6472">${fmtDate(d,{weekday:"short"})}</text><text x="${X(i+.5)}" y="${H-3}" font-size="9" text-anchor="middle" fill="#4A6472">${d.slice(5).replace("-","/")}</text>`});
 const lo2=p.min_val!=null?+p.min_val:lo,hi2=p.max_val!=null?+p.max_val:hi,hasR=p.min_val!=null||p.max_val!=null;
 const band=hasR?`<rect x="${L}" width="${pw}" y="${Y(hi2)}" height="${Math.max(0,Y(lo2)-Y(hi2))}" fill="#DDF1E6"/>`:"";
 const line=pts.length>1?`<polyline points="${pts.map(q=>X(q.x)+","+Y(q.y)).join(" ")}" fill="none" stroke="#0A6C8F" stroke-width="2"/>`:"";
 const dots=pts.map(q=>q.st?`<polygon points="${X(q.x)},${Y(q.y)-7} ${X(q.x)+7},${Y(q.y)} ${X(q.x)},${Y(q.y)+7} ${X(q.x)-7},${Y(q.y)}" fill="#B3261E" stroke="#fff" stroke-width="1.5"/>`:`<circle cx="${X(q.x)}" cy="${Y(q.y)}" r="4" fill="#0A6C8F" stroke="#fff" stroke-width="1.5"/>`).join("");
 const out=pts.filter(q=>q.st).length;
 return `<div class="card"><svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(p.label)} trend, ${pts.length} readings, ${out} out of range">${band}${g}${line}${dots}</svg><div class="muted">${hasR?"Green band = ideal range. ":""}◆ = out of range · ● = in range</div></div>`;
}
function vTrend(){
 const T=S.trend;if(!bodiesOf(S.fac).find(b=>b.id===T.body))T.body=bodiesOf(S.fac)[0]?.id??null;
 const days=[...Array(7)].map((_,i)=>addDays(T.end,i-6)),p=eff(P(T.key)||params[0],T.body);
 const rows=allRows().filter(r=>r.facility_id===S.fac&&r.body_id===T.body&&r.reading_date>=days[0]&&r.reading_date<=days[6]);
 const nums=params.filter(x=>x.kind==="number");
 const sumRows=days.map(d=>{const v=rows.filter(r=>r.reading_date===d).map(r=>parseFloat(r.vals[p.key])).filter(x=>!isNaN(x));
  const bad=rows.filter(r=>r.reading_date===d&&status(p,r.vals[p.key])).length;
  return `<tr><td>${fmtDate(d,{weekday:"short",month:"numeric",day:"numeric"})}</td>${v.length?`<td>${v.length}</td><td>${Math.min(...v)}</td><td>${(v.reduce((a,b)=>a+b,0)/v.length).toFixed(2)}</td><td>${Math.max(...v)}</td><td class="${bad?"x":"e"}">${bad?"⚠ "+bad:"0"}</td>`:`<td class="e" colspan="5">No readings</td>`}</tr>`}).join("");
 return header("Weekly trends",esc(facName(S.fac)))+`<main>${facSel()}
 ${bodySel("tbody",T.body)}
 <div class="field"><label for="tkey">Parameter</label><select id="tkey">${nums.map(x=>`<option value="${x.key}" ${x.key===p.key?"selected":""}>${esc(x.label)}${x.unit?` (${esc(x.unit)})`:""}</option>`).join("")}</select></div>
 <div class="datenav"><button data-week="-1" aria-label="Previous week">‹</button><div style="flex:1;text-align:center;font-weight:600;font-size:14px">${fmtDate(days[0],{month:"short",day:"numeric"})} – ${fmtDate(days[6],{month:"short",day:"numeric",year:"numeric"})}</div><button data-week="1" aria-label="Next week">›</button></div>
 ${chart(rows,days,p)}
 <div class="card tw" style="padding:0"><table><tr><th>Day</th><th>Samples</th><th>Min</th><th>Avg</th><th>Max</th><th>Alerts</th></tr>${sumRows}</table></div></main>`+nav("trend");
}

/* ---------- printable report (same layout as the paper log) ---------- */
function shiftCell(rowsD,bid,shift,p){
 const rs=rowsD.filter(r=>r.body_id===bid&&r.shift===shift&&r.vals[p.key]!=null&&r.vals[p.key]!=="").sort((x,z)=>x.sample_time.localeCompare(z.sample_time));
 if(!rs.length)return null;
 const alarm=rs.some(r=>status(p,r.vals[p.key],bid));
 if(p.kind==="level"){const v=rs.filter(r=>r.vals[p.key]!=="N/A");return{text:v.length?v[v.length-1].vals[p.key]:"N/A",alarm}}
 const nums=rs.map(r=>parseFloat(r.vals[p.key])).filter(x=>!isNaN(x));
 if(!nums.length)return{text:"N/A",alarm:false};
 return{text:String(+(nums.reduce((s,x)=>s+x,0)/nums.length).toFixed(2)),alarm};
}
function reportModel(fid,date){
 const rowsD=allRows().filter(r=>r.facility_id===fid&&r.reading_date===date);
 const bs=allBodiesOf(fid).filter(b=>b.active!==false||rowsD.some(r=>r.body_id===b.id));
 const cols=Array.from({length:Math.max(4,bs.length)},(_,i)=>bs[i]||null);
 const ini=sh=>[...new Set(rowsD.filter(r=>r.shift===sh&&r.initials).map(r=>r.initials))].join(", ")||"________";
 const notes=bs.map(b=>({name:b.name,text:rowsD.filter(r=>r.body_id===b.id&&r.notes).map(r=>`${r.shift} ${t12s(r.sample_time)}: ${r.notes}`).join(" · ")}));
 const alarms=collectAlerts(rowsD).sort((x,z)=>x.time.localeCompare(z.time)).map(a=>`${a.body} · ${a.shift} ${t12(a.time)} — ${a.label}: ${a.v}${a.unit?" "+a.unit:""} (${a.range})`);
 const cnt=(b,sh)=>b?rowsD.filter(r=>r.body_id===b.id&&r.shift===sh).length:0;
 return{rowsD,bs,cols,ini,notes,alarms,cnt};
}
const REPORT_LEGEND="Each value is the average of all samples taken by all staff during that shift (tank levels show the last reading). Bold * = at least one sample in that shift triggered an alarm. (n) = number of samples.";
function sheetHTML(fid,date){
 const m=reportModel(fid,date);
 const head1=m.cols.map((b,i)=>`<th class="h" colspan="3">BODY OF WATER #${i+1}${b?`: ${esc(b.name)}`:""}</th>`).join("");
 const head2=m.cols.map(b=>SHIFTS.map(s=>`<th class="s">${s.k.toUpperCase()}${m.cnt(b,s.k)?` (${m.cnt(b,s.k)})`:""}</th>`).join("")).join("");
 const body=params.map(p=>`<tr><td class="p">${SHEET_LABELS[p.key]||esc(p.label)}</td>${m.cols.map(b=>SHIFTS.map(s=>{const c=b?shiftCell(m.rowsD,b.id,s.k,p):null;return `<td>${c?(c.alarm?`<b>${esc(c.text)}*</b>`:esc(c.text)):""}</td>`}).join("")).join("")}</tr>`).join("");
 return `<section class="sheet"><div class="top">${LOGO.replace("hlogo","slogo")}<div class="tt"><h3>CITY OF MIAMI — PARKS &amp; RECREATION — AQUATICS DIVISION</h3><h4>AQUATIC FACILITY CHEMICAL READINGS LOG</h4><div class="sub">Record actual readings three times daily: MORNING • NOON • NIGHT</div></div></div>
 <div class="meta"><span>Facility / Park: ${esc(facName(fid))}</span><span>Date: ${mdy(date)}</span></div>
 <div class="ins"><b>INSTRUCTIONS:</b> Enter the measured value for each parameter at each required time. Write N/A only when the parameter does not apply. Record staff initials for each reading period. Continue using all required facility-specific water-quality logs and follow City procedures for out-of-range results; notify the supervisor and take required corrective action.</div>
 <table><tr><th class="h" rowspan="2">CHEMICAL / SYSTEM PARAMETER</th>${head1}</tr><tr>${head2}</tr>${body}</table>
 <div class="ln"><b>Staff initials by reading period:</b> Morning: ${esc(m.ini("Morning"))} &nbsp; Noon: ${esc(m.ini("Noon"))} &nbsp; Night: ${esc(m.ini("Night"))}</div>
 <div class="ln"><i>${REPORT_LEGEND}</i></div>
 ${m.alarms.length?`<div class="ln"><b>ALARMS:</b> ${m.alarms.map(esc).join(" &nbsp;|&nbsp; ")}</div>`:""}
 <div class="ln"><b>Abbreviations/notes for facility-specific bodies of water:</b>${m.notes.map(n=>`<div>${esc(n.name)}: ${n.text?esc(n.text):"________________________"}</div>`).join("")}</div>
 <div class="ln"><b>IMPORTANT:</b> This log supplements the Daily Aquatic Facility Safety Checklist. It does not replace any required chemical test records, controller records, operating logs, or applicable testing frequency and response procedures.</div></section>`;
}
function vReport(){
 return header("Daily log report",esc(facName(S.fac)),"home")+`<main class="rep"><div class="noprint">${facSel()}${dateNav()}</div>
 <button class="btn noprint" data-pdf>Download PDF (Letter, landscape)</button><button class="btn sec noprint" onclick="print()">Print</button>
 <div class="muted noprint">The PDF is always one Letter landscape page. The preview below is only a guide.</div>
 <div class="tw">${sheetHTML(S.fac,S.date)}</div></main>`+nav("sum");
}

function fitSheets(){
 /* One letter-landscape page: printable area is about 10.0 x 7.1 in (960 x 682 px). */
 document.querySelectorAll(".sheet").forEach(s=>{
  s.style.zoom="";
  const n=s.querySelectorAll("tr:nth-child(2) th").length;
  const W=Math.max(960,150+n*40);
  s.style.width=W+"px";
  const h=s.scrollHeight;
  s.style.zoom=Math.min(1,960/W,682/h).toFixed(3);
 });
}
window.addEventListener("beforeprint",fitSheets);


/* ---------- direct PDF (Letter landscape, 1 page) ---------- */
let _logo;function loadLogo(){return _logo||(_logo=new Promise(res=>{const i=new Image();i.onload=()=>res(i);i.onerror=()=>res(null);i.src="logo.png"}))}
function reportCanvas(fid,date,logo){
 const m=reportModel(fid,date),n=m.cols.length,cols=m.cols,rowsD=m.rowsD;
 const k=200/72,PW=792,PH=612,M=29,F="Helvetica, Arial, sans-serif";
 const cv=document.createElement("canvas");cv.width=Math.round(PW*k);cv.height=Math.round(PH*k);
 const c=cv.getContext("2d");c.scale(k,k);c.fillStyle="#fff";c.fillRect(0,0,PW,PH);c.textBaseline="alphabetic";
 const font=(sz,w,st)=>{c.font=`${st||""} ${w||""} ${sz}px ${F}`.trim()};
 const wrap=(t,w)=>{const L=[];let l="";for(const x of String(t).split(" ")){const tt=l?l+" "+x:x;if(c.measureText(tt).width>w&&l){L.push(l);l=x}else l=tt}if(l)L.push(l);return L};
 const W=PW-2*M;let y=M+9;
 if(logo){const lh=31,lw=lh*logo.width/logo.height;c.drawImage(logo,M,M-4,lw,lh)}
 c.fillStyle="#000";c.textAlign="center";
 font(12,"bold");c.fillText("CITY OF MIAMI — PARKS & RECREATION — AQUATICS DIVISION",PW/2,y);y+=16;
 font(14,"bold");c.fillText("AQUATIC FACILITY CHEMICAL READINGS LOG",PW/2,y);y+=12;
 font(8,"","italic");c.fillText("Record actual readings three times daily: MORNING • NOON • NIGHT",PW/2,y);y+=16;
 c.textAlign="left";font(8.5,"bold");c.fillText("Facility / Park: "+facName(fid),M,y);c.fillText("Date: "+mdy(date),M+260,y);y+=10;
 font(7.5);
 wrap("INSTRUCTIONS: Enter the measured value for each parameter at each required time. Write N/A only when the parameter does not apply. Record staff initials for each reading period. Continue using all required facility-specific water-quality logs and follow City procedures for out-of-range results; notify the supervisor and take required corrective action.",W).forEach(l=>{c.fillText(l,M,y);y+=9});
 y+=3;
 font(7);const foot=[];
 foot.push({t:`Staff initials by reading period:  Morning: ${m.ini("Morning")}    Noon: ${m.ini("Noon")}    Night: ${m.ini("Night")}`,b:1});
 wrap(REPORT_LEGEND,W).forEach(l=>foot.push({t:l,i:1}));
 if(m.alarms.length){const al=wrap("ALARMS: "+m.alarms.join("  |  "),W);al.forEach((l,i)=>foot.push({t:l,b:1,gap:i===0?2:0}))}
 foot.push({t:"Abbreviations/notes for facility-specific bodies of water:",b:1,gap:2});
 m.notes.forEach(nn=>wrap(`${nn.name}: ${nn.text||"________________________"}`,W).forEach(l=>foot.push({t:l})));
 wrap("IMPORTANT: This log supplements the Daily Aquatic Facility Safety Checklist. It does not replace any required chemical test records, controller records, operating logs, or applicable testing frequency and response procedures.",W).forEach((l,i)=>foot.push({t:l,gap:i===0?3:0}));
 const footH=foot.reduce((s,l)=>s+8.5+(l.gap||0),0)+6;
 const pw=105,cw=(W-pw)/(n*3),top=y,avail=PH-M-footH-top;
 let f=8,lay;
 for(;f>=3;f-=.25){
  font(f,"bold");
  const hn=Math.max(1,...cols.map(b=>b?wrap(b.name,cw*3-4).length:1));
  const h1=(1+hn)*(f+1.2)+3,h2=f+5;
  const rh=params.map(p=>Math.max(f*2.4,wrap(SHEET_LABELS[p.key]||p.label,pw-6).length*(f+1)+3));
  const tot=h1+h2+rh.reduce((s,v)=>s+v,0);lay={f,h1,h2,rh,tot};if(tot<=avail)break;
 }
 f=lay.f;let x0=M,yy=top;
 const box=(x,y2,w,h,fill)=>{if(fill){c.fillStyle=fill;c.fillRect(x,y2,w,h)}c.strokeStyle="#333";c.lineWidth=.5;c.strokeRect(x,y2,w,h)};
 c.textAlign="center";
 box(x0,yy,pw,lay.h1+lay.h2,"#2b3a42");c.fillStyle="#fff";font(f,"bold");
 wrap("CHEMICAL / SYSTEM PARAMETER",pw-6).forEach((l,i,A)=>c.fillText(l,x0+pw/2,yy+(lay.h1+lay.h2)/2+(i-(A.length-1)/2)*(f+1)+f/3));
 cols.forEach((b,i)=>{const x=x0+pw+i*3*cw;box(x,yy,3*cw,lay.h1,"#2b3a42");c.fillStyle="#fff";font(f,"bold");
  c.fillText(`BODY OF WATER #${i+1}`,x+1.5*cw,yy+f+2);
  if(b)wrap(b.name.toUpperCase(),3*cw-4).forEach((l,j)=>c.fillText(l,x+1.5*cw,yy+f+2+(j+1)*(f+1.2)));
  SHIFTS.forEach((s,j)=>{box(x+j*cw,yy+lay.h1,cw,lay.h2,"#4a5a63");c.fillStyle="#fff";font(f*.8,"bold");const cn=m.cnt(b,s.k);c.fillText(s.k.toUpperCase()+(cn?` (${cn})`:""),x+j*cw+cw/2,yy+lay.h1+lay.h2/2+f/3)})});
 yy+=lay.h1+lay.h2;
 params.forEach((p,ri)=>{const h=lay.rh[ri];
  box(x0,yy,pw,h);c.fillStyle="#000";c.textAlign="left";font(f,"bold");
  wrap(SHEET_LABELS[p.key]||p.label,pw-6).forEach((l,i,A)=>c.fillText(l,x0+3,yy+h/2+(i-(A.length-1)/2)*(f+1)+f/3));
  cols.forEach((b,i)=>SHIFTS.forEach((s,j)=>{const x=x0+pw+(i*3+j)*cw;box(x,yy,cw,h);
   const cc=b?shiftCell(rowsD,b.id,s.k,p):null;
   if(cc){c.fillStyle="#000";c.textAlign="center";font(f*1.05,cc.alarm?"bold":"");c.fillText(cc.text+(cc.alarm?"*":""),x+cw/2,yy+h/2+f/3)}}));
  yy+=h});
 c.textAlign="left";c.fillStyle="#000";yy+=8;
 foot.forEach(l=>{yy+=(l.gap||0);font(7,l.b?"bold":"",l.i?"italic":"");c.fillText(l.t,M,yy);yy+=8.5});
 return cv;
}
function pdfFromJpeg(dataUrl,wPx,hPx){
 const bin=atob(dataUrl.split(",")[1]),img=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)img[i]=bin.charCodeAt(i);
 const enc=s=>new TextEncoder().encode(s),parts=[],offs=[];let len=0;
 const push=u=>{parts.push(u);len+=u.length};
 push(enc("%PDF-1.4\n"));
 const obj=(id,body)=>{offs[id]=len;push(enc(`${id} 0 obj\n`));push(typeof body==="string"?enc(body):body);push(enc("\nendobj\n"))};
 obj(1,"<< /Type /Catalog /Pages 2 0 R >>");
 obj(2,"<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
 obj(3,"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 792 612] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>");
 const cs="q 792 0 0 612 0 0 cm /Im0 Do Q";obj(4,`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`);
 offs[5]=len;push(enc(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${wPx} /Height ${hPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`));push(img);push(enc("\nendstream\nendobj\n"));
 const xr=len;let x=`xref\n0 6\n0000000000 65535 f \n`;for(let i=1;i<=5;i++)x+=String(offs[i]).padStart(10,"0")+" 00000 n \n";
 push(enc(x+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xr}\n%%EOF`));
 return new Blob(parts,{type:"application/pdf"});
}
async function downloadReportPDF(){
 const cv=reportCanvas(S.fac,S.date,await loadLogo()),blob=pdfFromJpeg(cv.toDataURL("image/jpeg",.92),cv.width,cv.height);
 const name=`Aquatics-Chemical-Readings-${facName(S.fac).replace(/[^A-Za-z0-9]+/g,"-")}-${S.date}.pdf`;
 const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}

/* ---------- admin ---------- */
async function admLoad(){
 if(!sb||!isAdmin())return;
 const u=await sb.from("profiles").select("*").order("created_at");if(!u.error)S.adm.users=u.data;
 const r=await sb.from("alert_recipients").select("*").order("email");if(!r.error)S.adm.recips=r.data;
 render();
}
function vAdmin(){
 if(!isAdmin())return vHome();
 const A=S.adm,t=A.tab;
 const tabs=`<div class="tabs2" role="tablist">${[["users","Users"],["fac","Facilities"],["rng","Ranges"],["mail","Alert emails"]].map(([k,l])=>`<button data-atab="${k}" class="${t===k?"on":""}">${l}</button>`).join("")}</div>`;
 let b="";
 if(t==="users")b=A.users.map(u=>`<div class="card"><b>${esc(u.full_name||"(no name)")}</b> <span class="pill ${u.status==="approved"?"ok":u.status==="pending"?"pend":"bad"}">${u.status}</span> ${u.role==="admin"?`<span class="pill">admin</span>`:""}<div class="muted">${esc(u.email)} · ${esc(u.initials||"")}</div><div class="row" style="margin-top:8px;flex-wrap:wrap">${u.status!=="approved"?`<button class="btn sm" data-adm="approve" data-id="${u.id}">Approve</button>`:""}${u.status==="approved"&&u.id!==me.id?`<button class="btn sec sm" data-adm="disable" data-id="${u.id}">Disable</button>`:""}${u.id!==me.id&&u.status==="approved"?`<button class="btn sec sm" data-adm="${u.role==="admin"?"mkstaff":"mkadmin"}" data-id="${u.id}">${u.role==="admin"?"Make staff":"Make admin"}</button>`:""}</div></div>`).join("")||`<div class="muted">No users yet.</div>`;
 if(t==="fac")b=`<form class="card inline" data-form="addfac"><input id="nf" placeholder="New facility name" required aria-label="New facility name"><button class="btn sm" type="submit">Add</button></form>`+facilities.map(f=>`<div class="card"><b>${esc(f.name)}</b>${allBodiesOf(f.id).map((x,i,arr)=>`<div style="margin-top:10px;border-top:1px solid #EEF3F5;padding-top:10px"><div class="muted">Body of water ${i+1}${x.active===false?` <span class="pill pend">archived</span>`:""}</div><div class="inline"><input id="bn_${x.id}" value="${esc(x.name)}" aria-label="Name of body of water ${i+1}"><button class="btn sec sm" data-bsave="${x.id}">Save</button></div><div class="row" style="margin-top:6px;flex-wrap:wrap"><button class="btn sec sm" data-bmove="${x.id}" data-dir="-1" ${i===0?"disabled":""} aria-label="Move up">↑</button><button class="btn sec sm" data-bmove="${x.id}" data-dir="1" ${i===arr.length-1?"disabled":""} aria-label="Move down">↓</button><button class="btn sec sm" data-barch="${x.id}" data-val="${x.active===false?1:0}">${x.active===false?"Restore":"Archive"}</button><button class="btn sec sm" style="color:var(--bad);border-color:var(--bad)" data-bdel="${x.id}">Delete</button></div></div>`).join("")||`<div class="muted">No bodies of water yet.</div>`}<form class="inline" style="margin-top:8px" data-form="addbody" data-fid="${f.id}"><input placeholder="New body of water" required aria-label="New body of water for ${esc(f.name)}"><button class="btn sm" type="submit">Add</button></form></div>`).join("");
 if(t==="rng"){
  const sc=A.scope||"g",[kind,sid]=sc==="g"?["g",0]:[sc[0],+sc.slice(2)];
  const bFid=kind==="b"?(bodies.find(x=>x.id===sid)||{}).facility_id:kind==="f"?sid:null;
  const opts=`<option value="g">All facilities (default)</option>`+facilities.map(f=>`<optgroup label="${esc(f.name)}"><option value="f:${f.id}" ${sc==="f:"+f.id?"selected":""}>${esc(f.name)} — whole facility</option>${allBodiesOf(f.id).map(x=>`<option value="b:${x.id}" ${sc==="b:"+x.id?"selected":""}>${esc(f.name)} — ${esc(x.name)}</option>`).join("")}</optgroup>`).join("");
  const here=p=>kind==="g"?null:ovr.find(o=>o.param_key===p.key&&o.facility_id===bFid&&(kind==="b"?o.body_id===sid:o.body_id==null));
  b=`<div class="card"><div class="field"><label for="rscope">Apply ranges to</label><select id="rscope">${opts.replace('<option value="g">','<option value="g" '+(sc==="g"?"selected":"")+'>')}</select></div><div class="muted">${kind==="g"?"Default ranges, used wherever no specific range is set. Leave a field empty for no limit.":"Specific ranges override the default. Body-of-water ranges override facility ranges. “Use default” removes the override."}</div>
  ${params.filter(p=>p.kind==="number").map(p=>{const o=here(p),src=o||(kind==="g"?p:null),mn=src?.min_val??"",mx=src?.max_val??"";return `<div class="rng"><span>${esc(p.label)}${p.unit?` (${esc(p.unit)})`:""}${o?` <span class="pill">custom</span>`:""}</span><input inputmode="decimal" id="rmin_${p.key}" value="${mn}" placeholder="${kind==="g"?"min":"default "+(p.min_val??"–")}" aria-label="${esc(p.label)} minimum"><input inputmode="decimal" id="rmax_${p.key}" value="${mx}" placeholder="${kind==="g"?"max":"default "+(p.max_val??"–")}" aria-label="${esc(p.label)} maximum"><button class="btn sec sm" data-rsave="${p.key}">Save</button>${o?`<button class="btn sec sm" data-rreset="${o.id}">Use default</button>`:""}</div>`}).join("")}</div>`;
 }
 if(t==="mail")b=`<div class="card"><div class="muted">These addresses receive an email whenever a reading is out of range.</div>${A.recips.map(r=>`<div class="sample"><div class="g">${esc(r.email)}</div><button class="btn sec sm" data-rdel="${esc(r.email)}">Remove</button></div>`).join("")}<button class="btn sec sm" style="margin-top:10px" data-mailtest>Send test email</button><form class="inline" style="margin-top:8px" data-form="addmail"><input type="email" id="ne" placeholder="supervisor@example.com" required aria-label="Email address"><button class="btn sm" type="submit">Add</button></form></div>`;
 return header("Admin",esc(me.full_name||""),"home")+`<main>${tabs}${A.msg?`<div class="notice" role="status">${esc(A.msg)}</div>`:""}${b}</main>`;
}
function vModal(){
 const m=S.modal;if(!m)return"";
 return `<div class="modal" role="alertdialog" aria-modal="true" aria-label="Out-of-range values"><div class="m"><h2>⚠ Reading saved with out-of-range values</h2>${alertList(m.alerts)}<div>Notify your supervisor and take the required corrective action.${m.mail?" An alert email is sent to the configured supervisors.":""}</div><button class="btn" data-ack>Acknowledge</button></div></div>`;
}
function render(){
 const A=$("#app");let h;
 if(!S.user)h=vAuth();else if(!approved())h=vPending();
 else h=({home:vHome,new:vNew,sum:vSum,trend:vTrend,report:vReport,admin:vAdmin})[S.view]();
 const keep=document.activeElement&&document.activeElement.id;
 A.innerHTML=h+vModal();
 if(S.view==="report"&&S.user&&approved())requestAnimationFrame(fitSheets);
 if(keep){const e=document.getElementById(keep);if(e&&e.tagName!=="SELECT"&&e.type!=="date"){e.focus();try{const l=e.value.length;e.setSelectionRange(l,l)}catch{}}}
}

/* ---------- export / save ---------- */
function csv(){
 const head=["Date","Facility","Body of water","Shift","Sample time",...params.map(p=>p.label+(p.unit?` (${p.unit})`:"")),"Initials","Notes","Out-of-range"];
 const out=[head];
 rowsFor(S.date).forEach(r=>out.push([r.reading_date,facName(r.facility_id),bodyName(r.body_id),r.shift,r.sample_time,...params.map(p=>r.vals[p.key]??""),r.initials||"",r.notes||"",rowAlerts(r).map(a=>a.p.label).join("; ")]));
 return out.map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(",")).join("\n");
}
async function save(){
 const d=S.draft;
 const missing=params.filter(p=>{const v=d.vals[p.key];return v==null||v===""||(p.kind==="number"&&v!=="N/A"&&isNaN(parseFloat(v)))}).map(p=>p.key);
 if(missing.length){S.missing=missing;S.step=stepOf(P(missing[0]));render();window.scrollTo(0,0);return}
 if(!d.initials.trim()){toast("Enter staff initials.");return}
 if(takenTimes(d).has(d.time)){toast("A sample already exists at that time.");return}
 const row={id:d.id,reading_date:d.date,facility_id:d.fac,body_id:d.body,shift:d.shift,sample_time:d.time,vals:d.vals,initials:d.initials.trim().toUpperCase(),notes:d.notes.trim(),staff_name:me?.full_name||""};
 setLS("ini",row.initials);
 outbox=outbox.filter(x=>x.id!==row.id);outbox.push(row);setLS("outbox",outbox);
 const al=collectAlerts([row]);
 S.draft=null;S.view="home";S.modal=al.length?{alerts:al}:null;
 if(!al.length)toast(navigator.onLine?"Reading saved":"Saved on this device — will sync when online");
 render();flush();
}
async function admUpdate(id,patch){const{error}=await sb.from("profiles").update(patch).eq("id",id);S.adm.msg=error?error.message:"Saved.";await admLoad()}

/* ---------- events ---------- */
document.addEventListener("click",async e=>{
 const t=e.target.closest("button");if(!t)return;const D=t.dataset;
 if(D.ack!==undefined){S.modal=null;render();return}
 if(D.mode){S.auth={mode:D.mode,err:"",info:"",busy:false};render();return}
 if(D.refresh!==undefined){await boot();return}
 if(D.signout!==undefined){if(outbox.length&&!confirm("Some readings are not synced yet. Sign out anyway?"))return;await sb.auth.signOut();S.user=null;me=null;setLS("me",null);S.view="home";render();return}
 if(D.go){
  if(D.go==="new"){if(!S.body){toast("No body of water is set up for this facility.");return}newDraft(S.body)}
  S.view=D.go;if(["home","sum","trend","report"].includes(D.go))refreshData();if(D.go==="admin"){S.adm.msg="";admLoad()}render();window.scrollTo(0,0);return}
 if(D.open!==undefined){S.body=+D.open;newDraft(S.body);S.view="new";render();window.scrollTo(0,0);return}
 if(D.edit){const r=allRows().find(x=>x.id===D.edit);if(r){editDraft(r);render();window.scrollTo(0,0)}return}
 if(D.sf!==undefined){S.sf=["All",...SHIFTS.map(s=>s.k)][+D.sf];render();return}
 if(D.refreshdata!==undefined){await refreshData();toast("Updated");return}
 if(D.per!==undefined){const d=S.draft;d.shift=SHIFTS[+D.per].k;d.time=pickTime(d);render();return}
 if(D.lev!==undefined){S.draft.vals[D.k]=LEVELS[+D.lev];S.missing=S.missing.filter(k=>k!==D.k);render();return}
 if(D.na){const v=S.draft.vals;v[D.na]=v[D.na]==="N/A"?"":"N/A";S.missing=S.missing.filter(k=>k!==D.na);render();return}
 if(D.step){const n=S.step+ +D.step;if(n>3){save();return}S.step=n;render();window.scrollTo(0,0);return}
 if(D.day){S.date=addDays(S.date,+D.day);render();pull(S.fac,S.date,S.date).then(render);return}
 if(D.week){S.trend.end=addDays(S.trend.end,7*+D.week);render();pull(S.fac,addDays(S.trend.end,-6),S.trend.end).then(render);return}
 if(D.export!==undefined){const b=new Blob(["﻿"+csv()],{type:"text/csv"});const a=document.createElement("a");a.href=URL.createObjectURL(b);a.download=`readings-${facName(S.fac)}-${S.date}.csv`;a.click();return}
 if(D.pdf!==undefined){downloadReportPDF();return}
 if(D.atab){S.adm.tab=D.atab;S.adm.msg="";render();return}
 if(D.adm){const m={approve:{status:"approved"},disable:{status:"disabled"},mkadmin:{role:"admin"},mkstaff:{role:"staff"}}[D.adm];await admUpdate(D.id,m);return}
 if(D.rreset){const{error}=await sb.from("range_overrides").delete().eq("id",+D.rreset);S.adm.msg=error?error.message:"Using default range.";await pullConfig();render();return}
 if(D.rsave&&(S.adm.scope||"g")!=="g"){
  const k=D.rsave,sc=S.adm.scope,sid=+sc.slice(2),v=s=>{const x=$("#"+s+"_"+k).value.trim();return x===""?null:parseFloat(x)};
  const fid=sc[0]==="b"?bodies.find(x=>x.id===sid).facility_id:sid,bid=sc[0]==="b"?sid:null;
  const old=ovr.find(o=>o.param_key===k&&o.facility_id===fid&&(o.body_id??null)===bid);
  if(old)await sb.from("range_overrides").delete().eq("id",old.id);
  const{error}=await sb.from("range_overrides").insert({facility_id:fid,body_id:bid,param_key:k,min_val:v("rmin"),max_val:v("rmax")});
  S.adm.msg=error?error.message:"Range saved for this "+(bid?"body of water":"facility")+".";await pullConfig();render();return}
 if(D.rsave){
  const k=D.rsave,v=s=>{const x=$("#"+s+"_"+k).value.trim();return x===""?null:parseFloat(x)};
  const{error}=await sb.from("parameters").update({min_val:v("rmin"),max_val:v("rmax")}).eq("key",k);
  S.adm.msg=error?error.message:"Range saved.";await pullConfig();render();return}
 if(D.bsave){const n=$("#bn_"+D.bsave).value.trim();if(!n){toast("Enter a name.");return}
  const{error}=await sb.from("bodies").update({name:n}).eq("id",+D.bsave);S.adm.msg=error?(error.code==="23505"?"That name already exists in this facility.":error.message):"Name saved.";await pullConfig();render();return}
 if(D.bmove){const b=bodies.find(x=>x.id===+D.bmove),arr=allBodiesOf(b.facility_id),i=arr.findIndex(x=>x.id===b.id),j=i+ +D.dir;if(j<0||j>=arr.length)return;
  [arr[i],arr[j]]=[arr[j],arr[i]];let err=null;
  for(let k=0;k<arr.length;k++){if(arr[k].sort!==k+1){const{error}=await sb.from("bodies").update({sort:k+1}).eq("id",arr[k].id);if(error)err=error}}
  S.adm.msg=err?err.message:"Order saved.";await pullConfig();render();return}
 if(D.barch){const{error}=await sb.from("bodies").update({active:D.val==="1"}).eq("id",+D.barch);S.adm.msg=error?error.message:(D.val==="1"?"Restored.":"Archived: hidden from the app, history kept.");await pullConfig();render();return}
 if(D.bdel){const b=bodies.find(x=>x.id===+D.bdel);if(!confirm(`Delete "${b.name}" permanently? This cannot be undone.`))return;
  const{error}=await sb.from("bodies").delete().eq("id",+D.bdel);
  S.adm.msg=error?(error.code==="23503"?`"${b.name}" has recorded readings, so it cannot be deleted. Use Archive to hide it and keep the history.`:error.message):"Deleted.";
  await pullConfig();render();return}
 if(D.mailtest!==undefined){S.adm.msg="Sending test email…";render();
  try{const{data,error}=await sb.functions.invoke(ALERT_FN,{body:{test:true}});S.adm.msg=error?"Test failed: "+await fnError(error):(data?.message||"Test sent.")}catch(e){S.adm.msg="Test failed: "+e.message}
  render();return}
 if(D.rdel){const{error}=await sb.from("alert_recipients").delete().eq("email",D.rdel);S.adm.msg=error?error.message:"Removed.";await admLoad();return}
});
document.addEventListener("input",e=>{
 const el=e.target,d=S.draft;if(!d||S.view!=="new")return;
 if(el.dataset.k){
  d.vals[el.dataset.k]=el.value;S.missing=S.missing.filter(k=>k!==el.dataset.k);
  const p=P(el.dataset.k),st=status(p,el.value,d.body),f=document.getElementById("fld_"+p.key);
  f.classList.toggle("bad",!!st);f.classList.remove("missing");document.getElementById("al_"+p.key).textContent=st?alertText(p,st):"";
 }
 if(el.dataset.top)d[el.dataset.top]=el.value;
});
document.addEventListener("change",async e=>{
 const id=e.target.id;
 if(id==="fsel")switchFacility(+e.target.value);
 if(id==="bsel"){const i=+e.target.value;S.body=i;if(S.view==="new"){S.draft.body=i;S.draft.time=pickTime(S.draft)}render()}
 if(id==="rscope"){S.adm.scope=e.target.value;S.adm.msg="";render()}
 if(id==="sbsel"){S.sb=e.target.value;render()}
 if(id==="tsel"){S.draft.time=e.target.value;render()}
 if(id==="tin"){if(e.target.value){S.draft.time=e.target.value;render()}}
 if(id==="ddate"){const v=e.target.value;if(v&&v<=today()){S.draft.date=v;S.date=v;await pull(S.fac,v,v);if(takenTimes(S.draft).has(S.draft.time))S.draft.time=pickTime(S.draft);render()}}
 if(id==="dt"){S.date=e.target.value||today();render();pull(S.fac,S.date,S.date).then(render)}
 if(id==="tbody"){S.trend.body=+e.target.value;render()}
 if(id==="tkey"){S.trend.key=e.target.value;render()}
});
document.addEventListener("submit",async e=>{
 const f=e.target.dataset.form;if(!f)return;e.preventDefault();
 const a=S.auth;
 if(f==="login"){
  const em=$("#em").value.trim(),pw=$("#pw").value;
  a.busy=true;a.err="";render();
  const{error}=await sb.auth.signInWithPassword({email:em,password:pw});
  a.busy=false;if(error){a.err=netErr(error)||"Invalid email or password.";render()}
 }
 if(f==="register"){
  const em=$("#em").value.trim(),pw=$("#pw").value,nm=$("#nm").value.trim(),ini=$("#in").value.trim().toUpperCase();
  a.busy=true;a.err="";a.info="";render();
  const{data,error}=await sb.auth.signUp({email:em,password:pw,options:{data:{full_name:nm,initials:ini}}});
  a.busy=false;
  if(error){a.err=netErr(error)||error.message;render();return}
  if(!data.session){a.mode="login";a.info="Account created. Confirm your email if asked, then sign in. An administrator must approve your account before you can use the app."}
  render();
 }
 if(f==="addfac"){const{error}=await sb.from("facilities").insert({name:$("#nf").value.trim()});S.adm.msg=error?error.message:"Facility added.";await pullConfig();render()}
 if(f==="addbody"){const fid=+e.target.dataset.fid,i=e.target.querySelector("input");const{error}=await sb.from("bodies").insert({facility_id:fid,name:i.value.trim(),sort:bodiesOf(fid).length+1});S.adm.msg=error?error.message:"Body of water added.";await pullConfig();render()}
 if(f==="addmail"){const{error}=await sb.from("alert_recipients").insert({email:$("#ne").value.trim().toLowerCase()});S.adm.msg=error?error.message:"Added.";await admLoad()}
});

const netErr=e=>/fetch|load failed|network/i.test(e.message||"")?"Cannot reach the database ("+(CFG.SUPABASE_URL||"no URL set")+"). Check your internet connection and that SUPABASE_URL in config.js is exactly https://YOUR-PROJECT.supabase.co":"";
/* ---------- start ---------- */
(async function init(){
 if(sb){
  const{data}=await sb.auth.getSession();S.user=data.session?.user||null;
  if(S.user&&me&&me.id!==S.user.id){me=null}
  sb.auth.onAuthStateChange((ev,s)=>{const was=!!S.user;S.user=s?.user||null;if(S.user&&!was){S.view="home";boot()}if(!S.user)render()});
 }
 if(S.fac==null&&facilities[0])S.fac=facilities[0].id;
 if(S.body==null)S.body=bodiesOf(S.fac)[0]?.id??null;
 S.trend.body=S.body;
 render();
 if(S.user)boot();
 if("serviceWorker"in navigator)navigator.serviceWorker.register("sw.js");
})();
