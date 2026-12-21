import React,{useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {isAccountUserV2} from './account-identity-v2';
import {apiBase,apiRequest} from './api-client-v2';

// T172: the plain public pages (today the Google Drive return page). A signed-in
// visitor gets a way back to the library instead of "Log in"; while the session is
// checked the header shows neither, so "Log in" never flashes for a signed-in visitor.
function useSignedInV2(){
 const [signedIn,setSignedIn]=useState<boolean|undefined>(apiBase?undefined:false);
 useEffect(()=>{
  if(!apiBase)return;
  const controller=new AbortController();
  apiRequest('/auth/me',{signal:controller.signal,cache:'no-store'})
   .then(async response=>{
    const data=response.ok?await response.json().catch(()=>null):null;
    if(!controller.signal.aborted)setSignedIn(isAccountUserV2(data?.user));
   })
   .catch(()=>{if(!controller.signal.aborted)setSignedIn(false);});
  return()=>controller.abort();
 },[]);
 return signedIn;
}

function Header(){
 const signedIn=useSignedInV2();
 return <header className="site-header"><Link to="/" className="brand"><img src="/1ce-logo.png" alt="1CE" className="brand-logo"/></Link><nav>
  {signedIn?<Link to="/app/library" className="button">Open library</Link>:<>
   <Link to="/">Home</Link>
   {signedIn===false&&<Link to="/login" className="button">Log in</Link>}
  </>}
 </nav></header>;
}

function Footer(){return <footer className="site-footer"><span>© 2026 1CE</span><nav><Link to="/terms">Terms of Service</Link><Link to="/privacy">Privacy Policy</Link></nav></footer>}

export default function PublicPage({children}:{children:React.ReactNode}){return <div className="site"><Header/><main className="main">{children}</main><Footer/></div>}
