'use client';
import {Fragment,useEffect,useState,type ReactNode} from 'react';

/** After activation or verified personal cancellation, replace observers and
 * editors together so the new view reads the confirmed storage mode. */
export function PrivateProductBoundary({children}:{children:ReactNode}){
 const [generation,setGeneration]=useState(0);
 useEffect(()=>{const refresh=()=>setGeneration(value=>value+1);window.addEventListener('genesis-private-migration-complete',refresh);return()=>window.removeEventListener('genesis-private-migration-complete',refresh);},[]);
 return <Fragment key={generation}>{children}</Fragment>;
}
