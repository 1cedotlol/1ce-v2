import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
const menu=read('project-context-menu-v2.tsx');
const profile=read('public-profile-v2.tsx');
const dialog=read('project-action-dialog-v2.tsx');
const glass=read('glass-dialog-v2.tsx');
const stems=read('use-owned-stems-v2.ts');
const download=read('owner-download-v2.ts');
const zip=read('zip-archive-v2.ts');

test('owner profiles can download originals while nonowner MP3 picker stays as before',()=>{
 assert.match(profile,/if\(ownerOf\(project\)\)\{/);
 assert.match(profile,/await downloadOwnedProjectV2\(/);
 assert.match(profile,/const manifest=await fetchPlayableProjectV2/);
 assert.match(profile,/setDownloadPicker\(\{project,tracks:manifest.tracks/);
 assert.match(profile,/onDownload=\{downloadBusy\?undefined:\(\)=>void beginDownload\(menu.project\)\}/);
});
test('stems action uses verified existing upload protocol and transactional owner-only reference',()=>{
 assert.match(dialog,/export type ProjectAction='add'\|'folder'\|'edit'\|'share'\|'versions'\|'rename'\|'cover'\|'stems'\|'delete'/);
 assert.match(stems,/ownedBeatFilesV2\(beatId,request.signal\)/);
 assert.match(stems,/result.beatId===beatId&&result.revision===revision/);
 assert.match(download,/row.stems_file_id!==null&&!stems/);
 assert.match(dialog,/kind:'stems',name:file.name,contentType:mime,size:file.size,sha256/);
 assert.match(dialog,/fetch\(init.uploadUrl,\{method:'PUT'/);
 assert.ok(dialog.includes("'/api/library/files/'+id+'/complete'"));
 // T167: the server refuses stems when the item type changed since the dialog opened.
 assert.match(dialog,/root\+'beat\/'\+project.id\+'\/stems-attach','POST',\{stemsFileId,expectedTrackType:project.track_type==='song'\?'song':'beat'\}/);
 assert.match(dialog,/finally\{[\s\S]*?setFile\(null\);\s*refreshStems\(\)/);
 assert.match(dialog,/downloadOwnedStemsV2\(stems.fileId,project.title\)/);
 assert.match(dialog,/canUploadStems&&<>/);
 assert.doesNotMatch(dialog,/removeStems|Remove attached stems/);
 assert.match(dialog,/<GlassFileInputV2 kind="stems" file=\{file\} disabled=\{busy\} onChange=\{setFile\}/);
 assert.match(glass,/const accept=kind==='cover'\?'\.jpg,\.jpeg,\.png,\.webp':kind==='stems'\?'\.zip,application\/zip':'\.mp3,\.wav,audio\/mpeg,audio\/wav'/);
 assert.match(glass,/type="file"[^\n]*accept=\{accept\}/);
 assert.match(glass,/!disabled&&event\.dataTransfer\.files\.length\)onChange\(event\.dataTransfer\.files\[0\]\)/);
});
test('pack ZIP uses Home owner manifest, original audio and optional private stems, preserving pack order',()=>{
 assert.match(download,/\/api\/library\/files\/pack-tracks\//);
 assert.match(download,/\/api\/library\/files\/beat\//);
 assert.ok(download.includes("'/api/library/files/'+kind+'/'+id"));
 assert.match(download,/for\(const \[index,beat\] of beats.entries\(\)\)/);
 assert.match(download,/entries.push\(\{name:folder\+'\/'\+label\+'\.'\+audio.extension,body:audio.blob\}\)/);
 assert.match(download,/entries.push\(\{name:folder\+'\/stems\/'\+label\+'\.zip',body:stems.blob\}\)/);
 assert.match(download,/zipArchiveV2\(entries,signal\)/);
 assert.match(download,/bytes>750\*1024\*1024/);
 assert.doesNotMatch(download,/POST|PUT|DELETE/);
});
test('ZIP writer has structural CRC32, UTF-8, central-directory and size bounds',()=>{
 assert.match(zip,/0x04034b50/);
 assert.match(zip,/0x02014b50/);
 assert.match(zip,/0x06054b50/);
 assert.match(zip,/0xedb88320/);
 assert.match(zip,/0x0800/);
 assert.match(zip,/if\(!entries.length\|\|entries.length>1024\)/);
 assert.match(zip,/if\(signal\?\.aborted\)/);
 assert.match(zip,/new Blob\(\[\.\.\.parts,\.\.\.central,end.bytes\]/);
});
