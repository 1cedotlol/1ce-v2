// T205: one e-mail as the bytes Gmail receives (RFC 5322 and MIME): text, a
// simple HTML version, and MP3 attachments or one download link per track.
import {randomBytes} from 'node:crypto';

export type EmailLinkV2={title:string;url:string};
export type EmailContentV2={from:{name:string;email:string};to:string;subject:string;message:string;links?:readonly EmailLinkV2[]};
export type EmailAttachmentV2={fileName:string;bytes:Uint8Array};

const CRLF='\r\n';
const encoder=new TextEncoder();
const printable=/^[\x20-\x7e]*$/;

/** Pieces of at most `limit` UTF-8 bytes that never split a character. */
function pieces(value:string,limit:number):string[]{
 const out:string[]=[];let current='',size=0;
 for(const char of value){
  const bytes=Buffer.byteLength(char);
  if(size+bytes>limit){out.push(current);current='';size=0;}
  current+=char;size+=bytes;
 }
 if(current||!out.length)out.push(current);
 return out;
}
/** RFC 2047: a header text with accents or emoji, folded over several lines. */
const encodedWords=(value:string)=>pieces(value,45).map(part=>'=?UTF-8?B?'+Buffer.from(part).toString('base64')+'?=').join(CRLF+' ');
const headerText=(value:string)=>printable.test(value)&&!value.includes('=?')?value:encodedWords(value);
const displayName=(value:string)=>printable.test(value)&&!value.includes('=?')?'"'+value.replace(/["\\]/g,'\\$&')+'"':encodedWords(value);

/** RFC 2231 with short lines; Content-Type also gets the older form some readers look at. */
function fileNameParams(name:string):{type:string;disposition:string}{
 if(printable.test(name)&&name.length<=60){
  const quoted='"'+name.replace(/["\\]/g,'_')+'"';
  return {type:'; name='+quoted,disposition:'; filename='+quoted};
 }
 const parts=pieces(name,18).map((part,index)=>`;${CRLF} filename*${index}*=${index?'':"UTF-8''"}`+
  [...encoder.encode(part)].map(byte=>/[A-Za-z0-9_.-]/.test(String.fromCharCode(byte))?String.fromCharCode(byte):'%'+byte.toString(16).toUpperCase().padStart(2,'0')).join(''));
 return {type:`;${CRLF} name="${encodedWords(name)}"`,disposition:parts.join('')};
}

/** RFC 2045 quoted-printable: readable text, lines of at most 76 characters. */
export function quotedPrintable(text:string):string{
 return text.replace(/\r\n?/g,'\n').split('\n').map(line=>{
  const bytes=encoder.encode(line);let out='',width=0;
  bytes.forEach((byte,index)=>{
   const last=index===bytes.length-1;
   const plain=byte!==61&&(byte>32&&byte<127||(byte===32||byte===9)&&!last);
   const piece=plain?String.fromCharCode(byte):'='+byte.toString(16).toUpperCase().padStart(2,'0');
   if(width+piece.length>75){out+='='+CRLF;width=0;}
   out+=piece;width+=piece.length;
  });
  return out;
 }).join(CRLF);
}

const LINE=57; // bytes of one 76-character base64 line
/** What an attachment of `bytes` takes inside the message, with generous room for its headers. */
export const attachmentSize=(bytes:number)=>{const base64=Math.ceil(bytes/3)*4;return base64+Math.ceil(base64/76)*2+2048;};
function base64Lines(bytes:Uint8Array):Buffer{
 const source=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength),chunk=LINE*4096,out:Buffer[]=[];
 for(let at=0;at<source.length;at+=chunk)
  out.push(Buffer.from(source.subarray(at,at+chunk).toString('base64').replace(/.{1,76}/g,'$&'+CRLF),'latin1'));
 return Buffer.concat(out);
}

const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,char=>'&#'+char.charCodeAt(0)+';');
function bodies(content:EmailContentV2):{text:string;html:string}{
 const links=content.links??[],message=content.message.trim();
 const text=[message,links.map(link=>link.title+'\n'+link.url).join('\n\n')].filter(Boolean).join('\n\n')+'\n';
 const html=[message&&'<p>'+escapeHtml(message).replace(/\n{2,}/g,'</p><p>').replace(/\n/g,'<br>')+'</p>',
  links.length?'<ul>'+links.map(link=>`<li><a href="${escapeHtml(link.url)}">${escapeHtml(link.title)}</a></li>`).join('')+'</ul>':''].filter(Boolean).join('\n');
 return {text,html:'<!doctype html><html><body>'+html+'</body></html>'};
}

/** The attachments of one e-mail, encoded once and shared by every address. */
export type EncodedAttachmentsV2={boundary:string;bytes:Buffer};
export function encodeAttachments(files:readonly EmailAttachmentV2[]):EncodedAttachmentsV2{
 const boundary='1ce-mixed-'+randomBytes(18).toString('hex');
 return {boundary,bytes:Buffer.concat(files.flatMap(file=>{
  const name=fileNameParams(file.fileName);
  return [Buffer.from(`--${boundary}${CRLF}Content-Type: audio/mpeg${name.type}${CRLF}Content-Disposition: attachment${name.disposition}${CRLF}Content-Transfer-Encoding: base64${CRLF}${CRLF}`),
   base64Lines(file.bytes)];
 }))};
}

/** The whole message for one address. Header values must already be free of line breaks. */
export function buildEmail(content:EmailContentV2,attachments:EncodedAttachmentsV2|null,now=new Date()):Buffer{
 if([content.from.name,content.from.email,content.to,content.subject].some(value=>/[\u0000-\u001f\u007f]/.test(value)))throw Error('Invalid e-mail header');
 const alternative='1ce-text-'+randomBytes(18).toString('hex'),{text,html}=bodies(content);
 const part=(type:string,value:string)=>`--${alternative}${CRLF}Content-Type: ${type}; charset=UTF-8${CRLF}Content-Transfer-Encoding: quoted-printable${CRLF}${CRLF}${quotedPrintable(value)}${CRLF}`;
 const readable=`Content-Type: multipart/alternative; boundary="${alternative}"${CRLF}${CRLF}`+part('text/plain',text)+part('text/html',html)+`--${alternative}--${CRLF}`;
 const headers=['From: '+(content.from.name?displayName(content.from.name)+' ':'')+'<'+content.from.email+'>','To: <'+content.to+'>','Subject: '+headerText(content.subject),
  'Date: '+now.toUTCString().replace('GMT','+0000'),'MIME-Version: 1.0'].join(CRLF)+CRLF;
 if(!attachments)return Buffer.from(headers+readable);
 return Buffer.concat([Buffer.from(`${headers}Content-Type: multipart/mixed; boundary="${attachments.boundary}"${CRLF}${CRLF}--${attachments.boundary}${CRLF}${readable}`),
  attachments.bytes,Buffer.from(`--${attachments.boundary}--${CRLF}`)]);
}
