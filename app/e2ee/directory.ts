import { MAX_CATALOGUE_HEADS } from './catalogue-limits.ts';
import { canonicalE2eeValue, e2eeCommandHash, snapshotE2eeValue, verifyE2eeCommand, type SignedE2eeCommand, type WireValue } from './commands.ts';
import { decodeE2eeBytes, encodeE2eeBytes, type E2eeContext } from './envelope.ts';
import { assertTechnical, exactKeys, HPKE_SUITE, type PublicDeviceKeys, type RecoveryKit, type RootCapsule } from './keys.ts';

export const MAX_E2EE_DIRECTORY_EVENTS = 2112;
export const MAX_E2EE_DIRECTORY_BYTES = 64 * 1024 * 1024;
export const MAX_E2EE_ROTATION_RECIPIENTS = 257;
export const MAX_E2EE_ROTATION_REVOCATIONS = 256;
export const MAX_E2EE_ROTATION_ROSTER = MAX_E2EE_ROTATION_RECIPIENTS + MAX_E2EE_ROTATION_REVOCATIONS;

export type DirectoryCheckpoint = { revision: number; hash: string };
export type DeviceRole = 'owner'|'writer'|'commenter'|'reader';
export type HistoricalRoot = { cryptoEpoch:number; keyId:string; capsule:RootCapsule };
export type RecoveryArchiveEvidence = {sourceId:string;sourceHash:string;replacementId:string;replacementHash:string;contentManifestHash:string};
export type VerifiedDevice = PublicDeviceKeys & { deviceId: string; userId: string; role: DeviceRole; revoked: boolean; capsule: RootCapsule; historyCapsules:HistoricalRoot[] };
export type VerifiedDirectory = { ownerId: string; scopeId: string; resourceId: string; kind: 'personal'|'project'|'space';
  cryptoEpoch: number; securityEpoch: number; keyId: string; generation: number; state: 'preparing'|'active';
  checkpoint: DirectoryCheckpoint; recoveryKit: RecoveryKit; recoveryCapsule: RootCapsule; devices: Map<string, VerifiedDevice>;
  sealedHeads:{cryptoEpoch:number;hash:string;count:number}|null;membershipHash?:string;
  recoveryOrigin?:PublicDeviceKeys;recoveryHistory?:HistoricalRoot[];recoveryArchives?:RecoveryArchiveEvidence[] };
export async function signingPublicKey(spki: string, exportable = false): Promise<CryptoKey> {
  return crypto.subtle.importKey('spki', decodeE2eeBytes(spki, 91), { name: 'ECDSA', namedCurve: 'P-256' }, exportable, ['verify']);
}
function requireState(ok: boolean): asserts ok { if (!ok) throw new Error('E2EE_UNTRUSTED_DIRECTORY'); }
function objectPayload(value: unknown): Record<string, WireValue> {
  requireState(!!value && typeof value === 'object' && !Array.isArray(value)); return value as Record<string, WireValue>;
}

function verifiedRecoveryCapsule(value:unknown):RootCapsule {
 const capsule=objectPayload(value);
 exactKeys(capsule,['suite','enc','ciphertext']);requireState(capsule.suite===HPKE_SUITE);
 decodeE2eeBytes(capsule.enc,65);decodeE2eeBytes(capsule.ciphertext,48);
 return capsule as RootCapsule;
}

