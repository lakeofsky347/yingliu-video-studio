import {useEffect,useRef,useState} from 'react';
import type {RegistrySnapshot} from '../models/contracts.ts';

export const modelsChanged='yingliu-models-changed';
const empty=():RegistrySnapshot=>({version:1,connections:[],models:[],roles:[]});

/** Never replace a fresh selection with an older, slower catalog response. */
export function useMediaCatalog(projectId:string,load:()=>Promise<RegistrySnapshot>){
  const [catalog,setCatalog]=useState(empty),[error,setError]=useState('');
  const loader=useRef(load);loader.current=load;
  useEffect(()=>{
    let version=0;setCatalog(empty());setError('');
    const refresh=async()=>{
      const current=++version;
      try{const result=await loader.current();if(current===version){setCatalog(result);setError('');}}
      catch(cause){if(current===version){setCatalog(empty());setError(cause instanceof Error?cause.message:'读取模型配置失败');}}
    };
    window.addEventListener(modelsChanged,refresh);void refresh();
    return ()=>{version++;window.removeEventListener(modelsChanged,refresh);};
  },[projectId]);
  return {catalog,error};
}
