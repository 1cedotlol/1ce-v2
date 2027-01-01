import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {aborted,call,messageOf,moment} from './api';
import {Failure,Head,Loading,Tiles,ago,count,line,number,size,userHref,usersHref} from './ui';
import {nameOf,type Person} from './users';

type Period=7|30|90;
type Day={date:string;users:number;sends:number;opens:number};
type Alert={id:string;at:string;reason:string;moreThan:number;minutes:number;account:Person|null};
// The last four are missing while an older API answers: they show as a dash.
type Stats={generatedAt:string;days:Period;timeZone:string;
 users:{total:number;withAccess:number;revoked:number;inPeriod:number;previousPeriod:number;pendingRequests:number};
 sends:{total:number;inPeriod:number;previousPeriod:number};opens:{total:number;inPeriod:number;previousPeriod:number};series:Day[];
 active?:{inPeriod:number;previousPeriod:number;lastUseOnly:number}|null;
 stopped?:{total:number;users:Array<Person&{lastActiveAt:string}>}|null;
 loginAlerts?:{inPeriod:number;previousPeriod:number;recent:Alert[]}|null;
 storage?:{usedBytes:number;files:number;publicMp3Bytes:number;topUsers:Array<Person&{usedBytes:number;quotaBytes:number|null}>}|null};
type Metric='users'|'sends'|'opens';
// 1CE only knows that a share link was created, not that someone sent it.
const metrics:Array<{id:Metric;title:string;about:string}>=[
 {id:'users',title:'New accounts',about:'accounts'},
 {id:'sends',title:'Share links created',about:'links'},
 {id:'opens',title:'Link opens',about:'opens'}];
// The server already sends calendar days of its own time zone: never shift them.
const dayName=(date:string)=>new Date(date+'T00:00:00Z').toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:'UTC'});

function BarsV2({title,metric,series}:{title:string;metric:Metric;series:Day[]}){
 const [active,setActive]=useState<number|null>(null);
 const peak=Math.max(1,...series.map(row=>row[metric])),chosen=active===null?null:series[active];
 const pick=(clientX:number,box:DOMRect)=>setActive(Math.min(series.length-1,Math.max(0,Math.floor((clientX-box.left)/box.width*series.length))));
 return <div className="ad-chart">
  <div className="ad-bars" style={{gap:series.length>45?1:2}} role="img" tabIndex={0}
   aria-label={`${title} per day, from ${dayName(series[0].date)} to ${dayName(series[series.length-1].date)}. Highest day: ${number(Math.max(...series.map(row=>row[metric])))}.`}
   onPointerMove={event=>pick(event.clientX,event.currentTarget.getBoundingClientRect())} onPointerDown={event=>pick(event.clientX,event.currentTarget.getBoundingClientRect())} onPointerLeave={()=>setActive(null)}
   onFocus={event=>{if(event.currentTarget.matches(':focus-visible'))setActive(series.length-1);}} onBlur={()=>setActive(null)}
   onKeyDown={event=>{const step=event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:0;if(!step)return;event.preventDefault();setActive(Math.min(series.length-1,Math.max(0,(active??series.length-1)+step)));}}>
   {series.map((row,index)=><i key={row.date} className={index===active?'is-on':undefined}><b style={{height:row[metric]?`max(3px,${row[metric]/peak*100}%)`:0}}/></i>)}
   {chosen&&active!==null&&<span className="ad-tip" style={{left:`clamp(44px,${(active+.5)/series.length*100}%,calc(100% - 44px))`}}><b>{number(chosen[metric])}</b> {dayName(chosen.date)}</span>}
  </div>
  <div className="ad-axis"><span>{dayName(series[0].date)}</span><span>{dayName(series[series.length-1].date)}</span></div>
 </div>;
}

const PersonRow=({person,note,end}:{person:Person;note?:string;end:string})=><li><div className="ad-who"><b><a className="ad-cover" href={userHref(person.userId)}>{nameOf(person)}</a></b><small>{note??person.email}</small></div><span>{end}</span></li>;

