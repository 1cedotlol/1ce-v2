import {useCallback,useEffect,useState} from 'react';
import {ownedBeatFilesV2} from './owner-download-v2';

type StemsState =
 | {status:'loading'}
 | {status:'error';message:string}
 | {status:'ready';fileId:number|null;wavFileId:number|null};

const loading:StemsState={status:'loading'};

export function useOwnedStemsV2(beatId:string|undefined){
 const [revision,setRevision]=useState(0);
 const [result,setResult]=useState<{beatId:string;revision:number;state:StemsState}>();
 const refresh=useCallback(()=>setRevision(previous=>previous+1),[]);

 useEffect(()=>{
  if(!beatId)return;
  const request=new AbortController();
  const finish=(state:StemsState)=>{
   if(!request.signal.aborted)setResult({beatId,revision,state});
  };
  void ownedBeatFilesV2(beatId,request.signal).then(
   beat=>finish({status:'ready',fileId:beat.stems_file_id,wavFileId:beat.wav_file_id}),
   error=>finish({status:'error',message:error instanceof Error?error.message:'Unable to load stems'})
  );
  return()=>request.abort();
 },[beatId,revision]);

 const state=result&&result.beatId===beatId&&result.revision===revision?result.state:loading;
 return {state,refresh};
}
