import {lazy,Suspense,useEffect,useState} from 'react';
import {analyticsEnabled} from './client';
import {afterFirstLook} from '../app/postVisit';
const View=lazy(()=>import('./ConsentView').then(module=>({default:module.AnalyticsConsent})));
/** Optional UI and its styles are downloaded only on configured installations. */
export function AnalyticsConsent(){
  const [shown,setShown]=useState(false);
  useEffect(()=>afterFirstLook(()=>setShown(true)),[]);
  return shown&&analyticsEnabled()?<Suspense fallback={null}><View/></Suspense>:null;
}