export function OverviewV2(){
 const [days,setDays]=useState<Period>(30);
 const [stats,setStats]=useState<Stats|null>(null);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 const running=useRef<AbortController|null>(null),cards=useRef<HTMLDivElement>(null);
 const load=useCallback(()=>{
  running.current?.abort();const controller=new AbortController();running.current=controller;setLoading(true);setError('');
  call<Stats>('/api/admin/stats?days='+days,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted)setStats(data);})
   .catch(caught=>{if(!aborted(caught)&&!controller.signal.aborted)setError(messageOf(caught));}).finally(()=>{if(running.current===controller)setLoading(false);});
 },[days]);
 useEffect(()=>{load();return()=>running.current?.abort();},[load]);
 // A tile with its list further down takes the reader (and the keyboard) there.
 const jump=(id:string)=>()=>{const title=cards.current?.querySelector<HTMLElement>(`[data-card="${id}"] h2`);title?.focus({preventScroll:true});title?.scrollIntoView?.({block:'center'});};
 return <section className="ad-page" aria-label="Overview" aria-busy={loading}>
  <Head title="Overview"><div className="ad-filters" role="group" aria-label="Period">{([7,30,90] as Period[]).map(value=><button type="button" key={value} aria-pressed={days===value} onClick={()=>setDays(value)}>Last {value} days</button>)}</div></Head>
  {error&&<Failure text={error} onRetry={load}/>}
  {!stats?loading&&<Loading/>:<div className={'ad-page'+(loading?' ad-loading':'')} ref={cards}><SummaryV2 stats={stats} jump={jump}/>
   <div className="ad-stats">{metrics.map(({id,title,about})=>{const value=stats[id];return <article className="ad-card" key={id}>
    <h2>{title}</h2>
    <p className="ad-number">{number(value.inPeriod)}</p>
    <p className="ad-compare">{number(value.previousPeriod)} in the {stats.days} days before</p>
    <BarsV2 title={title} metric={id} series={stats.series}/>
    <p className="ad-total">{number(value.total)} {about} in all{id==='users'?`, ${number(stats.users.withAccess)} with access, ${number(stats.users.revoked)} revoked`:''}</p>
   </article>;})}</div>
   <details className="ad-daily"><summary>Numbers per day</summary>
    <div className="ad-table"><table><thead><tr><th scope="col">Day</th>{metrics.map(item=><th scope="col" key={item.id}>{item.title}</th>)}</tr></thead>
     <tbody>{[...stats.series].reverse().map(row=><tr key={row.date}><th scope="row">{dayName(row.date)}</th>{metrics.map(item=><td key={item.id}>{number(row[item.id])}</td>)}</tr>)}</tbody></table></div>
   </details>
  </div>}
 </section>;
}

function SummaryV2({stats,jump}:{stats:Stats;jump:(id:string)=>()=>void}){
 const {days,active,stopped,loginAlerts:alerts,storage}=stats,pending=stats.users.pendingRequests;
 const card=(id:string,title:string,empty:string,rows:ReactNode[],foot?:ReactNode)=><article className="ad-card" data-card={id}><h2 tabIndex={-1}>{title}</h2>{rows.length?<ul className="ad-list ad-things">{rows}</ul>:<p className="ad-empty">{empty}</p>}{foot}</article>;
 return <>
  <Tiles items={[
   {title:'Pending requests',value:number(pending),note:pending>0?'Waiting for you':'All answered',href:pending>0?'#requests':undefined,alert:pending>0},
   {title:'Active accounts',value:number(active?.inPeriod),note:active?<>{number(active.previousPeriod)} in the {days} days before{active.lastUseOnly>0&&<><br/>+{number(active.lastUseOnly)} only through the Desktop or API</>}</>:'Not measured'},
   {title:'Stopped using',value:number(stopped?.total),note:stopped?`No recorded use in the last ${days} days`:days===7?'Needs 30 days or more':'Not measured',href:stopped?.total&&days!==7?usersHref(days):undefined},
   {title:'Sign-in alerts',value:number(alerts?.inPeriod),note:alerts?`${number(alerts.previousPeriod)} in the ${days} days before`:'Not measured',onOpen:alerts?.inPeriod?jump('alerts'):undefined,alert:Boolean(alerts?.inPeriod)},
   {title:'Storage used',value:size(storage?.usedBytes),note:storage?line(count(storage.files,'file'),storage.publicMp3Bytes>0&&'plus '+size(storage.publicMp3Bytes)+' of MP3 copies'):'Not measured',onOpen:storage?.topUsers.length?jump('storage'):undefined}]}/>
  <p className="ad-hint">Active means a sign-in or a recorded action, so the real number can be higher. Today is still counting.</p>
  <div className="ad-stats ad-cards">
   {stopped&&card('stopped','Stopped using','Nobody stopped in this period.',stopped.users.map(user=><PersonRow key={user.userId} person={user} end={ago(user.lastActiveAt)}/>),days!==7&&stopped.total>stopped.users.length&&<a className="ad-link" href={usersHref(days)}>See all {number(stopped.total)}</a>)}
   {alerts&&card('alerts','Sign-in alerts','No alerts in this period.',alerts.recent.map(alert=>{const note=`More than ${number(alert.moreThan)} failed sign-ins in ${alert.minutes} minutes`;
    return alert.account?<PersonRow key={alert.id} person={alert.account} note={note} end={ago(alert.at)}/>:<li key={alert.id}><div className="ad-who"><b>{alert.reason==='total'?'All accounts together':'Deleted account'}</b><small>{note}</small></div><span title={moment(alert.at)}>{ago(alert.at)}</span></li>;}),alerts.inPeriod>0&&<a className="ad-link" href="#audit">Open the audit log</a>)}
   {storage&&card('storage','Most storage','Nobody uses storage yet.',storage.topUsers.map(user=><PersonRow key={user.userId} person={user} end={size(user.usedBytes)+(user.quotaBytes==null?'':' of '+size(user.quotaBytes))}/>))}
  </div>
 </>;
}
