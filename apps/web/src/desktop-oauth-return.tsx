import {Link,useSearchParams} from 'react-router-dom';

type Outcome={title:string;text:string;signIn?:boolean};
export type OauthOutcomes=Record<'connected'|'cancelled'|'error'|'none',Outcome>;

// The browser must be signed in to the 1CE account that 1CE Desktop uses. The page
// never says whose link it is: the person who opened it may be somebody else.
const REFUSALS:Record<'session_missing'|'other_account',Outcome>={
 session_missing:{title:'Sign in to 1CE first',text:'This browser is not signed in to 1CE. Sign in with the account you use in 1CE Desktop, then connect again from there.',signIn:true},
 other_account:{title:'Another 1CE account is signed in',text:'Nothing was connected. Switch this browser to the account you use in 1CE Desktop, then connect again from there.'}
};

/** Where Google sends the browser back to; the link holds only the outcome. */
export default function DesktopOauthReturn({outcomes}:{outcomes:OauthOutcomes}){
 const [params]=useSearchParams();
 const status=params.get('status')??'',known=new Map<string,Outcome>(Object.entries({...outcomes,...REFUSALS}));
 const outcome=known.get(status)??outcomes.none;
 return <section className="auth-card">
  <h1>{outcome.title}</h1>
  <p>{outcome.text}</p>
  {outcome.signIn&&<p><Link className="button" to="/login">Sign in</Link></p>}
  <p>Return to 1CE Desktop. You can close this tab.</p>
 </section>;
}