async function recoveryTransition(command:SignedE2eeCommand['command'],directory:VerifiedDirectory,epochs:Map<number,string>){
 const payload=command.payload;
 exactKeys(payload,['protocol','planHash','kit','rotation','historyCapsules','originalArchives','selfProof']);
 requireState(command.deviceId==='recovery'&&payload.protocol===2&&directory.state==='active');
 decodeE2eeBytes(payload.planHash,32);
 const kit=payload.kit as unknown as RecoveryKit;
 exactKeys(kit,['protocol','ownerId','authority','protectedKeys']);
 exactKeys(kit.authority,['signingKey','receivingKey']);
 exactKeys(kit.protectedKeys,['protocol','ownerId','purpose','salt','nonce','ciphertext']);
 requireState(kit.protocol===1&&kit.ownerId===directory.ownerId&&kit.protectedKeys.protocol===1&&kit.protectedKeys.ownerId===directory.ownerId&&
  kit.protectedKeys.purpose==='recovery-authority'&&kit.authority.signingKey!==directory.recoveryKit.authority.signingKey&&
  kit.authority.receivingKey!==directory.recoveryKit.authority.receivingKey);
 decodeE2eeBytes(kit.authority.receivingKey,65);decodeE2eeBytes(kit.protectedKeys.salt,32);
 decodeE2eeBytes(kit.protectedKeys.nonce,12);decodeE2eeBytes(kit.protectedKeys.ciphertext,16,65552);
 const key=await signingPublicKey(kit.authority.signingKey),proof=structuredClone(command);
 delete proof.payload.selfProof;
 await verifyE2eeCommand({command:proof,signature:payload.selfProof as string},key);
 requireState(Array.isArray(payload.historyCapsules)&&payload.historyCapsules.length===epochs.size);
 const history:HistoricalRoot[]=[];let prior=0;
 for(const raw of payload.historyCapsules){
  const row=objectPayload(raw);exactKeys(row,['cryptoEpoch','keyId','capsule']);
  requireState(typeof row.cryptoEpoch==='number'&&row.cryptoEpoch>prior&&typeof row.keyId==='string'&&epochs.get(row.cryptoEpoch)===row.keyId);
  prior=row.cryptoEpoch;history.push({cryptoEpoch:row.cryptoEpoch,keyId:row.keyId,capsule:verifiedRecoveryCapsule(row.capsule)});
 }
 const rotation=objectPayload(payload.rotation);
 exactKeys(rotation,['cryptoEpoch','securityEpoch','keyId','capsules','recoveryCapsule','retiredManifestHash','retiredObjectCount']);
 verifiedRecoveryCapsule(rotation.recoveryCapsule);
 requireState(Array.isArray(payload.originalArchives)&&payload.originalArchives.length<=(directory.kind==='personal'?4096:0));
 const archives:RecoveryArchiveEvidence[]=[];
 for(const raw of payload.originalArchives){
  const entry=objectPayload(raw);
  exactKeys(entry,['sourceId','sourceHash','replacementId','replacementHash','contentManifestHash']);
  assertTechnical(entry.sourceId);assertTechnical(entry.replacementId);
  for(const field of ['sourceHash','replacementHash','contentManifestHash'] as const)decodeE2eeBytes(entry[field],32);
  archives.push(entry as RecoveryArchiveEvidence);
 }
 return {key,kit,history,archives,rotation:{...rotation,revokedDeviceIds:[]} as Record<string,WireValue>};
}

export function snapshotDirectoryEvents(events: SignedE2eeCommand[]): SignedE2eeCommand[] {
  requireState(Array.isArray(events) && events.length >= 1 && events.length <= MAX_E2EE_DIRECTORY_EVENTS);
  return snapshotE2eeValue(events, MAX_E2EE_DIRECTORY_BYTES);
}
/** Rebuilds trust from signatures. The server's devices/approved flags are not consulted.
 * pin is saved independently (recovery kit or a trusted-device QR/fingerprint exchange).
 * A fresh client without such a pin cannot claim to detect a complete server fork/rollback.
 */
