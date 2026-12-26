import {useSearchParams} from 'react-router-dom';

// T205: Google sends the browser back here (through the API callback) after the
// person lets 1CE Desktop send e-mails from their Gmail. The link holds only the
// outcome; the Desktop reads the rest from the API.
const OUTCOMES={
 connected:{title:'Gmail connected',text:'You can send beats by e-mail from Pitch. 1CE can send, and cannot read your mail.'},
 cancelled:{title:'Gmail not connected',text:'You closed the Google page before allowing it.'},
 error:{title:'Gmail could not connect',text:'Try again from 1CE Desktop and keep the permission to send e-mail ticked.'},
 none:{title:'Gmail',text:'Connect your Gmail from Pitch in 1CE Desktop.'}
};

export default function DesktopGmailPage(){
 const [params]=useSearchParams();
 const status=params.get('status');
 const outcome=status==='connected'||status==='cancelled'||status==='error'?OUTCOMES[status]:OUTCOMES.none;
 return <section className="auth-card">
  <h1>{outcome.title}</h1>
  <p>{outcome.text}</p>
  <p>Return to 1CE Desktop. You can close this tab.</p>
 </section>;
}
