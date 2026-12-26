import DesktopOauthReturn,{type OauthOutcomes} from './desktop-oauth-return';

// T165: Google sends the browser back here (through the API callback) after the
// Google Drive file picker that 1CE Desktop opened. The link holds only the outcome;
// the Desktop reads the rest from the API.
const OUTCOMES:OauthOutcomes={
 connected:{title:'Google Drive connected',text:'The files you chose are ready in 1CE Desktop.'},
 cancelled:{title:'No files added',text:'You closed the Google Drive picker before choosing files.'},
 error:{title:'Google Drive could not connect',text:'Nothing was added. Try again from 1CE Desktop.'},
 none:{title:'Google Drive',text:'Choose your Google Drive files from 1CE Desktop.'}
};

export default function DesktopGoogleDrivePage(){return <DesktopOauthReturn outcomes={OUTCOMES}/>;}
