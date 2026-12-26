import {useEffect,useState} from 'react';
import {aborted,call,messageOf} from './api';

type Period=7|30|90;
type Day={date:string;users:number;sends:number;opens:number};
type Stats={generatedAt:string;days:number;timeZone:string;
 users:{total:number;withAccess:number;revoked:number;inPeriod:number;previousPeriod:number;pendingRequests:number};
 sends:{total:number;inPeriod:number;previousPeriod:number};opens:{total:number;inPeriod:number;previousPeriod:number};series:Day[]};
type Metric='users'|'sends'|'opens';
// 1CE only knows that a share link was created, not that someone sent it.
const metrics:Array<{id:Metric;title:string;about:string}>=[
 {id:'users',title:'New accounts',about:'accounts'},
 {id:'sends',title:'Share links created',about:'links'},
 {id:'opens',title:'Link opens',about:'opens'}];
const number=(value:number)=>value.toLocaleString('en-US');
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

export function OverviewV2({onRequests}:{onRequests:()=>void}){
 const [days,setDays]=useState<Period>(30);
 const [stats,setStats]=useState<Stats|null>(null);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState('');
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError('');
  call<Stats>('/api/admin/stats?days='+days,{signal:controller.signal}).then(data=>{setStats(data);setLoading(false);})
   .catch(caught=>{if(!aborted(caught)&&!controller.signal.aborted){setError(messageOf(caught));setLoading(false);}});
  return()=>controller.abort();
 },[days]);
 const pending=stats?.users.pendingRequests??0;
 return <section aria-label="Overview" aria-busy={loading}>
  <div className="ad-filters" role="group" aria-label="Period">{([7,30,90] as Period[]).map(value=><button type="button" key={value} className={days===value?'is-on':''} aria-pressed={days===value} onClick={()=>setDays(value)}>Last {value} days</button>)}</div>
  {error&&<p className="ad-error" role="alert">{error}</p>}
  {stats&&<div className={loading?'ad-loading':undefined}>
   {pending>0&&<button type="button" className="ad-pending-link" onClick={onRequests}><b>{number(pending)}</b> invite {pending===1?'request is':'requests are'} waiting for you</button>}
   <div className="ad-stats">{metrics.map(({id,title,about})=>{const value=stats[id];return <article key={id}>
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
