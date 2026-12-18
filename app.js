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
const POS=["LG","WSI","LG2","HG","SP","MG","CK"];
let sfields=LS("sfields",[]);
let roster=LS("roster",[]),ovr=LS("ovr",[]),params=LS("params",DEFAULT_PARAMS), facilities=LS("facilities",[]), bodies=LS("bodies",[]);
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
 auth:{mode:"login",err:"",info:"",busy:false},trend:{body:null,key:"phk",end:today()},missing:[],adm:{tab:"users",users:[],recips:[],staff:[],log:[],msg:""}};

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
  const st=await sb.from("staff").select("id,first_name,last_name,position,facility_id"); if(!st.error){roster=st.data;setLS("roster",roster)}
  try{const sf=await sb.from("staff_fields").select("*").order("sort").order("id");if(!sf.error){sfields=sf.data;setLS("sfields",sfields)}}catch(e){}
  const o=await sb.from("range_overrides").select("*"); if(!o.error){ovr=o.data;setLS("ovr",ovr)}
 }catch(e){}
 if(!facilities.find(f=>f.id===S.fac))S.fac=facilities[0]?.id??null;
 setLS("fac",S.fac);
 const bs=bodiesOf(S.fac);if(!bs.find(b=>b.id===S.body))S.body=bs[0]?.id??null;
}
async function fnError(error){let m=error.message||"error";try{const j=await error.context.json();m=j.error||j.message||m}catch{}return m}
async function logAlert(kind,ok,detail,fid){try{await sb.from("alert_log").insert({kind,ok,detail:String(detail||"").slice(0,300),facility_id:fid||null})}catch(e){}}
async function notifyAlert(r){
 if(!rowAlerts(r).length)return;
 try{const{data,error}=await sb.functions.invoke(ALERT_FN,{body:{reading_id:r.id}});
  if(error){const m=await fnError(error);toast("Alert email NOT sent: "+m);logAlert("reading",false,m,r.facility_id)}
  else logAlert("reading",true,(data&&data.message)||"ok",r.facility_id)}
 catch(e){toast("Alert email NOT sent: "+e.message);logAlert("reading",false,e.message,r.facility_id)}
}
async function refreshData(){
 if(!sb||!S.user||!approved()||!S.fac)return;
 const t=today();await pull(S.fac,addDays(t,-14),t);
 if(S.date<addDays(t,-14))await pull(S.fac,S.date,S.date);
 await pullDocs(S.fac,addDays(t,-14),t);
 if(S.c&&S.c.d<addDays(t,-14))await pullDocs(S.fac,S.c.d,S.c.d);
 if(S.r&&S.r.d<addDays(t,-14))await pullDocs(S.fac,S.r.d,S.r.d);
 if(idle())render();
}
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshData()});
let flushing=false,syncErr="";
const CONFLICT_MSG="A sample already exists at the same time for that body of water. Open it in Summary (pending), tap Edit and change the time.";
async function flush(){
 if(!sb||!navigator.onLine||!outbox.length||flushing||!approved())return;
 flushing=true;let hard="";
 for(const r of [...outbox]){
  if(r.conflict)continue;
  const row={id:r.id,reading_date:r.reading_date,facility_id:r.facility_id,body_id:r.body_id,shift:r.shift,sample_time:r.sample_time,vals:r.vals,initials:r.initials,notes:r.notes,staff_name:r.staff_name||null};
  let res=await sb.from("readings").upsert(row,{onConflict:"id"}).select("id"),error=res.error;
  if(error&&/staff_name/i.test(error.message||"")){delete row.staff_name;res=await sb.from("readings").upsert(row,{onConflict:"id"}).select("id");error=res.error}
  if(!error&&(!res.data||!res.data.length))error={message:"The server did not store the reading. Sign out and sign in again, or ask the administrator to check your approval.",code:"EMPTY"};
  if(!error){cache[r.id]=row;outbox=outbox.filter(x=>x.id!==r.id);notifyAlert(r)}
  else if(error.code==="23505"){r.conflict=true}
  else{hard=(error.message||"unknown error")+(error.code?` [${error.code}]`:"");break}
 }
 syncErr=hard||(outbox.some(x=>x.conflict)?CONFLICT_MSG:"");
 setLS("outbox",outbox);setLS("cache",cache);flushing=false;render();
}
async function boot(){
 try{navigator.storage&&navigator.storage.persist&&navigator.storage.persist()}catch(e){}
 await loadMe();
 if(!approved()){render();return}
 await pullConfig();
 const t=today(),old=addDays(t,-45);
 Object.keys(cache).forEach(k=>{if(cache[k].reading_date<old)delete cache[k]});
 await pull(S.fac,addDays(t,-14),t);
 await flush();
 await pullDocs(S.fac,addDays(t,-14),t);await flushDocs();render();
}
async function switchFacility(id){
 S.fac=id;setLS("fac",id);const bs=bodiesOf(id);S.body=bs[0]?.id??null;S.trend.body=S.body;
 render();await pull(id,addDays(today(),-14),today());await pullDocs(id,addDays(today(),-14),today());render();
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
 const pend=outbox.length+dbox.length;
 const sync=!sb?"":(!S.online?`○ Offline${pend?` · ${pend} pending`:""}`:pend?`◐ ${pend} pending`:"● Synced");
 return `<header>${back?`<button class="back" aria-label="Back" data-go="${back}">‹</button>`:""}${logo?LOGO:""}<div class="t"><h1>${t}</h1>${sub?`<small>${sub}</small>`:""}</div><div class="sync" role="status">${sync}</div></header>`;
}
function nav(a){return `<nav aria-label="Main">${[["chk","Checklist"],["home","Chemicals"],["rot","Rotation"],["sum","Summary"],["trend","Trends"]].map(([k,l])=>`<button class="${a===k?"on":""}" data-go="${k}">${l}</button>`).join("")}</nav>`}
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
const syncBanner=()=>outbox.length&&syncErr?`<div class="err">⚠ ${outbox.length} reading(s) NOT saved to the server yet: ${esc(syncErr)}<div style="margin-top:8px"><button class="btn sm" data-retrysync>Retry sync</button></div></div>`:"";
function vHome(){
 const t=today(),rows=rowsFor(t),al=collectAlerts(rows),bs=bodiesOf(S.fac);
 return header("Chemicals",esc(facName(S.fac)),null,true)+`<main>${syncBanner()}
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
  return `<details class="card smp"><summary><div class="g"><b>${t12(r.sample_time)} · ${r.shift}</b>${al?`<span class="badge">⚠ ${al}</span>`:""}${isPending(r)?` <span class="muted">(${r.conflict?"⚠ conflict – edit time":"NOT on server yet"})</span>`:""}<div>${esc(bodyName(r.body_id))}</div><div class="muted">Recorded by ${who(r)}</div></div><span class="chev" aria-hidden="true">›</span></summary>
  ${params.map(p=>{const v=r.vals[p.key],st=status(p,v,r.body_id);return `<div class="kv"><span>${esc(p.label)}${p.unit?` (${esc(p.unit)})`:""}</span><b class="${st?"bad":""}">${v==null||v===""?"—":(st?"⚠ ":"")+esc(v)}</b></div>`}).join("")}
  ${r.notes?`<div class="muted" style="margin-top:6px">Notes: ${esc(r.notes)}</div>`:""}
  <div style="margin-top:8px"><button class="btn sec sm" data-edit="${r.id}">Edit</button></div></details>`}).join("");
 return header("Daily summary",`${esc(facName(S.fac))} · all staff`)+`<main>${syncBanner()}${facSel()}${dateNav()}
 <div class="card"><b>${all.length}</b> sample${all.length===1?"":"s"} · <b>${people}</b> staff · <b class="${nal?"bad":""}">${nal?"⚠ "+nal:"0"}</b> out-of-range value${nal===1?"":"s"}</div>
 <div class="muted" style="margin:-4px 0 8px">On server: <b>${all.filter(r=>!isPending(r)).length}</b> · Waiting on this device: <b>${all.filter(isPending).length}</b></div>
 ${grid}
 ${dayStatusHTML(S.date)}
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
 try{const st=await sb.rpc("admin_staff");if(!st.error){S.adm.staff=st.data;S.adm.staffErr=""}else S.adm.staffErr=st.error.message}catch(e){}
 try{const lg=await sb.from("alert_log").select("*").order("created_at",{ascending:false}).limit(15);if(!lg.error)S.adm.log=lg.data}catch(e){}
 render();
}
function vAdmin(){
 if(!isAdmin())return vHome();
 const A=S.adm,t=A.tab;
 const tabs=`<div class="tabs2" role="tablist">${[["users","Users"],["staff","Staff"],["fac","Facilities"],["rng","Ranges"],["mail","Alert emails"]].map(([k,l])=>`<button data-atab="${k}" class="${t===k?"on":""}">${l}</button>`).join("")}</div>`;
 let b="";
 if(t==="users")b=A.users.map(u=>`<div class="card"><b>${esc(u.full_name||"(no name)")}</b> <span class="pill ${u.status==="approved"?"ok":u.status==="pending"?"pend":"bad"}">${u.status}</span> ${u.role==="admin"?`<span class="pill">admin</span>`:""}<div class="muted">${esc(u.email)} · ${esc(u.initials||"")}</div><div class="row" style="margin-top:8px;flex-wrap:wrap">${u.status!=="approved"?`<button class="btn sm" data-adm="approve" data-id="${u.id}">Approve</button>`:""}${u.status==="approved"&&u.id!==me.id?`<button class="btn sec sm" data-adm="disable" data-id="${u.id}">Disable</button>`:""}${u.id!==me.id&&u.status==="approved"?`<button class="btn sec sm" data-adm="${u.role==="admin"?"mkstaff":"mkadmin"}" data-id="${u.id}">${u.role==="admin"?"Make staff":"Make admin"}</button>`:""}</div></div>`).join("")||`<div class="muted">No users yet.</div>`;
 if(t==="fac")b=`<form class="card inline" data-form="addfac"><input id="nf" placeholder="New facility name" required aria-label="New facility name"><button class="btn sm" type="submit">Add</button></form>`+facilities.map(f=>`<div class="card"><b>${esc(f.name)}</b>${facSettingsHTML(f)}${allBodiesOf(f.id).map((x,i,arr)=>`<div style="margin-top:10px;border-top:1px solid #EEF3F5;padding-top:10px"><div class="muted">Body of water ${i+1}${x.active===false?` <span class="pill pend">archived</span>`:""}</div><div class="inline"><input id="bn_${x.id}" value="${esc(x.name)}" aria-label="Name of body of water ${i+1}"><button class="btn sec sm" data-bsave="${x.id}">Save</button></div><div class="row" style="margin-top:6px;flex-wrap:wrap"><button class="btn sec sm" data-bmove="${x.id}" data-dir="-1" ${i===0?"disabled":""} aria-label="Move up">↑</button><button class="btn sec sm" data-bmove="${x.id}" data-dir="1" ${i===arr.length-1?"disabled":""} aria-label="Move down">↓</button><button class="btn sec sm" data-barch="${x.id}" data-val="${x.active===false?1:0}">${x.active===false?"Restore":"Archive"}</button><button class="btn sec sm" style="color:var(--bad);border-color:var(--bad)" data-bdel="${x.id}">Delete</button></div></div>`).join("")||`<div class="muted">No bodies of water yet.</div>`}<form class="inline" style="margin-top:8px" data-form="addbody" data-fid="${f.id}"><input placeholder="New body of water" required aria-label="New body of water for ${esc(f.name)}"><button class="btn sm" type="submit">Add</button></form></div>`).join("");
 if(t==="rng"){
  const sc=A.scope||"g",[kind,sid]=sc==="g"?["g",0]:[sc[0],+sc.slice(2)];
  const bFid=kind==="b"?(bodies.find(x=>x.id===sid)||{}).facility_id:kind==="f"?sid:null;
  const opts=`<option value="g">All facilities (default)</option>`+facilities.map(f=>`<optgroup label="${esc(f.name)}"><option value="f:${f.id}" ${sc==="f:"+f.id?"selected":""}>${esc(f.name)} — whole facility</option>${allBodiesOf(f.id).map(x=>`<option value="b:${x.id}" ${sc==="b:"+x.id?"selected":""}>${esc(f.name)} — ${esc(x.name)}</option>`).join("")}</optgroup>`).join("");
  const here=p=>kind==="g"?null:ovr.find(o=>o.param_key===p.key&&o.facility_id===bFid&&(kind==="b"?o.body_id===sid:o.body_id==null));
  b=`<div class="card"><div class="field"><label for="rscope">Apply ranges to</label><select id="rscope">${opts.replace('<option value="g">','<option value="g" '+(sc==="g"?"selected":"")+'>')}</select></div><div class="muted">${kind==="g"?"Default ranges, used wherever no specific range is set. Leave a field empty for no limit.":"Specific ranges override the default. Body-of-water ranges override facility ranges. “Use default” removes the override."}</div>
  ${params.filter(p=>p.kind==="number").map(p=>{const o=here(p),src=o||(kind==="g"?p:null),mn=src?.min_val??"",mx=src?.max_val??"";return `<div class="rng"><span>${esc(p.label)}${p.unit?` (${esc(p.unit)})`:""}${o?` <span class="pill">custom</span>`:""}</span><input inputmode="decimal" id="rmin_${p.key}" value="${mn}" placeholder="${kind==="g"?"min":"default "+(p.min_val??"–")}" aria-label="${esc(p.label)} minimum"><input inputmode="decimal" id="rmax_${p.key}" value="${mx}" placeholder="${kind==="g"?"max":"default "+(p.max_val??"–")}" aria-label="${esc(p.label)} maximum"><button class="btn sec sm" data-rsave="${p.key}">Save</button>${o?`<button class="btn sec sm" data-rreset="${o.id}">Use default</button>`:""}</div>`}).join("")}</div>`;
 }
 if(t==="staff")b=staffTabHTML(A)+staffFieldsHTML(A);
 if(t==="mail")b=`<div class="card"><div class="muted">These addresses receive an email whenever a reading is out of range.</div>${A.recips.map(r=>`<div class="sample"><div class="g">${esc(r.email)}</div><button class="btn sec sm" data-rdel="${esc(r.email)}">Remove</button></div>`).join("")}<button class="btn sec sm" style="margin-top:10px" data-mailtest>Send test email</button><form class="inline" style="margin-top:8px" data-form="addmail"><input type="email" id="ne" placeholder="supervisor@example.com" required aria-label="Email address"><button class="btn sm" type="submit">Add</button></form></div>${alertLogHTML(A)}`;
 return header("Admin",esc(me.full_name||""),"home")+`<main>${tabs}${A.msg?`<div class="notice" role="status">${esc(A.msg)}</div>`:""}${b}</main>`;
}
function vModal(){
 const m=S.modal;if(!m)return"";
 return `<div class="modal" role="alertdialog" aria-modal="true" aria-label="Out-of-range values"><div class="m"><h2>⚠ Reading saved with out-of-range values</h2>${alertList(m.alerts)}<div>Notify your supervisor and take the required corrective action.${m.mail?" An alert email is sent to the configured supervisors.":""}</div><button class="btn" data-ack>Acknowledge</button></div></div>`;
}
function render(){
 const A=$("#app");let h;
 if(!S.user)h=vAuth();else if(!approved())h=vPending();
 else h=({home:vHome,new:vNew,sum:vSum,trend:vTrend,report:vReport,admin:vAdmin,chk:vChk,rot:vRot})[S.view]();
 const keep=document.activeElement&&document.activeElement.id;
 A.innerHTML=h+vModal();
 if(S.view==="report"&&S.user&&approved())requestAnimationFrame(fitSheets);
 if(S.view==="chk")drawSigs();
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
 if(!navigator.onLine)toast("Saved on this device only — will sync when online");
 render();await flush();
 if(navigator.onLine){const left=outbox.some(x=>x.id===row.id);toast(left?"⚠ NOT saved to the server yet: "+(syncErr||"will retry"):"✓ Saved to the server")}
}
async function admUpdate(id,patch){const{error}=await sb.from("profiles").update(patch).eq("id",id);S.adm.msg=error?error.message:"Saved.";await admLoad()}

