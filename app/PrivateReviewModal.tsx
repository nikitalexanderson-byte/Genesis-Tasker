'use client';
import {useLayoutEffect,useRef,type ReactNode} from 'react';

/** Keep the initiating native editor open, with its input intact. Only the
 * private review occupies the top layer until it is explicitly closed. */
export function PrivateReviewModal({titleId,descriptionId,language,className,onRequestClose,children}:{
 titleId:string;descriptionId?:string;language?:string;className?:string;onRequestClose:()=>void;children:ReactNode;
}){
 const modalRef=useRef<HTMLDialogElement>(null);
 useLayoutEffect(()=>{const modal=modalRef.current;if(!modal)return;modal.showModal();return()=>{if(modal.open)modal.close();};},[]);
 return <dialog ref={modalRef} className={["private-vault-gate private-review-gate",className].filter(Boolean).join(" ")}
  lang={language} aria-labelledby={titleId} aria-describedby={descriptionId} onCancel={event=>{event.preventDefault();onRequestClose();}} data-no-translate>{children}</dialog>;
}
