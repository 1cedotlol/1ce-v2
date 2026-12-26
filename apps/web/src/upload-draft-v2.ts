// Until T209 this browser kept the last audio and editor settings of 1CE Upload and put
// them back on every visit. The page now opens empty, so what is still stored is removed.
const DATABASE='onece-upload-draft-v2';

export function deleteUploadDraftsV2():void{
 try{indexedDB.deleteDatabase(DATABASE);}catch{/* storage blocked: nothing reads it anyway */}
}