export async function verifyDeviceDirectory(ownerId: string, scopeId: string, pinnedAuthority: PublicDeviceKeys,
  events: SignedE2eeCommand[], previous?: DirectoryCheckpoint, onVerified?:(directory:VerifiedDirectory)=>void): Promise<VerifiedDirectory> {
  assertTechnical(ownerId); assertTechnical(scopeId); exactKeys(pinnedAuthority, ['signingKey', 'receivingKey']);
  pinnedAuthority = snapshotE2eeValue(pinnedAuthority);
  const packets = structuredClone(snapshotDirectoryEvents(events));
  previous = previous ? snapshotE2eeValue(previous) : undefined;
  let authority = await signingPublicKey(pinnedAuthority.signingKey);
  let directory: VerifiedDirectory | undefined, checkedPrevious = !previous;
  const epochs=new Map<number,string>();
  for (let index = 0; index < packets.length; index++) {
    const packet = packets[index], command = packet.command;
    requireState(command.ownerId === ownerId && command.scopeId === scopeId);
    if (!directory) {
      requireState(command.action === 'bootstrap' && command.expectedRevision === 0 && command.checkpointHash === 'genesis' && command.securityEpoch === 1);
      await verifyE2eeCommand(packet, authority);
      const payload = command.payload;
      const kit = payload.recoveryKit as unknown as RecoveryKit;
      requireState(kit.protocol === 1 && kit.ownerId === ownerId
        && kit.authority.signingKey === pinnedAuthority.signingKey && kit.authority.receivingKey === pinnedAuthority.receivingKey);
      const publicKeys = objectPayload(payload.deviceKeys);
      requireState(typeof publicKeys.signingKey === 'string' && typeof publicKeys.receivingKey === 'string');
      const self = structuredClone(command); delete self.payload.selfProof;
      await verifyE2eeCommand({ command: self, signature: payload.selfProof as string }, await signingPublicKey(publicKeys.signingKey));
      requireState(['personal','project','space'].includes(payload.kind as string));
      assertTechnical(payload.resourceId); assertTechnical(payload.keyId);
      requireState(Number.isSafeInteger(payload.generation) && (payload.generation as number) >= 1);
      directory = { ownerId, scopeId, resourceId: payload.resourceId, kind: payload.kind as VerifiedDirectory['kind'], cryptoEpoch: 1, securityEpoch: 1,
        keyId: payload.keyId, generation: payload.generation as number, state: 'preparing', checkpoint: { revision: 1, hash: await e2eeCommandHash(command) },
        recoveryKit: kit, recoveryCapsule: payload.recoveryCapsule as unknown as RootCapsule, sealedHeads:null,
        devices: new Map([[command.deviceId, { ...publicKeys as PublicDeviceKeys, deviceId: command.deviceId, userId: ownerId, role: 'owner', revoked: false,
          capsule: payload.deviceCapsule as unknown as RootCapsule, historyCapsules:[] }]]) };
      epochs.set(1,payload.keyId);
    } else {
      requireState(command.expectedRevision === directory.checkpoint.revision && command.checkpointHash === directory.checkpoint.hash
        && command.securityEpoch === directory.securityEpoch);
      const signer = directory.devices.get(command.deviceId);
      // Directory authority belongs to the pinned owner. An ACL boolean or a valid
      // reader signature cannot delegate authority over future encryption keys.
      requireState(command.deviceId === 'recovery' || (!!signer && !signer.revoked && signer.userId === ownerId && signer.role === 'owner'));
      await verifyE2eeCommand(packet, command.deviceId === 'recovery' ? authority : await signingPublicKey(signer!.signingKey));
      delete directory.membershipHash;
      const replacement = command.action==='replace-recovery'?await recoveryTransition(command,directory,epochs):null;
      const payload = replacement?.rotation??command.payload;
      if (command.action === 'enroll') {
        const challenge = objectPayload(payload.challenge);
        requireState(challenge.scopeId === scopeId && typeof challenge.deviceId === 'string' && !directory.devices.has(challenge.deviceId)
          && typeof challenge.userId === 'string' && (directory.kind !== 'personal' || challenge.userId === ownerId));
        assertTechnical(challenge.deviceId); assertTechnical(challenge.userId);
        requireState(['owner','writer','commenter','reader'].includes(challenge.role as string)
          && (challenge.role === 'owner') === (challenge.userId === ownerId));
        requireState(typeof challenge.signingKey === 'string' && typeof challenge.receivingKey === 'string');
        requireState(Array.isArray(payload.historyCapsules)&&payload.historyCapsules.length===epochs.size-1);
        const historical=new Set<number>();
        for(const entry of payload.historyCapsules) {
          const grant=objectPayload(entry);requireState(typeof grant.cryptoEpoch==='number'&&grant.cryptoEpoch<directory.cryptoEpoch
            &&!historical.has(grant.cryptoEpoch)&&epochs.get(grant.cryptoEpoch)===grant.keyId);historical.add(grant.cryptoEpoch);
        }
        await signingPublicKey(challenge.signingKey); decodeE2eeBytes(challenge.receivingKey, 65);
        const enrollmentPrefix = new TextEncoder().encode('GENESIS-E2EE-ENROLLMENT\0v1\0');
        const challengeBytes = canonicalE2eeValue(challenge), proofBytes = new Uint8Array(enrollmentPrefix.length + challengeBytes.length);
        proofBytes.set(enrollmentPrefix); proofBytes.set(challengeBytes,enrollmentPrefix.length);
        requireState(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},await signingPublicKey(challenge.signingKey),
          decodeE2eeBytes(payload.selfProof,64),proofBytes));
        directory.devices.set(challenge.deviceId, { deviceId: challenge.deviceId, userId: challenge.userId, role: challenge.role as DeviceRole, signingKey: challenge.signingKey,
          receivingKey: challenge.receivingKey, revoked: false, capsule: payload.capsule as unknown as RootCapsule, historyCapsules:[...payload.historyCapsules as unknown as HistoricalRoot[]] });
      } else if (command.action === 'rotate'||command.action==='rotate-membership'||replacement) {
        decodeE2eeBytes(payload.retiredManifestHash,32);
        requireState(Number.isSafeInteger(payload.retiredObjectCount)&&(payload.retiredObjectCount as number)>=0&&(payload.retiredObjectCount as number)<=MAX_CATALOGUE_HEADS);
        directory.sealedHeads={cryptoEpoch:directory.cryptoEpoch,hash:payload.retiredManifestHash as string,count:payload.retiredObjectCount as number};
        requireState(payload.cryptoEpoch === directory.cryptoEpoch + 1 && payload.securityEpoch === directory.securityEpoch + 1
          && ![...epochs.values()].includes(payload.keyId as string) && typeof payload.keyId === 'string' && Array.isArray(payload.revokedDeviceIds) && Array.isArray(payload.capsules));
        for (const id of payload.revokedDeviceIds) {
          requireState(typeof id === 'string' && !!directory.devices.get(id) && !directory.devices.get(id)!.revoked);
          directory.devices.get(id)!.revoked = true;
        }
        const updated = new Set<string>();
        for (const item of payload.capsules) {
          const entry = objectPayload(item);
          requireState(typeof entry.deviceId === 'string' && !updated.has(entry.deviceId));
          if(replacement)verifiedRecoveryCapsule(entry.capsule);
          const device = directory.devices.get(entry.deviceId);
          requireState(!!device && !device.revoked);
          device.historyCapsules.push({cryptoEpoch:directory.cryptoEpoch,keyId:directory.keyId,capsule:device.capsule});
          device.capsule = entry.capsule as unknown as RootCapsule; updated.add(entry.deviceId);
        }
        requireState([...directory.devices.values()].every(device => device.revoked || updated.has(device.deviceId)));
        if(command.action==='rotate-membership'){
          directory.membershipHash=payload.membershipHash as string;
          decodeE2eeBytes(payload.membershipHash,32);requireState(Array.isArray(payload.roleChanges)&&payload.roleChanges.length===updated.size);const changed=new Set<string>();
          for(const raw of payload.roleChanges){const change=objectPayload(raw);requireState(Object.keys(change).length===2&&typeof change.deviceId==='string'&&updated.has(change.deviceId)&&!changed.has(change.deviceId));
            const device=directory.devices.get(change.deviceId)!;requireState(['owner','writer','commenter','reader'].includes(String(change.role))&&(change.role==='owner')===(device.userId===ownerId));
            device.role=change.role as DeviceRole;changed.add(change.deviceId);}
        }
        directory.cryptoEpoch++; directory.securityEpoch++; directory.keyId = payload.keyId;
        epochs.set(directory.cryptoEpoch,directory.keyId);
        directory.recoveryCapsule = payload.recoveryCapsule as unknown as RootCapsule;
        if(replacement){
          authority=replacement.key;
          directory.recoveryOrigin=pinnedAuthority;
          directory.recoveryKit=replacement.kit;
          directory.recoveryHistory=replacement.history;
          directory.recoveryArchives=replacement.archives;
        }
      } else requireState(command.action === 'migration-commit' && directory.state === 'preparing');
      if (command.action === 'migration-commit') {
        requireState(Number.isSafeInteger(payload.generation) && (payload.generation as number) >= directory.generation);
        decodeE2eeBytes(payload.manifestHash,32);requireState(Number.isSafeInteger(payload.objectCount)&&(payload.objectCount as number)>=0&&(payload.objectCount as number)<=MAX_CATALOGUE_HEADS);
        directory.sealedHeads={cryptoEpoch:0,hash:payload.manifestHash as string,count:payload.objectCount as number};
        directory.state = 'active'; directory.generation = payload.generation as number;
      }
      const digest = new TextEncoder().encode(`${directory.checkpoint.hash}\0${await e2eeCommandHash(command)}`);
      directory.checkpoint = { revision: directory.checkpoint.revision + 1,
        hash: encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256', digest))) };
    }
    if (previous?.revision === directory.checkpoint.revision) {
      requireState(previous.hash === directory.checkpoint.hash); checkedPrevious = true;
    }
    // Historical frames retain that epoch's keys and roles. Only the completed
    // directory carries each device's accumulated grants for opening the vault.
    if (onVerified) {
      const devices = new Map<string, VerifiedDevice>();
      for (const [id, device] of directory.devices) devices.set(id, {...device, historyCapsules: []});
      const frame={...directory,devices};delete frame.recoveryHistory;delete frame.recoveryArchives;
      onVerified(structuredClone(frame));
    }
  }
  requireState(!!directory && checkedPrevious);
  return directory;
}