/* ---------- events ---------- */
document.addEventListener("click",async e=>{
 const t=e.target.closest("button");if(!t)return;const D=t.dataset;
 if(D.ack!==undefined){S.modal=null;render();return}
 if(D.mode){S.auth={mode:D.mode,err:"",info:"",busy:false};render();return}
 if(D.refresh!==undefined){await boot();return}
 if(D.signout!==undefined){if((outbox.length||dbox.length)&&!confirm("Some readings are not synced yet. Sign out anyway?"))return;await sb.auth.signOut();S.user=null;me=null;setLS("me",null);S.view="home";render();return}
 if(D.go){
  if(D.go==="new"){if(!S.body){toast("No body of water is set up for this facility.");return}newDraft(S.body)}
  S.view=D.go;if(["home","sum","trend","report","chk","rot"].includes(D.go))refreshData();if(D.go==="admin"){S.adm.msg="";admLoad()}render();window.scrollTo(0,0);return}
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
 if(D.rpdf!==undefined){await downloadRotationPDF();return}
 if(D.retrysync!==undefined){outbox.forEach(x=>delete x.conflict);await flush();toast(outbox.length?"Still not synced: "+syncErr:"All readings synced");return}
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
/* ====================== Checklist + Rotation tabs ====================== */
const CHK=[
{id:"A",t:"Entrance, public areas & staff spaces",items:["Entrance, walkways, fountains, signs, fans, and landscaped areas are clean, accessible, and in good condition.","Offices and break rooms are clean and orderly; floors are clean/non-slip; trash is removed; furniture and windows are in good condition.","POS Systems working properly.","Safe Locked, Secured and Petty cash is accounted for; Safe Log up to date.","Department of Health Inspection report posted and visible.","Bulletin boards and emergency phone listings are current; computers, safe, and cameras appear operational/secured as applicable.","Lighting works in deck, facility, and surrounding parking areas; perimeter/fences/gates are intact and secure."]},
{id:"B",t:"First aid & emergency equipment",items:["AED is readily available and appears ready for use; required backboards and associated equipment are present.","Rescue tubes, shepherd’s crook, life vests, CPR training manikins (if required), and other required rescue equipment are present and serviceable.","First-aid supplies, gauze/bandages, incident report forms, eyewash station/supplies, and emergency contact list are available.","Fire extinguishers are present, accessible, and within inspection requirements; emergency access is unobstructed."]},
{id:"C",t:"Pool deck, showers, locker rooms & lavatories",items:["Deck and shower areas are clean; walls/deck are free of visible algae; drains are clear; showers function without obvious leaks.","Deck, steps, benches, and floors are stable, non-slip, and free of cracks, broken concrete, tiles, trip hazards, or obstructions.","Furniture, tables, umbrellas, lockers, benches, and signage are in good condition; umbrellas are closed when required.","Electrical outlets have covers; no loose electrical cords or apparent electrical hazards are present on deck.","Locker rooms/restrooms: floors and drains clean; toilets/urinals, mirrors, signs, and fixtures in good condition; supplies stocked; trash emptied."]},
{id:"D",t:"Pool safety & water systems",items:["Lifeguard stands are stable and equipped; rescue equipment is in position; required safety signs are posted and legible.","Pool ladders, handholds, gutters, lifelines/buoys, tiles, drain covers, and inlet fittings appear secure and undamaged.","Pool water is clear enough to see the deepest area and is free of visible floating debris; pool drains are clear and secured.","Pumps, filters/hair strainers, skimmer baskets/overflow channels, flow meters, gauges, and chemical feeders/controllers appear operational.","Chemical readings (test kit/controller), pH, chlorine, ORP, influent/effluent, flow, temperature, and chemical supply levels are recorded in the required log.","Chemical hoses/fittings are secure; chemical storage and tanks/barrels appear secure; no visible leak, spill, or unsafe condition is present."]},
{id:"E",t:"Slides, water features & attractions (if present)",items:["Slide/attraction structures, supports, nuts, bolts, and other fasteners show no visible looseness, missing parts, rust, or damage.","Slide surfaces are free of visible cracks, chips, sharp/rough edges, damaged sections, and protruding hardware; joints/connections appear sound.","Head bumpers, netting, guardrails, barriers, stairs, handholds, and access points are present, secure, clean, and non-slip.","Slide entry/exit and runout areas are clear; steps and attraction entrances/exits are free of algae and obstructions.","Water features operate as intended; posted signs are present and readable; river ride tubes are available and in usable condition.","Accessible lift (where provided) appears operational; report defects and restrict use if safety/access is affected.","No obvious water leakage, exposed sharp edges, unsafe openings, or other immediate hazard is visible."]},
{id:"F",t:"General maintenance, concession & surroundings",items:["Pools are vacuumed as scheduled; lights/fixtures are in good condition; water and deck areas are clean and maintained.","Trees/landscaping are maintained; no hazardous limbs, weeds, standing water, or damaged shade structures create a visible hazard.","Trash containers are emptied and lined; concession area is clean and secured when closed; tables/umbrellas are safely arranged.","No recent storm, flooding, vandalism, or other event appears to have damaged the facility or made an area unsafe."]}];
const CHK_N=CHK.reduce((s,x)=>s+x.items.length,0);
const RSHIFTS=["AM","MID-DAY","PM"];
const rotDefault=()=>{const h=new Date().getHours();return h<11?"AM":h<16?"MID-DAY":"PM"};
const nowHM=()=>{const n=new Date();return pad(n.getHours())+":"+pad(n.getMinutes())};
const stamp=()=>{const n=new Date();return mdy(ymd(n))+" · "+t12(nowHM())};

/* ---- storage + sync of daily documents (one row per kind/facility/day/shift) ---- */
let dcache=LS("docs",{}), dbox=LS("dbox",[]), dFlushing=false, dTimer=null;
const dK=(k,f,d,s)=>`${k}|${f}|${d}|${s||""}`;
const getDoc=(k,f,d,s)=>{const key=dK(k,f,d,s);return dbox.find(x=>x.key===key)||dcache[key]||null};
const getP=(o,p)=>p.split(".").reduce((x,k)=>x==null?undefined:x[k],o);
function setP(o,p,v){const ks=p.split(".");let x=o;ks.slice(0,-1).forEach(k=>{if(x[k]==null||typeof x[k]!=="object")x[k]={};x=x[k]});if(v===undefined)delete x[ks.at(-1)];else x[ks.at(-1)]=v}
async function pullDocs(fid,from,to){
 if(!sb||!navigator.onLine||!S.user||!approved()||!fid)return false;
 try{const{data,error}=await sb.from("daily_docs").select("*").eq("facility_id",fid).gte("doc_date",from).lte("doc_date",to);
  if(error){S.docsErr=error.message;return false}
  S.docsErr="";data.forEach(r=>{const k=dK(r.kind,r.facility_id,r.doc_date,r.shift);dcache[k]={...r,key:k}});
  const old=addDays(today(),-45);Object.keys(dcache).forEach(k=>{if(dcache[k].doc_date<old)delete dcache[k]});
  setLS("docs",dcache);return true}catch(e){return false}
}
function editDoc(kind,fid,date,shift,fn){
 const key=dK(kind,fid,date,shift),cur=getDoc(kind,fid,date,shift);
 const doc=cur?JSON.parse(JSON.stringify(cur)):{key,kind,facility_id:fid,doc_date:date,shift:shift||"",data:{}};
 fn(doc.data);doc.staff_name=me?.full_name||"";doc.updated_at=new Date().toISOString();
 dbox=dbox.filter(x=>x.key!==key);dbox.push(doc);setLS("dbox",dbox);
 clearTimeout(dTimer);dTimer=setTimeout(flushDocs,1200);return doc;
}
const idle=()=>{const a=document.activeElement;return !a||!/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)};
async function flushDocs(){
 if(!sb||!navigator.onLine||!dbox.length||dFlushing||!approved())return;
 dFlushing=true;
 for(const d of [...dbox]){
  const row={kind:d.kind,facility_id:d.facility_id,doc_date:d.doc_date,shift:d.shift,data:d.data,staff_name:d.staff_name};
  const{data,error}=await sb.from("daily_docs").upsert(row,{onConflict:"kind,facility_id,doc_date,shift"}).select().single();
  if(error){S.docsErr=error.message;break}
  S.docsErr="";
  const cur=dbox.find(x=>x.key===d.key);if(cur&&cur.updated_at===d.updated_at)dbox=dbox.filter(x=>x.key!==d.key);
  dcache[d.key]={...data,key:d.key};
  if(d.kind==="checklist")await notifyFindings(dcache[d.key]);
 }
 setLS("dbox",dbox);setLS("docs",dcache);dFlushing=false;
 if(idle())render();
}
async function notifyFindings(doc){
 const f=doc.data.find||{};
 for(const k of Object.keys(f)){const x=f[k];if(!x.saved||x.mailed)continue;
  try{const{data,error}=await sb.functions.invoke(ALERT_FN,{body:{doc_id:doc.id,finding:k}});
   if(error)throw new Error(await fnError(error));
   logAlert("incident",true,(data&&data.message)||"ok",doc.facility_id);
   const at=x.savedAt;
   editDoc("checklist",doc.facility_id,doc.doc_date,"",D=>{const y=D.find&&D.find[k];if(y&&y.savedAt===at)y.mailed=true});
  }catch(e){toast("Supervisor email NOT sent: "+e.message);logAlert("incident",false,e.message,doc.facility_id)}
 }
}

/* ---- Checklist ---- */
const cdoc=()=>{const C=S.c=S.c||{d:today(),open:{},miss:false};return{C,doc:getDoc("checklist",S.fac,C.d,"")}};
function cedit(fn){const{C}=cdoc();return editDoc("checklist",S.fac,C.d,"",D=>{D.hdr=D.hdr||{};if(D.hdr.emp==null)D.hdr.emp=me?.full_name||"";if(D.hdr.time==null)D.hdr.time=nowHM();fn(D);if(!D._sub)delete D.submitted;delete D._sub})}
const inp=(path,label,val,o={})=>`<div class="field"><label for="i_${path.replace(/\./g,"_")}">${label}</label><input id="i_${path.replace(/\./g,"_")}" data-cp="${path}" value="${esc(val??"")}" ${o.type?`type="${o.type}"`:""} ${o.ph?`placeholder="${o.ph}"`:""} ${o.mode?`inputmode="${o.mode}"`:""}></div>`;
function tri(key,v,miss){return `<div class="tri ${miss?"miss":""}">${["OK","ISSUE","N/A"].map(o=>`<button data-cb="chk.${key}:${o}" class="${v===o?"on t"+o.replace("/",""):""}">${v===o&&o==="OK"?"✓ OK":v===o&&o==="ISSUE"?"⚠ ISSUE":o}</button>`).join("")}</div>`}
function findForm(key,D){
 const x=(D.find||{})[key]||{},st=x.mailed?`<div class="okline">✓ Saved · supervisor emailed</div>`:x.saved?`<div class="okline">✓ Saved · email will be sent when online</div>`:"";
 return `<div class="findbox"><b>${x.saved?"Finding":"⚠ Finding"} ${key.startsWith("m")?"":"· item "+key}</b>
 ${inp("find."+key+".loc","Location / issue observed",x.loc)}
 <div class="two"><div class="field"><label for="i_find_${key}_pri">Priority</label><select id="i_find_${key}_pri" data-cp="find.${key}.pri"><option value="">Select…</option>${["High","Medium","Low"].map(p=>`<option ${x.pri===p?"selected":""}>${p}</option>`).join("")}</select></div>${inp("find."+key+".wo","W/O #",x.wo)}</div>
 ${inp("find."+key+".act","Action taken / area restricted",x.act)}
 ${inp("find."+key+".sup","Supervisor notified / time",x.sup)}
 ${st}<button class="btn sm" data-cfs="${key}">${x.saved?"Update &amp; notify again":"Save finding &amp; notify supervisor"}</button></div>`;
}
function vChk(){
 const{C,doc}=cdoc(),D=doc?doc.data:{},H=D.hdr||{},chk=D.chk||{},clo=D.clo||{},sig=D.sig||{},fnd=D.find||{};
 const ans=CHK.reduce((n,s)=>n+s.items.filter((_,i)=>chk[s.id+i]).length,0),iss=Object.values(chk).filter(v=>v==="ISSUE").length;
 const fac=facilities.find(f=>f.id===S.fac)||{};
 const secs=CHK.map(s=>{
  const n=s.items.filter((_,i)=>chk[s.id+i]).length,is=s.items.filter((_,i)=>chk[s.id+i]==="ISSUE").length,open=C.open[s.id],done=n===s.items.length;
  const items=open?`<div class="mk"><button class="btn sec sm" data-cmark="${s.id}:OK">Mark all OK</button><button class="btn sec sm" data-cmark="${s.id}:N/A">Mark all N/A</button></div>`+s.items.map((t,i)=>{const k=s.id+i,v=chk[k];return `<div class="citem"><div>${esc(t)}</div>${tri(k,v,C.miss&&!v)}${v==="ISSUE"?findForm(k,D):""}</div>`}).join(""):"";
  return `<div class="card csec"><button class="chead" data-csec="${s.id}" aria-expanded="${!!open}"><span>${s.id}. ${esc(s.t)}</span>${is?`<span class="badge">⚠ ${is}</span>`:""}<span class="cnt ${done?"ok":""}">${done?"✓ ":""}${n}/${s.items.length}</span><span class="chev ${open?"o":""}">›</span></button>${items}</div>`}).join("");
 const keys=Object.keys(fnd).filter(k=>fnd[k].loc||fnd[k].act);
 const manual=Object.keys(fnd).filter(k=>k[0]==="m");
 const G=`<div class="card"><b>G. Findings &amp; action taken</b><div class="muted">Items marked ISSUE are added here automatically.</div>${keys.length?keys.map((k,i)=>{const x=fnd[k];return `<div class="frow"><div><b>#${i+1}</b> ${esc(x.loc||"")}<span class="pill ${x.pri==="High"?"bad":x.pri==="Medium"?"pend":""}">${esc(x.pri||"")}</span></div><div class="muted">${esc(x.act||"")}</div><div class="muted">W/O ${esc(x.wo||"—")} · ${esc(x.sup||"—")} · ${x.mailed?"✓ emailed":x.saved?"saved":"not saved"}</div></div>`}).join(""):`<div class="muted" style="margin-top:8px">No findings.</div>`}${manual.map(k=>findForm(k,D)).join("")}<button class="btn sec" data-cadd>＋ Add another finding</button></div>`;
 const yn=(path,opts)=>`<div class="seg">${opts.map(o=>`<button data-cb="${path}:${o}" class="${getP(D,path)===o?"on":""}">${o}</button>`).join("")}</div>`;
 const H2=`<div class="card"><b>H. Closure / escalation</b>
 <div class="q">Any pool, attraction or area restricted/closed?${yn("clo.closed",["No","Yes"])}</div>${inp("clo.area","Area restricted / closed",clo.area)}
 <div class="q">Barriers/signs placed where needed?${yn("clo.barriers",["N/A","Yes","No"])}</div>
 <div class="q">Park Manager/supervisor notified?${yn("clo.notified",["Yes","No"])}</div>${inp("clo.wo","Work order / incident report #",clo.wo)}
 <div class="q">Unresolved issue remains?${yn("clo.unres",["No","Yes"])}</div>
 ${clo.unres==="Yes"?`<div class="err">Keep the affected area closed/restricted and follow up. A work order alone does not make equipment safe.</div>`:""}</div>`;
 const pad2=(k,l,who)=>`<div class="sigbox"><b>${l}</b>${inp("sig."+k+"n","Printed name",sig[k+"n"])}<div class="lbl">Signature</div><canvas class="sigpad" data-sigk="${k}" width="640" height="200" aria-label="Signature pad"></canvas><div class="sigrow"><button class="btn sec sm" data-csigc="${k}">Clear</button><span class="muted">${sig[k+"t"]?esc(sig[k+"t"]):"Sign with your finger"}</span></div></div>`;
 const I=`<div class="card"><b>I. Certification &amp; two signatures</b><div class="muted">By signing, each employee confirms the role performed and that entries are accurate to the best of their knowledge. The second signature is a check/review and does not replace required specialist inspections or chemical logs.</div>${pad2("e1","Employee 1 — Inspector")}${pad2("e2","Employee 2 — Second check / review")}</div>`;
 const sub=D.submitted?`<div class="notice ok">✓ Submitted by ${esc(D.submitted.by)} · ${esc(D.submitted.at)}. Any change requires submitting again.</div>`:"";
 return header("Safety checklist",esc(facName(S.fac)))+`<main>
 ${S.docsErr?`<div class="err">Cannot sync the checklist: ${esc(S.docsErr)} (run the latest SQL migration in Supabase).</div>`:""}
 <div class="card">${facSel()}<div class="field"><label for="cdate">Date</label><input type="date" id="cdate" value="${C.d}" max="${today()}"></div>
 <div class="two">${inp("hdr.time","Inspection time",H.time??nowHM(),{type:"time"})}${inp("hdr.weather","Weather / conditions",H.weather)}</div>
 <div class="two">${inp("hdr.emp","Employee name",H.emp??me?.full_name??"")}${inp("hdr.mgr","Supervisor / manager",H.mgr)}</div>
 ${fac.supervisor_email?`<div class="muted">Incident emails go to ${esc(fac.supervisor_email)}</div>`:`<div class="muted">No supervisor email set for this facility (Admin › Facilities). Incident emails go to the alert list.</div>`}</div>
 ${sub}
 <div class="muted"><b>OK</b> = no visible concern · <b>ISSUE</b> = concern found · <b>N/A</b> = not present/not applicable. Do not repair equipment unless authorized. If a serious or uncertain hazard is found, prevent access and notify the Park Manager/supervisor immediately.</div>
 <div class="card"><div class="prog"><b>${ans} of ${CHK_N} items answered</b>${iss?`<span class="bad">⚠ ${iss} issue${iss>1?"s":""}</span>`:""}</div><div class="bar"><i style="width:${Math.round(ans/CHK_N*100)}%"></i></div></div>
 ${secs}${G}${H2}${I}
 <button class="btn" data-csub>Submit checklist</button>
 <button class="btn sec" data-cpdf>Download PDF (Checklist)</button>
 <div class="muted">SAFETY REMINDER: if a condition may cause serious injury, prevent access and notify the supervisor immediately. Do not attempt unauthorized repairs.</div></main>`+nav("chk");
}
function drawSigs(){
 const D=(cdoc().doc||{}).data||{};
 document.querySelectorAll("canvas.sigpad").forEach(cv=>{const u=(D.sig||{})[cv.dataset.sigk];if(!u)return;const im=new Image();im.onload=()=>cv.getContext("2d").drawImage(im,0,0,cv.width,cv.height);im.src=u});
}
function submitChecklist(){
 const{C,doc}=cdoc(),D=doc?doc.data:{},chk=D.chk||{},fnd=D.find||{};
 const miss=[];CHK.forEach(s=>s.items.forEach((_,i)=>{if(!chk[s.id+i])miss.push(s.id)}));
 if(miss.length){C.miss=true;[...new Set(miss)].forEach(id=>C.open[id]=true);toast(`${miss.length} item${miss.length>1?"s":""} still unanswered.`);render();return}
 const bad=Object.keys(chk).filter(k=>chk[k]==="ISSUE"&&!(fnd[k]&&fnd[k].saved));
 if(bad.length){const id=bad[0][0];C.open[id]=true;toast(`Save the finding for item ${bad[0]} first.`);render();return}
 const s=D.sig||{};
 if(!(D.hdr&&D.hdr.emp)||!s.e1n||!s.e1){toast("Employee 1 needs a printed name and signature.");return}
 cedit(d=>{d._sub=1;d.submitted={by:me?.full_name||"",at:stamp()}});C.miss=false;toast("Checklist submitted");render();flushDocs();
}

/* ---- Rotation ---- */
const rdoc=()=>{const R=S.r=S.r||{d:today(),shift:rotDefault()};return{R,doc:getDoc("rotation",S.fac,R.d,R.shift)}};
function redit(fn){const{R}=rdoc();return editDoc("rotation",S.fac,R.d,R.shift,fn)}
const LGST={on:["On duty","on"],late:["Late","late"],no:["No show","no"]};
function rsel(path,val,names,label){
 const opts=[...new Set([...names,...(val?[val]:[])])];
 return `<div class="slot"><label for="i_${path.replace(/\./g,"_")}">${label}</label><select id="i_${path.replace(/\./g,"_")}" data-cp="${path}"><option value="">Assign…</option>${opts.map(n=>`<option ${n===val?"selected":""}>${esc(n)}</option>`).join("")}</select></div>`;
}
function rotRemain(D,fac){
 const iv=D.interval||fac.rotation_min||20;if(!D.lastRot)return{txt:"Not started",due:false,iv};
 const ms=new Date(D.lastRot).getTime()+iv*60000-Date.now(),a=Math.abs(Math.round(ms/1000));
 return{txt:(ms<0?"Due ":"")+pad(Math.floor(a/60))+":"+pad(a%60),due:ms<0,iv};
}
function vRot(){
 const{R,doc}=rdoc(),D=doc?doc.data:{},fac=facilities.find(f=>f.id===S.fac)||{},lg=D.lg||{},rr=rotRemain(D,fac);
 const names=Object.values(lg).filter(x=>x&&x.n&&x.s!=="no").map(x=>x.n.trim()).filter(Boolean);
 const ro=roster.filter(x=>x.facility_id===S.fac).sort((p,q)=>(p.last_name+p.first_name).localeCompare(q.last_name+q.first_name)).map(x=>`${stName(x)} (${x.position})`);
 const rows=[...Array(8)].map((_,i)=>{const x=lg[i]||{},st=LGST[x.s];
  const used=new Set(Object.entries(lg).filter(([k,y])=>+k!==i&&y&&y.n).map(([k,y])=>y.n));
  const opts=[...new Set([...ro.filter(n=>!used.has(n)),...(x.n?[x.n]:[])])];
  const ctl=ro.length?`<select data-cp="lg.${i}.n" id="i_lg_${i}_n" aria-label="Staff member ${i+1}"><option value="">Select staff…</option>${opts.map(n=>`<option ${n===x.n?"selected":""}>${esc(n)}</option>`).join("")}</select>`:`<input data-cp="lg.${i}.n" id="i_lg_${i}_n" aria-label="Lifeguard ${i+1} name" placeholder="Name" value="${esc(x.n||"")}">`;
  return `<div class="lgrow"><span class="num">${i+1}</span>${ctl}<button class="st ${st?st[1]:""}" data-ccy="lg.${i}.s">${st?st[0]:"Status"}</button></div>`}).join("");
 const slots=(prefix,n,label)=>[...Array(n)].map((_,i)=>rsel(`${prefix}.${i+1}`,(D[prefix]||{})[i+1],names,`${label} ${i+1}`)).join("");
 return header("Lifeguard rotation",esc(facName(S.fac)))+`<main>
 ${S.docsErr?`<div class="err">Cannot sync the rotation sheet: ${esc(S.docsErr)} (run the latest SQL migration in Supabase).</div>`:""}
 <div class="card">${facSel()}<div class="field"><label for="rdate">Date</label><input type="date" id="rdate" value="${R.d}" max="${today()}"></div>${inp("sup","Supervisor",D.sup??"")}</div>
 ${seg(RSHIFTS,RSHIFTS.indexOf(R.shift),"rsh")}
 <div class="card timer ${rr.due?"due":""}"><div class="two"><div><div class="muted">${rr.due?"Rotation due":"Next rotation in"}</div><div class="big" id="rcount" data-last="${D.lastRot||""}" data-iv="${rr.iv}">${rr.txt}</div></div>
 <div class="field"><label for="i_interval">Interval (minutes)</label><select id="i_interval" data-cp="interval" data-num="1">${[15,20,25,30].map(m=>`<option ${m===rr.iv?"selected":""}>${m}</option>`).join("")}</select></div></div>
 <div class="muted">${esc(fac.name||"")} default: ${fac.rotation_min||20} min. Usually 15–30 min depending on how many lifeguards are rotating.</div>
 <button class="btn" data-rrot>Rotate now</button></div>
 <div class="card"><b>Staff / attendance</b>${ro.length?`<div class="muted">Staff assigned to ${esc(facName(S.fac))}. Manage the list in Admin › Staff.</div>`:`<div class="muted">No staff assigned to this facility yet (Admin › Staff). You can type names for now.</div>`}${rows}${inp("late","Late / no show notes",D.late)}</div>
 <div class="card"><b>Lifeguard stands</b><div class="muted">Only lifeguards who are not “No show” are offered.</div>${slots("stands",8,"Stand")}</div>
 <div class="card"><b>Deck supervisors</b>${slots("deck",4,"Deck")}</div>
 <div class="card"><b>Standing position</b>${slots("standing",2,"Standing")}</div>
 <div class="card"><b>Break rotation / coverage</b>${slots("brk",4,"Break")}</div>
 <div class="card"><b>Rotation log</b>${(D.log||[]).length?[...D.log].reverse().map(l=>`<div class="frow"><b>${esc(l.t)}</b> ${esc(l.x)}</div>`).join(""):`<div class="muted">Tap “Rotate now” each time you rotate; the time is saved here.</div>`}</div>
 <div class="card"><div class="field"><label for="i_notes">Rotation / safety notes</label><textarea id="i_notes" data-cp="notes" rows="3">${esc(D.notes||"")}</textarea></div></div>
 <button class="btn sec" data-rpdf>Download PDF (Rotation)</button>
 <div class="muted" role="status">${dbox.some(x=>x.kind==="rotation")?"◐ Saving…":"● Saved"}</div></main>`+nav("rot");
}
setInterval(()=>{const el=document.getElementById("rcount");if(!el||!el.dataset.last)return;const fac=facilities.find(f=>f.id===S.fac)||{};
 const r=rotRemain({lastRot:el.dataset.last,interval:+el.dataset.iv},fac);el.textContent=r.txt;el.parentElement.parentElement.parentElement.classList.toggle("due",r.due)},1000);

/* ---- Summary status + admin settings ---- */
function dayStatusHTML(date){
 const c=getDoc("checklist",S.fac,date,""),D=c?c.data:null;
 const n=D?CHK.reduce((a,s)=>a+s.items.filter((_,i)=>(D.chk||{})[s.id+i]).length,0):0,iss=D?Object.values(D.chk||{}).filter(v=>v==="ISSUE").length:0;
 const cs=D&&D.submitted?`<span class="pill ok">Submitted · ${esc(D.submitted.by)}</span>`:D?`<span class="pill pend">In progress ${n}/${CHK_N}</span>`:`<span class="pill">Not started</span>`;
 const rs=RSHIFTS.map(s=>{const r=getDoc("rotation",S.fac,date,s);const k=r&&r.data.log?r.data.log.length:0;return `<span class="pill ${r?"ok":""}">${s}${r?` · ${k}`:""}</span>`}).join(" ");
 return `<div class="card"><div><b>Checklist</b> ${cs}${iss?` <span class="badge">⚠ ${iss}</span>`:""} <button class="lnk" data-go="chk">Open</button></div><div style="margin-top:8px"><b>Rotation</b> ${rs} <button class="lnk" data-go="rot">Open</button></div></div>`;
}
const facSettingsHTML=f=>`<div class="rng" style="margin-top:10px"><span class="muted">Default rotation interval (min) and supervisor email for incident alerts</span><input inputmode="numeric" id="frm_${f.id}" value="${f.rotation_min||20}" aria-label="Rotation minutes"><input type="email" id="fse_${f.id}" placeholder="supervisor@miamigov.com" value="${esc(f.supervisor_email||"")}" aria-label="Supervisor email"><button class="btn sec sm" data-fsave="${f.id}">Save</button></div>`;


/* ---- Staff roster (admin) + alert log ---- */
const stName=x=>`${x.first_name} ${x.last_name}`;
function staffTabHTML(A){
 const ed=A.sedit?(A.staff||[]).find(x=>x.id===A.sedit):null,f=ed||{},flt=A.sfil||"all";
 const list=(A.staff||[]).filter(x=>flt==="all"||String(x.facility_id)===String(flt));
 const fo=(sel,none)=>`<option value="">${none}</option>`+facilities.map(x=>`<option value="${x.id}" ${String(sel)===String(x.id)?"selected":""}>${esc(x.name)}</option>`).join("");
 return (A.staffErr?`<div class="err">Staff list unavailable: ${esc(A.staffErr)} (run the latest SQL migration “v12”).</div>`:"")+
 `<div class="card"><b>${ed?"Edit staff member":"Add staff member"}</b>
 <div class="two"><div class="field"><label for="sf_first">First name</label><input id="sf_first" value="${esc(f.first_name||"")}" autocomplete="off"></div><div class="field"><label for="sf_last">Last name</label><input id="sf_last" value="${esc(f.last_name||"")}" autocomplete="off"></div></div>
 <div class="two"><div class="field"><label for="sf_pos">Position</label><select id="sf_pos"><option value="">Select…</option>${POS.concat(f.position&&!POS.includes(f.position)?[f.position]:[]).map(p=>`<option ${f.position===p?"selected":""}>${esc(p)}</option>`).join("")}</select></div><div class="field"><label for="sf_phone">Phone number</label><input id="sf_phone" type="tel" inputmode="tel" value="${esc(f.phone||"")}" autocomplete="off"></div></div>
 <div class="field"><label for="sf_fac">Assigned facility</label><select id="sf_fac">${fo(f.facility_id,"— None —")}</select></div>
 ${sfields.map(q=>{const val=(f.extra||{})["f"+q.id]||"";const id="sx_"+q.id;const inp=q.ftype==="select"?`<select id="${id}"><option value="">—</option>${q.options.split(",").map(s=>s.trim()).filter(Boolean).map(o=>`<option ${val===o?"selected":""}>${esc(o)}</option>`).join("")}</select>`:`<input id="${id}" type="${q.ftype==="date"?"date":q.ftype==="number"?"number":"text"}" value="${esc(val)}" autocomplete="off">`;return `<div class="field"><label for="${id}">${esc(q.label)}</label>${inp}</div>`}).join("")}
 <div class="row" style="margin-top:12px;gap:8px"><button class="btn sm" data-stsave>${ed?"Save changes":"Add staff member"}</button>${ed?`<button class="btn sec sm" data-stcancel>Cancel</button>`:""}</div></div>
 <div class="card"><div class="field"><label for="sfil">Show facility</label><select id="sfil">${`<option value="all">All facilities</option>`+facilities.map(x=>`<option value="${x.id}" ${String(flt)===String(x.id)?"selected":""}>${esc(x.name)}</option>`).join("")}</select></div><div class="muted" style="margin-top:6px">${list.length} staff member${list.length===1?"":"s"}</div></div>`+
 list.map(x=>`<div class="card"><div><b>${esc(x.last_name)}, ${esc(x.first_name)}</b> <span class="pill">${esc(x.position)}</span></div><div class="muted">${esc((facilities.find(y=>y.id===x.facility_id)||{}).name||"No facility")}${x.phone?` · <a href="tel:${esc(x.phone)}">${esc(x.phone)}</a>`:""}</div>${sfields.map(q=>(x.extra||{})["f"+q.id]?`<div class="muted">${esc(q.label)}: ${esc((x.extra||{})["f"+q.id])}</div>`:"").join("")}<div class="row" style="margin-top:8px;gap:8px"><button class="btn sec sm" data-stedit="${x.id}">Edit</button><button class="btn sec sm" data-stdel="${x.id}">Delete</button></div></div>`).join("");
}
function staffFieldsHTML(A){
 const ef=A.fedit?sfields.find(x=>x.id===A.fedit):null,g=ef||{};
 return `<div class="card"><b>${ef?"Edit field":"Custom staff fields"}</b><div class="muted" style="margin:4px 0 8px">Extra fields shown on every staff record (e.g. certification expiry).</div>
 ${ef?"":sfields.map(q=>`<div class="row" style="gap:8px;align-items:center;margin-bottom:6px"><span style="flex:1"><b>${esc(q.label)}</b> <span class="muted">${esc(q.ftype)}${q.ftype==="select"?": "+esc(q.options):""}</span></span><button class="btn sec sm" data-sfedit="${q.id}">Edit</button><button class="btn sec sm" data-sfdel="${q.id}">Delete</button></div>`).join("")||`<div class="muted">No custom fields yet.</div>`}
 <div class="field"><label for="sfl_label">Field name</label><input id="sfl_label" value="${esc(g.label||"")}" autocomplete="off"></div>
 <div class="two"><div class="field"><label for="sfl_type">Type</label><select id="sfl_type">${["text","date","number","select"].map(t=>`<option ${g.ftype===t?"selected":""}>${t}</option>`).join("")}</select></div><div class="field"><label for="sfl_opts">Options (for “select”, comma separated)</label><input id="sfl_opts" value="${esc(g.options||"")}" autocomplete="off"></div></div>
 <div class="row" style="gap:8px;margin-top:10px"><button class="btn sm" data-sfsave>${ef?"Save field":"Add field"}</button>${ef?`<button class="btn sec sm" data-sfcancel>Cancel</button>`:""}</div></div>`;
}
function alertLogHTML(A){
 const L=A.log||[];
 return `<div class="card" style="margin-top:12px"><b>Recent alert attempts</b><div class="muted">Each time the app tries to send an alert email, the result is recorded here.</div>${L.length?L.map(x=>`<div class="frow"><b>${x.ok?"✓":"✗"} ${esc(x.kind)}</b> · ${new Date(x.created_at).toLocaleString()}<div class="muted">${esc(x.detail||"")}</div></div>`).join(""):`<div class="muted" style="margin-top:8px">No attempts yet. Save a reading with an out-of-range value to test.</div>`}</div>`;
}

/* ---- Checklist PDF: pages 1-2 of the paper form (Letter portrait) ---- */
function pdfMulti(pages,PWt,PHt){
 const enc=s=>new TextEncoder().encode(s),parts=[],offs=[];let len=0;
 const push=u=>{parts.push(u);len+=u.length};
 const obj=(id,body)=>{offs[id]=len;push(enc(`${id} 0 obj\n`));push(typeof body==="string"?enc(body):body);push(enc("\nendobj\n"))};
 push(enc("%PDF-1.4\n"));
 const n=pages.length,pid=i=>3+i*3,cid=i=>4+i*3,iid=i=>5+i*3;
 obj(1,"<< /Type /Catalog /Pages 2 0 R >>");
 obj(2,`<< /Type /Pages /Kids [${pages.map((_,i)=>pid(i)+" 0 R").join(" ")}] /Count ${n} >>`);
 pages.forEach((p,i)=>{
  const bin=atob(p.url.split(",")[1]),img=new Uint8Array(bin.length);for(let k=0;k<bin.length;k++)img[k]=bin.charCodeAt(k);
  obj(pid(i),`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PWt} ${PHt}] /Contents ${cid(i)} 0 R /Resources << /XObject << /Im0 ${iid(i)} 0 R >> >> >>`);
  const cs=`q ${PWt} 0 0 ${PHt} 0 0 cm /Im0 Do Q`;obj(cid(i),`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`);
  offs[iid(i)]=len;push(enc(`${iid(i)} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`));push(img);push(enc("\nendstream\nendobj\n"));
 });
 const total=3+n*3,xr=len;let x=`xref\n0 ${total}\n0000000000 65535 f \n`;for(let i=1;i<total;i++)x+=String(offs[i]).padStart(10,"0")+" 00000 n \n";
 push(enc(x+`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xr}\n%%EOF`));
 return new Blob(parts,{type:"application/pdf"});
}
const loadImg=u=>new Promise(r=>{if(!u)return r(null);const i=new Image();i.onload=()=>r(i);i.onerror=()=>r(null);i.src=u});
async function checklistCanvases(fid,date){
 const doc=getDoc("checklist",fid,date,""),D=doc?doc.data:{},H=D.hdr||{},chk=D.chk||{},fnd=D.find||{},clo=D.clo||{},sig=D.sig||{};
 const logo=await loadLogo(),s1=await loadImg(sig.e1),s2=await loadImg(sig.e2);
 const PW=612,PH=792,M=36,W=PW-2*M,k=200/72,BL="#1F4E79",RED="#B3261E",F="Helvetica, Arial, sans-serif";
 const mk=()=>{const cv=document.createElement("canvas");cv.width=Math.round(PW*k);cv.height=Math.round(PH*k);const c=cv.getContext("2d");c.scale(k,k);c.fillStyle="#fff";c.fillRect(0,0,PW,PH);c.textBaseline="alphabetic";return[cv,c]};
 const secs=l=>CHK.filter(s=>l.includes(s.id));
 const findKeys=Object.keys(fnd).filter(x=>fnd[x].loc||fnd[x].act).sort((a,b)=>{const o=x=>x[0]==="m"?"Z"+x:x;return o(a).localeCompare(o(b))});
 const toolkit=c=>{
  const font=(sz,w,st)=>{c.font=`${st||""} ${w||""} ${sz}px ${F}`.trim()};
  const wrap=(t,w)=>{const L=[];String(t).split("\n").forEach(par=>{let l="";for(const x of par.split(" ")){const tt=l?l+" "+x:x;if(c.measureText(tt).width>w&&l){L.push(l);l=x}else l=tt}L.push(l)});return L};
  const box=(x,y,w,h,fill,stroke)=>{if(fill){c.fillStyle=fill;c.fillRect(x,y,w,h)}if(stroke!==false){c.strokeStyle="#7A8A94";c.lineWidth=.4;c.strokeRect(x,y,w,h)}};
  const cbox=(cx,cy,sz,on,col)=>{c.strokeStyle="#333";c.lineWidth=.6;c.strokeRect(cx-sz/2,cy-sz/2,sz,sz);if(on){c.strokeStyle=col||"#000";c.lineWidth=1.3;c.beginPath();c.moveTo(cx-sz*.32,cy);c.lineTo(cx-sz*.07,cy+sz*.3);c.lineTo(cx+sz*.36,cy-sz*.32);c.stroke()}};
  return{font,wrap,box,cbox};
 };
 const draw=(c,f,page)=>{
  const{font,wrap,box,cbox}=toolkit(c);let y=M-6;
  c.fillStyle="#000";c.textAlign="left";
  const lh=f+2.2;
  const section=(s)=>{
   font(f+1,"bold");c.fillStyle=BL;c.textAlign="left";c.fillText(`${s.id}. ${s.t.toUpperCase().replace("(IF PRESENT)","(IF PRESENT)")}`,M,y+f);y+=f+5;
   const cw=36,iw=W-3*cw;
   box(M,y,W,f+6,BL);c.fillStyle="#fff";font(f,"bold");c.textAlign="left";c.fillText("CHECK ITEM",M+3,y+f+1.5);c.textAlign="center";["OK","ISSUE","N/A"].forEach((t,i)=>c.fillText(t,M+iw+cw*i+cw/2,y+f+1.5));y+=f+6;
   s.items.forEach((it,i)=>{font(f,chk[s.id+i]==="ISSUE"?"bold":"");const L=wrap(it,iw-8),h=Math.max(L.length*(f+1.6)+5,f*2.1);
    const v=chk[s.id+i];box(M,y,iw,h,v==="ISSUE"?"#FFF1F0":null);
    c.fillStyle="#000";c.textAlign="left";font(f,v==="ISSUE"?"bold":"");L.forEach((l,j)=>c.fillText(l,M+3,y+f+2+j*(f+1.6)));
    ["OK","ISSUE","N/A"].forEach((o,j)=>{box(M+iw+cw*j,y,cw,h,v==="ISSUE"?"#FFF1F0":null);cbox(M+iw+cw*j+cw/2,y+h/2,f*.95,v===o,o==="ISSUE"?RED:"#000")});
    y+=h});
   y+=f+4;
  };
  const logoAt=()=>{if(logo){const lh2=38,lw=lh2*logo.width/logo.height;c.drawImage(logo,M,M-14,lw,lh2)}};
  if(page===1){
   logoAt();c.textAlign="center";c.fillStyle=BL;font(f+2.5,"bold");c.fillText("CITY OF MIAMI — PARKS & RECREATION — AQUATICS DIVISION",PW/2,y+f+2);y+=f+9;
   font(f+5,"bold");c.fillText("DAILY AQUATIC FACILITY SAFETY CHECKLIST",PW/2,y+f+4);y+=f+10;
   c.fillStyle="#000";font(f-.5,"","italic");c.fillText("Routine field inspection • Complete one form for each aquatic facility each day",PW/2,y+f);y+=f+12;
   const rows=[[["Facility / Park:",facName(fid)],["Inspection time:",H.time?t12(H.time):""]],[["Date:",mdy(date)],["Weather / conditions:",H.weather||""]],[["Employee name:",H.emp||""],["Supervisor / manager:",H.mgr||""]]];
   rows.forEach(r=>{r.forEach(([l,v],i)=>{const x=i?PW/2+18:M;c.textAlign="left";font(f,"bold");c.fillStyle="#000";c.fillText(l,x,y+f);font(f+.5,"");c.fillText(v,x+92,y+f-1);c.strokeStyle="#777";c.lineWidth=.4;c.beginPath();c.moveTo(x+90,y+f+1.5);c.lineTo(x+(i?W/2-18:W/2-14),y+f+1.5);c.stroke()});y+=f+9});
   y+=4;font(f-.3,"");c.fillStyle="#000";wrap("HOW TO COMPLETE: Mark OK = no visible concern; ISSUE = concern found; N/A = not present/not applicable. Follow required pool-opening procedures and maintain chemical readings in the facility log. Do not repair equipment unless authorized. If a serious or uncertain hazard is found, prevent access, notify the Park Manager/supervisor immediately, and follow City procedures.",W).forEach(l=>{c.fillText(l,M,y+f);y+=f+1.5});y+=8;
   secs(["A","B","C","D"]).forEach(section);
  }else{
   logoAt();y+=Math.max(0,34);
   secs(["E","F"]).forEach(section);
   // G
   font(f+1,"bold");c.fillStyle=BL;c.textAlign="left";c.fillText("G. FINDINGS & ACTION TAKEN",M,y+f);y+=f+4;
   font(f-.5,"","italic");c.fillStyle="#000";c.fillText("Complete for each item marked ISSUE. Attach another page or photos if needed.",M,y+f);y+=f+5;
   const cols=[18,128,46,132,48,W-18-128-46-132-48],hd=["#","Location / issue observed","Priority","Action taken / area restricted","W/O #","Supervisor notified / time"];
   let x=M;box(M,y,W,f+6,BL);c.fillStyle="#fff";font(f-.5,"bold");cols.forEach((w,i)=>{c.textAlign=i?"left":"center";c.fillText(hd[i],x+(i?3:w/2),y+f+1.5);x+=w});y+=f+6;
   const n=Math.max(3,findKeys.length);
   for(let r=0;r<n;r++){const k2=findKeys[r],x0=fnd[k2]||{};font(f-.5,"");
    const vals=[String(r+1),(/^[A-F]\d$/.test(k2||"")?`[${k2}] `:"")+(x0.loc||""),x0.pri||"",x0.act||"",x0.wo||"",x0.sup||""];
    const L=vals.map((v,i)=>i===0?[v]:wrap(v,cols[i]-6));
    const h=Math.max(f*4.4,Math.max(...L.map(a=>a.length))*(f+1)+6);
    x=M;cols.forEach((w,i)=>{box(x,y,w,h);c.fillStyle=i===2&&x0.pri==="High"?RED:"#000";c.textAlign=i?"left":"center";font(f-.5,i===2&&x0.pri==="High"?"bold":"");L[i].forEach((l,j)=>c.fillText(l,x+(i?3:w/2),y+f+1+j*(f+1)));x+=w});y+=h}
   y+=10;
   // H
   font(f+1,"bold");c.fillStyle=BL;c.textAlign="left";c.fillText("H. CLOSURE / ESCALATION",M,y+f);y+=f+5;
   const line=(parts)=>{let x=M;parts.forEach(p=>{if(p.cb!==undefined){cbox(x+f*.5,y+f*.62,f*.95,p.cb);x+=f*1.25;font(f,"");c.fillStyle="#000";c.textAlign="left";c.fillText(p.t,x,y+f);x+=c.measureText(p.t).width+8}else if(p.u){font(f,"");c.fillStyle="#000";c.textAlign="left";c.fillText(p.v||"",x+2,y+f-1);c.strokeStyle="#777";c.lineWidth=.4;c.beginPath();c.moveTo(x,y+f+1.5);c.lineTo(x+p.u,y+f+1.5);c.stroke();x+=p.u+8}else{font(f,"");c.fillStyle="#000";c.textAlign="left";c.fillText(p.t,x,y+f);x+=c.measureText(p.t).width+4}});y+=f+4.5};
   line([{t:"Any pool, attraction, or area restricted/closed?"},{cb:clo.closed==="No",t:"No"},{cb:clo.closed==="Yes",t:"Yes"},{t:"Area:"},{u:190,v:clo.area}]);
   line([{t:"Barriers/signs placed where needed?"},{cb:clo.barriers==="N/A",t:"N/A"},{cb:clo.barriers==="Yes",t:"Yes"},{cb:clo.barriers==="No",t:"No"},{t:"   Park Manager/supervisor notified?"},{cb:clo.notified==="Yes",t:"Yes"},{cb:clo.notified==="No",t:"No"}]);
   line([{t:"Work order / incident report number:"},{u:130,v:clo.wo},{t:"   Unresolved issue remains?"},{cb:clo.unres==="No",t:"No"},{cb:clo.unres==="Yes",t:"Yes"}]);
   font(f-.4,"bold");c.fillStyle=RED;wrap("If unresolved, keep the affected area closed/restricted and follow up. A work order alone does not make equipment safe. Reopen only after corrective action is verified and reopening is authorized under City procedures.",W).forEach(l=>{c.fillText(l,M,y+f);y+=f+1.2});y+=10;
   // I
   font(f+1,"bold");c.fillStyle=BL;c.fillText("I. CERTIFICATION & TWO SIGNATURES",M,y+f);y+=f+4;
   font(f-.4,"");c.fillStyle="#000";wrap("By signing, each employee confirms the role performed and that entries are accurate to the best of their knowledge. Second signature is a check/review and does not replace required specialist inspections or chemical logs.",W).forEach(l=>{c.fillText(l,M,y+f);y+=f+1.2});y+=4;
   const cw2=W/2;[["EMPLOYEE 1 — INSPECTOR","e1",s1],["EMPLOYEE 2 — SECOND CHECK / REVIEW","e2",s2]].forEach(([t,key,im],i)=>{const x=M+i*cw2;box(x,y,cw2,f+6,BL);c.fillStyle="#fff";font(f,"bold");c.textAlign="left";c.fillText(t,x+4,y+f+1.5)});y+=f+9;
   [["e1",s1],["e2",s2]].forEach(([key,im],i)=>{const x=M+i*cw2+4;let yy=y;c.fillStyle="#000";c.textAlign="left";
    font(f,"");c.fillText("Printed name:",x,yy+f);c.fillText(sig[key+"n"]||"",x+62,yy+f-1);c.strokeStyle="#777";c.lineWidth=.4;c.beginPath();c.moveTo(x+60,yy+f+1.5);c.lineTo(x+cw2-18,yy+f+1.5);c.stroke();yy+=f+20;
    c.fillText("Signature:",x,yy+f);if(im){const sh=26,sw=Math.min(cw2-90,sh*im.width/im.height);c.drawImage(im,x+46,yy+f-sh+3,sw,sh)}c.beginPath();c.moveTo(x+44,yy+f+1.5);c.lineTo(x+cw2-18,yy+f+1.5);c.stroke();yy+=f+15;
    c.fillText("Date / time:",x,yy+f);c.fillText(sig[key+"t"]||"",x+52,yy+f-1);c.beginPath();c.moveTo(x+50,yy+f+1.5);c.lineTo(x+cw2-18,yy+f+1.5);c.stroke();if(i)y=yy+f+2});
   y+=14;font(f-.3,"bold");c.fillStyle=RED;c.textAlign="left";wrap("SAFETY REMINDER: If a condition may cause serious injury, prevent access and notify the supervisor immediately. Do not attempt unauthorized repairs. Follow City procedures, applicable pool rules, and required chemical testing/recordkeeping. This checklist is a routine visual check and does not replace required inspections, water testing, or operating logs.",W).forEach(l=>{c.fillText(l,M,y+f);y+=f+1.2});
  }
  return y;
 };
 const out=[];
 for(const page of [1,2]){let cv,c,f=7.6;
  for(;f>=4.5;f-=.2){[cv,c]=mk();const y=draw(c,f,page);if(y<=PH-26)break}
  out.push(cv)}
 return out;
}
async function downloadChecklistPDF(){
 const d=S.c?S.c.d:today(),cvs=await checklistCanvases(S.fac,d);
 const blob=pdfMulti(cvs.map(cv=>({url:cv.toDataURL("image/jpeg",.92),w:cv.width,h:cv.height})),612,792);
 const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=`Aquatic-Safety-Checklist-${facName(S.fac).replace(/[^A-Za-z0-9]+/g,"-")}-${d}.pdf`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}

/* ---- Rotation PDF: page 4 of the paper form (Letter landscape) ---- */
async function rotationCanvas(fid,date,shift){
 const doc=getDoc("rotation",fid,date,shift),D=doc?doc.data:{},fac=facilities.find(f=>f.id===fid)||{},lg=D.lg||{},logo=await loadLogo();
 const PW=792,PH=612,M=30,k=200/72,BL="#1F4E79",LB="#DCE9F5",F="Helvetica, Arial, sans-serif";
 const cv=document.createElement("canvas");cv.width=Math.round(PW*k);cv.height=Math.round(PH*k);const c=cv.getContext("2d");c.scale(k,k);c.fillStyle="#fff";c.fillRect(0,0,PW,PH);
 const font=(sz,w,st)=>{c.font=`${st||""} ${w||""} ${sz}px ${F}`.trim()};
 const txt=(t,x,y,o={})=>{font(o.sz||7.5,o.w,o.st);c.fillStyle=o.col||"#000";c.textAlign=o.al||"left";c.fillText(t==null?"":String(t),x,y)};
 const box=(x,y,w,h,fill)=>{if(fill){c.fillStyle=fill;c.fillRect(x,y,w,h)}c.strokeStyle="#7A8A94";c.lineWidth=.5;c.strokeRect(x,y,w,h)};
 const ul=(x,y,w)=>{c.strokeStyle="#777";c.lineWidth=.4;c.beginPath();c.moveTo(x,y);c.lineTo(x+w,y);c.stroke()};
 const fit=(t,w,sz)=>{font(sz);let s=String(t||"");while(s.length>1&&c.measureText(s).width>w)s=s.slice(0,-1);return s};
 if(logo){const lh=38;c.drawImage(logo,M,M-8,lh*logo.width/logo.height,lh)}
 txt("CITY OF MIAMI — PARKS & RECREATION — AQUATICS DIVISION",PW/2,M+6,{sz:10.5,w:"bold",col:BL,al:"center"});
 txt("LIFEGUARD DAILY ROTATION SHEET",PW/2,M+22,{sz:14,w:"bold",col:BL,al:"center"});
 txt("Complete for each shift; record assignments and update rotations throughout the shift.",PW/2,M+34,{sz:7,st:"italic",al:"center"});
 // header table
 let y=M+44;const W=PW-2*M,c1=150,c2=W/2-c1,rh=17;
 [[["FACILITY / POOL:",facName(fid)],["DATE:",mdy(date)]],[["SHIFT:",null],["SUPERVISOR:",D.sup||""]]].forEach((r,ri)=>{
  r.forEach(([l,v],i)=>{const x=M+i*W/2;box(x,y+ri*rh,i?110:c1,rh,LB);box(x+(i?110:c1),y+ri*rh,W/2-(i?110:c1),rh);txt(l,x+4,y+ri*rh+11.5,{sz:7.5,w:"bold",col:BL});
   if(v!==null)txt(fit(v,W/2-(i?110:c1)-8,8),x+(i?110:c1)+5,y+ri*rh+11.5,{sz:8});
   else{let sx=x+c1+6;["AM","MID-DAY","PM"].forEach(s=>{const on=s===shift;c.strokeStyle="#333";c.lineWidth=.6;c.strokeRect(sx,y+ri*rh+4.5,8,8);if(on){c.lineWidth=1.4;c.beginPath();c.moveTo(sx+1.5,y+ri*rh+8.5);c.lineTo(sx+3.5,y+ri*rh+11);c.lineTo(sx+7,y+ri*rh+5.5);c.stroke()}txt(s,sx+11,y+ri*rh+11.5,{sz:7.5,w:"bold"});sx+=s==="MID-DAY"?62:44})}})});
 y+=2*rh+12;
 txt("LIFEGUARD STAFF / ATTENDANCE",M,y,{sz:8.5,w:"bold",col:BL});
 txt("ROTATION / COVERAGE ASSIGNMENTS",M+350,y+10,{sz:8,w:"bold",col:BL});
 // LG staff table
 const ty=y+8,lw=330,nw=lw-72;
 txt("LG STAFF",M+8,ty+8,{sz:7.5,w:"bold",col:BL});
 let yy=ty+14;box(M+8,yy,lw,14,BL);txt("Lifeguard name",M+12,yy+10,{sz:7,w:"bold",col:"#fff"});txt("Status / notes",M+8+nw+4,yy+10,{sz:7,w:"bold",col:"#fff"});yy+=14;
 const ST={on:"On duty",late:"Late",no:"No show"};
 for(let i=0;i<8;i++){const x=lg[i]||{};box(M+8,yy,nw,24);box(M+8+nw,yy,72,24);txt(`${i+1}.`,M+12,yy+15,{sz:7.5});
  txt(fit(x.n||"",nw-30,8),M+26,yy+14.5,{sz:8});ul(M+26,yy+17,nw-34);
  txt(x.s?ST[x.s]||x.s:"",M+8+nw+4,yy+14.5,{sz:7.5,w:x.s==="no"?"bold":"",col:x.s==="no"?"#B3261E":"#000"});yy+=24}
 txt("LATE / NO SHOW:",M+8,yy+16,{sz:7.5,w:"bold"});txt(fit(D.late||"",lw-80,8),M+80,yy+15,{sz:8});ul(M+78,yy+17.5,lw-76);
 // stands
 const sx=M+350,sw=210;let sy=y+22;txt("LIFEGUARD STANDS",sx+8,sy+4,{sz:7,w:"bold",col:BL});sy+=9;
 for(let i=1;i<=8;i++){box(sx,sy,46,28,LB);txt(`Stand ${i}`,sx+23,sy+17,{sz:7.5,w:"bold",col:BL,al:"center"});box(sx+46,sy,sw-46,28);
  txt("Assigned LG:",sx+52,sy+17,{sz:7});txt(fit((D.stands||{})[i]||"",sw-46-70,8),sx+106,sy+16.5,{sz:8});ul(sx+104,sy+19,sw-46-62);sy+=28}
 // right list blocks
 const rx=sx+sw+14,rw=PW-M-rx;let ry=y+22;
 const block=(title,key,n)=>{txt(title,rx+2,ry+4,{sz:7,w:"bold",col:BL});ry+=8;for(let i=1;i<=n;i++){box(rx,ry,20,19,LB);txt(i,rx+10,ry+13,{sz:7.5,w:"bold",col:BL,al:"center"});box(rx+20,ry,rw-20,19);txt(fit((D[key]||{})[i]||"",rw-30,8),rx+25,ry+13,{sz:8});ry+=19}ry+=9};
 block("DECK SUPERVISORS","deck",4);block("STANDING POSITION","standing",2);block("BREAK ROTATION / COVERAGE","brk",4);
 // intervals
 let iy=Math.max(yy+26,sy+8,ry)+4;
 txt("FACILITY ROTATION INTERVALS",M,iy,{sz:8.5,w:"bold",col:BL});iy+=6;
 const cols=4,cw=W/cols,fl=facilities.slice(0,12);
 fl.forEach((f,i)=>{const cx=M+(i%cols)*cw,cy=iy+Math.floor(i/cols)*14;const cur=f.id===fid&&D.interval?D.interval:f.rotation_min||20;box(cx,cy,cw,14,LB);txt(fit(`${f.name} — ${cur}-minute rotation`,cw-6,7),cx+cw/2,cy+9.5,{sz:7,w:"bold",col:BL,al:"center"})});
 iy+=Math.ceil(fl.length/cols)*14+14;
 // notes
 txt("ROTATION / SAFETY NOTES",M,iy,{sz:8.5,w:"bold",col:BL});iy+=4;
 const logLine=(D.log||[]).length?"Rotations: "+D.log.map(l=>l.t).join(", "):"";
 const notes=[logLine,...String(D.notes||"").split("\n")].filter(Boolean);
 const wrap=(t,w)=>{font(7.5);const L=[];let l="";for(const x of t.split(" ")){const tt=l?l+" "+x:x;if(c.measureText(tt).width>w&&l){L.push(l);l=x}else l=tt}L.push(l);return L};
 let lines=[];notes.forEach(n=>lines.push(...wrap(n,W-20)));
 const room=Math.max(3,Math.floor((PH-iy-52)/13));lines=lines.slice(0,room);
 for(let i=0;i<Math.max(3,lines.length);i++){iy+=13;txt(lines[i]||"",M+10,iy-2,{sz:7.5});ul(M+10,iy,W-20)}
 iy+=16;txt("Lifeguards must remain attentive and follow City procedures. Rotation and break schedules must maintain continuous, effective surveillance; never leave a zone uncovered.",PW/2,iy,{sz:6.8,w:"bold",col:"#B3261E",al:"center"});
 return cv;
}
async function downloadRotationPDF(){
 const R=S.r||{d:today(),shift:rotDefault()},cv=await rotationCanvas(S.fac,R.d,R.shift);
 const blob=pdfMulti([{url:cv.toDataURL("image/jpeg",.92),w:cv.width,h:cv.height}],792,612);
 const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=`Lifeguard-Rotation-${facName(S.fac).replace(/[^A-Za-z0-9]+/g,"-")}-${R.d}-${R.shift}.pdf`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}

/* ---- events ---- */
const cycle={"":"on",on:"late",late:"no",no:""};
document.addEventListener("click",async e=>{
 const b=e.target.closest("button");if(!b)return;const D=b.dataset;
 if(D.csec){const{C}=cdoc();C.open[D.csec]=!C.open[D.csec];render();return}
 if(D.cb){const i=D.cb.lastIndexOf(":"),path=D.cb.slice(0,i),val=D.cb.slice(i+1);
  cedit(d=>{setP(d,path,getP(d,path)===val?undefined:val)});
  if(path.startsWith("chk.")&&val==="ISSUE"){const{C}=cdoc();C.open[path.split(".")[1][0]]=true}
  render();return}
 if(D.cmark){const[id,v]=D.cmark.split(":"),s=CHK.find(x=>x.id===id);cedit(d=>{d.chk=d.chk||{};s.items.forEach((_,i)=>{d.chk[id+i]=v})});render();return}
 if(D.cadd!==undefined){cedit(d=>{d.find=d.find||{};let n=1;while(d.find["m"+n])n++;d.find["m"+n]={}});render();return}
 if(D.cfs){const k=D.cfs,{doc}=cdoc(),x=((doc&&doc.data.find)||{})[k]||{};
  if(!x.loc||!x.pri||!x.act){toast("Enter location, priority and action taken first.");return}
  cedit(d=>{const y=d.find[k];y.saved=true;y.mailed=false;y.savedAt=new Date().toISOString();y.sup=y.sup||""});
  toast(navigator.onLine?"Finding saved — emailing supervisor…":"Finding saved — email will be sent when online");render();flushDocs();return}
 if(D.csub!==undefined){submitChecklist();return}
 if(D.cpdf!==undefined){await downloadChecklistPDF();return}
 if(D.csigc){cedit(d=>{setP(d,"sig."+D.csigc,undefined);setP(d,"sig."+D.csigc+"t",undefined)});render();return}
 if(D.rsh!==undefined){S.r=S.r||{d:today()};S.r.shift=RSHIFTS[+D.rsh];render();return}
 if(D.ccy){const cur=getP((rdoc().doc||{data:{}}).data,D.ccy)||"";redit(d=>{setP(d,D.ccy,cycle[cur]||undefined)});render();return}
 if(D.rrot!==undefined){const now=new Date();redit(d=>{d.lastRot=now.toISOString();d.log=d.log||[];d.log.push({t:t12(nowHM()),x:"Rotated all stands"})});toast("Rotation recorded");render();return}
 if(D.sfsave!==undefined||D.sfedit||D.sfdel||D.sfcancel!==undefined){
  const A=S.adm,fin=async(e,m)=>{A.msg=e?e.message+" (run the latest SQL migration “v13”)":m;await pullConfig();render()};
  if(D.sfedit){A.fedit=+D.sfedit;render();return}
  if(D.sfcancel!==undefined){A.fedit=null;render();return}
  if(D.sfdel){const q=sfields.find(y=>y.id===+D.sfdel);if(!confirm(`Delete field “${q.label}”? Saved values stay stored but are no longer shown.`))return;const{error}=await sb.from("staff_fields").delete().eq("id",q.id);return fin(error,"Field deleted.")}
  const row={label:$("#sfl_label").value.trim(),ftype:$("#sfl_type").value,options:$("#sfl_opts").value.trim()};
  if(!row.label){toast("Enter a field name.");return}
  if(row.ftype==="select"&&!row.options){toast("Add the options for the list.");return}
  const q=A.fedit?sb.from("staff_fields").update(row).eq("id",A.fedit):sb.from("staff_fields").insert({...row,sort:sfields.length+1});
  const{error}=await q;if(!error)A.fedit=null;return fin(error,"Field saved.")}
 if(D.stsave!==undefined||D.stedit||D.stdel||D.stcancel!==undefined){
  const A=S.adm;
  if(D.stedit){A.sedit=+D.stedit;render();window.scrollTo(0,0);return}
  if(D.stcancel!==undefined){A.sedit=null;render();return}
  if(D.stdel){const x=A.staff.find(y=>y.id===+D.stdel);if(!confirm(`Delete ${stName(x)} permanently?`))return;
   const{error}=await sb.from("staff").delete().eq("id",x.id);A.msg=error?error.message:"Staff member deleted.";await admLoad();await pullConfig();render();return}
  const v=id=>$("#"+id).value.trim(),row={first_name:v("sf_first"),last_name:v("sf_last"),position:v("sf_pos"),phone:v("sf_phone")||null,facility_id:v("sf_fac")?+v("sf_fac"):null,extra:{...((A.sedit&&(A.staff.find(y=>y.id===A.sedit)||{}).extra)||{})}};
  sfields.forEach(q=>{const el=$("#sx_"+q.id);if(el)row.extra["f"+q.id]=el.value.trim()});
  if(!row.first_name||!row.last_name||!row.position){toast("First name, last name and position are required.");return}
  const q=A.sedit?sb.from("staff").update(row).eq("id",A.sedit):sb.from("staff").insert(row);
  const{error}=await q;A.msg=error?error.message:(A.sedit?"Changes saved.":"Staff member added.");if(!error)A.sedit=null;
  await admLoad();await pullConfig();render();return}
 if(D.fsave){const id=+D.fsave,rm=parseInt($("#frm_"+id).value,10),se=$("#fse_"+id).value.trim();
  if(!(rm>=5&&rm<=60)){toast("Interval must be between 5 and 60 minutes.");return}
  const{error}=await sb.from("facilities").update({rotation_min:rm,supervisor_email:se||null}).eq("id",id);
  S.adm.msg=error?error.message+" (run the latest SQL migration)":"Facility settings saved.";await pullConfig();render();return}
},true);
document.addEventListener("input",e=>{
 const el=e.target,p=el.dataset&&el.dataset.cp;if(!p)return;
 const val=el.dataset.num?+el.value:el.value;
 if(S.view==="chk"){
  const m=p.match(/^find\.(\w+)\./);
  cedit(d=>{setP(d,p,val);if(m&&d.find[m[1]]&&d.find[m[1]].saved){d.find[m[1]].saved=false;d.find[m[1]].mailed=false}});
  if(m&&el.tagName==="SELECT")render();
 }else if(S.view==="rot"){redit(d=>setP(d,p,val));if(el.tagName==="SELECT")render()}
});
document.addEventListener("change",async e=>{
 const id=e.target.id;
 if(id==="cdate"){const v=e.target.value;if(v&&v<=today()){S.c.d=v;render();await pullDocs(S.fac,v,v);render()}}
 if(id==="sfil"){S.adm.sfil=e.target.value;render()}
 if(id==="rdate"){const v=e.target.value;if(v&&v<=today()){S.r.d=v;render();await pullDocs(S.fac,v,v);render()}}
});
/* signature pads */
(function(){let cv=null,dr=false;
 const pos=(e,c)=>{const r=c.getBoundingClientRect();return[(e.clientX-r.left)*c.width/r.width,(e.clientY-r.top)*c.height/r.height]};
 document.addEventListener("pointerdown",e=>{const c=e.target.closest&&e.target.closest("canvas.sigpad");if(!c)return;cv=c;dr=true;c.setPointerCapture(e.pointerId);const x=c.getContext("2d");x.lineWidth=4;x.lineCap="round";x.strokeStyle="#0B2A3A";x.beginPath();const[a,b]=pos(e,c);x.moveTo(a,b);x.lineTo(a+.1,b+.1);x.stroke();e.preventDefault()});
 document.addEventListener("pointermove",e=>{if(!dr)return;const x=cv.getContext("2d"),[a,b]=pos(e,cv);x.lineTo(a,b);x.stroke()});
 const end=()=>{if(!dr)return;dr=false;const k=cv.dataset.sigk,u=cv.toDataURL("image/png");cedit(d=>{setP(d,"sig."+k,u);setP(d,"sig."+k+"t",stamp())});const t=cv.parentElement.querySelector(".sigrow .muted");if(t)t.textContent=stamp();cv=null};
 document.addEventListener("pointerup",end);document.addEventListener("pointercancel",end);
})();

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