/** A replacement proof made by the independently supplied authority also
 * authenticates the earlier checkpoint and the chain leading to it. */
export async function verifyRecoveryDirectory(ownerId:string,scopeId:string,authority:PublicDeviceKeys,events:SignedE2eeCommand[]){
 const packets=snapshotDirectoryEvents(events),first=packets[0]?.command;
 requireState(!!first&&first.action==='bootstrap');
 const origin=(first.payload.recoveryKit as unknown as RecoveryKit).authority;
 const expected=snapshotE2eeValue(authority);
 const directory=await verifyDeviceDirectory(ownerId,scopeId,origin,packets);
 if(directory.recoveryKit.authority.signingKey!==expected.signingKey||directory.recoveryKit.authority.receivingKey!==expected.receivingKey)throw new Error('E2EE_AUTHORITY_CHANGED');
 return directory;
}

/** Fingerprint contains only public keys and the verified checkpoint. Compare out of band. */
export async function directoryFingerprint(directory: VerifiedDirectory) {
  return encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256', canonicalE2eeValue({
    ownerId: directory.ownerId, scopeId: directory.scopeId, authority: directory.recoveryKit.authority,
    revision: directory.checkpoint.revision, checkpointHash: directory.checkpoint.hash,
  }))));
}

/** Resolve content authority from the signed roster at this envelope's epoch.
 * Historical envelopes require their verified historical directory, never an
 * unsigned server role or the latest revoked-device boolean. */
export async function contentSigningKey(directory:VerifiedDirectory,context:E2eeContext):Promise<CryptoKey> {
  requireState(context.domain!=='shared-comment'||context.revision===1);
  requireState(context.ownerId===directory.ownerId&&context.scopeId===directory.scopeId
    &&context.cryptoEpoch===directory.cryptoEpoch&&context.securityEpoch===directory.securityEpoch
    &&context.keyId===directory.keyId&&context.dataGeneration===directory.generation);
  const device=directory.devices.get(context.deviceId);
  requireState(!!device&&!device.revoked&&(device.role==='owner'||device.role==='writer'
    ||device.role==='commenter'&&context.domain==='shared-comment'));
  requireState(directory.kind==='personal'? !['shared-project','shared-comment'].includes(context.domain)
    :['shared-project','shared-comment','mindmap','attachment','key-check'].includes(context.domain));
  return signingPublicKey(device.signingKey);
}
