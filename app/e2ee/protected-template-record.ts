import { canonicalE2eeValue, snapshotE2eeValue } from './commands.ts';
import type { VerifiedDirectory } from './directory.ts';
import { decodeE2eeBytes, encodeE2eeBytes, validateE2eeContext, validateE2eeEnvelope, importE2eeRoot,
  openE2eeEnvelope, type E2eeContext, type E2eeEnvelope } from './envelope.ts';
import { E2EE_CHUNK_BYTES, E2EE_MAX_FILE_BYTES, openE2eeFile, sealE2eeFile } from './files.ts';
import { assertTechnical, exactKeys, freshSecret, openRoot, sealRoot, type RootCapsule } from './keys.ts';
import { parseLegacyMigrationJson } from './legacy-json.ts';
import { samePrivateJson } from './product-json.ts';

const FORMAT = 'genesis-protected-shared-template-v1';
const REFERENCE = 'genesis-protected-shared-template-ref-v1';
const REKEYED_REFERENCE = 'genesis-protected-shared-template-ref-v2';
const MEDIA = 'application/json';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export type ProtectedTemplateLineage = {
  templateId: string;
  projectId: string;
  spaceId: string;
  sourceProjectIds: string[];
};
type TemplateDirectory = Pick<VerifiedDirectory, 'kind' | 'scopeId' | 'resourceId' | 'ownerId' | 'devices'>;
type RecipientCapsule = { deviceId: string; capsule: RootCapsule };
export type ProtectedTemplateContent = { title: string; manifest: unknown; notices: unknown[] };
type ProtectedTemplateRecord = {
  format: typeof FORMAT;
  lineage: ProtectedTemplateLineage;
  capsules: RecipientCapsule[];
  manifest: E2eeEnvelope;
  chunks: E2eeEnvelope[];
};
type ProtectedTemplateReference = { objectId: string; size: number; sha256: string } &
  ({ format: typeof REFERENCE; revision?: never } | { format: typeof REKEYED_REFERENCE; revision: number });

function invalid(): never {
  throw new Error('E2EE_PROTECTED_TEMPLATE_INVALID');
}

export function protectedTemplateLineage(value: unknown): ProtectedTemplateLineage {
  exactKeys(value, ['templateId', 'projectId', 'spaceId', 'sourceProjectIds']);
  const { templateId, projectId, spaceId, sourceProjectIds } = value;
  assertTechnical(templateId);
  assertTechnical(projectId);
  assertTechnical(spaceId);
  if (!Array.isArray(sourceProjectIds) || !sourceProjectIds.length || sourceProjectIds.length > 50) invalid();
  const sources = sourceProjectIds.map(id => { assertTechnical(id); return id; });
  if (sources.every(id => id === projectId) ||
      sources.some((id, index) => index > 0 && sources[index - 1] >= id)) invalid();
  return { templateId, projectId, spaceId, sourceProjectIds: sources };
}

function sameLineage(value: unknown, expected: ProtectedTemplateLineage): void {
  const actual = protectedTemplateLineage(value);
  if (actual.templateId !== expected.templateId || actual.projectId !== expected.projectId ||
      actual.spaceId !== expected.spaceId || actual.sourceProjectIds.length !== expected.sourceProjectIds.length ||
      actual.sourceProjectIds.some((id, index) => id !== expected.sourceProjectIds[index])) {
    throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  }
}

export function isProtectedTemplateRecord(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const format = Object.getOwnPropertyDescriptor(value, 'format')?.value;
  return format === REFERENCE || format === REKEYED_REFERENCE;
}

export function protectedTemplateReference(value: unknown): ProtectedTemplateReference {
  const versioned = value !== null && typeof value === 'object' &&
    Object.getOwnPropertyDescriptor(value, 'format')?.value === REKEYED_REFERENCE;
  exactKeys(value, versioned ? ['format', 'objectId', 'size', 'sha256', 'revision'] : ['format', 'objectId', 'size', 'sha256']);
  const { format, objectId, size, sha256 } = value;
  assertTechnical(objectId);
  if (!objectId.startsWith('protected-template:') ||
      typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > E2EE_MAX_FILE_BYTES ||
      typeof sha256 !== 'string') invalid();
  decodeE2eeBytes(sha256, 32);
  if (format === REKEYED_REFERENCE && typeof value.revision === 'number' &&
      Number.isSafeInteger(value.revision) && value.revision >= 2) {
    return { format, objectId, size, sha256, revision: value.revision };
  }
  if (format === REFERENCE) return { format, objectId, size, sha256 };
  invalid();
}

async function payloadHash(bytes: Uint8Array<ArrayBuffer>) {
  return encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

export async function protectedTemplateFileReference(objectId: string, revision: number, bytes: Uint8Array<ArrayBuffer>) {
  const fields = { objectId, size: bytes.length, sha256: await payloadHash(bytes) };
  return protectedTemplateReference(revision === 1 ? { ...fields, format: REFERENCE } :
    { ...fields, format: REKEYED_REFERENCE, revision });
}

/** The product body carries only a signed reference to the encrypted file. */
export async function encodeProtectedTemplatePayload(record: ProtectedTemplateRecord, objectId: string) {
  const bytes = encoder.encode(JSON.stringify(record));
  try {
    const revision = validateE2eeEnvelope(record.manifest).context.revision;
    const reference = await protectedTemplateFileReference(objectId, revision, bytes);
    return { reference, bytes };
  } catch (error) {
    bytes.fill(0);
    throw error;
  }
}

export async function decodeProtectedTemplatePayload(value: unknown, file: {
  bytes: Uint8Array; filename: string; mediaType: string; revision: number;
}) {
  const reference = protectedTemplateReference(value);
  if (file.revision !== 1 || file.filename !== '' || file.mediaType !== MEDIA ||
      file.bytes.length !== reference.size) invalid();
  // Hash and parse the same owned snapshot across the asynchronous digest.
  const bytes = new Uint8Array(file.bytes);
  try {
    if (await payloadHash(bytes) !== reference.sha256) invalid();
    const record = parseLegacyMigrationJson(decoder.decode(bytes), 'E2EE_PROTECTED_TEMPLATE_INVALID', E2EE_MAX_FILE_BYTES);
    exactKeys(record, ['format', 'lineage', 'capsules', 'manifest', 'chunks']);
    const { context } = validateE2eeEnvelope(record.manifest);
    if (context.revision !== (reference.revision ?? 1) || context.cryptoEpoch !== context.revision) invalid();
    return record;
  } finally {
    bytes.fill(0);
  }
}

export function validateProtectedTemplateContent(value: unknown) {
  exactKeys(value, ['title', 'manifest', 'notices']);
  if (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 2000 ||
      !value.manifest || typeof value.manifest !== 'object' || Array.isArray(value.manifest) ||
      !Array.isArray(value.notices)) invalid();
  return { title: value.title, manifest: value.manifest, notices: value.notices };
}

export function protectedTemplateObjectId(templateId: string, eventId?: string): string {
  assertTechnical(templateId);
  if (eventId === undefined) return 'template:' + templateId;
  assertTechnical(eventId);
  return 'template-audit:' + eventId;
}

function contextFor(expected: ProtectedTemplateLineage, source: E2eeContext, eventId?: string): E2eeContext {
  const context = validateE2eeContext(source);
  const expectedScope = 'template:' + expected.templateId;
  if (context.scopeId !== expectedScope || context.objectId !== protectedTemplateObjectId(expected.templateId, eventId) ||
      context.domain !== 'shared-project' || context.cryptoEpoch !== context.revision) {
    throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  }
  return context;
}

function recipientContext(context: E2eeContext, recipientId: string) {
  const { ownerId, scopeId, cryptoEpoch, keyId } = context;
  return { ownerId, scopeId, cryptoEpoch, keyId, recipientId };
}

function templateRecipients(bound: Pick<ProtectedTemplateLineage, 'projectId' | 'sourceProjectIds'>,
  library: TemplateDirectory, sources: TemplateDirectory[]) {
  const expectedSources = bound.sourceProjectIds.filter(id => id !== bound.projectId);
  const indexed = new Map(sources.map(source => [source.resourceId, source]));
  if (library.kind !== 'project' || library.resourceId !== bound.projectId ||
      indexed.size !== sources.length || indexed.size !== expectedSources.length ||
      sources.some(source => source.kind !== 'project') || expectedSources.some(id => !indexed.has(id))) {
    throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  }
  const recipients = [];
  for (const [deviceId, device] of library.devices) {
    if (device.revoked || device.deviceId !== deviceId) continue;
    const hasEverySource = sources.every(source => {
      const peer = source.devices.get(deviceId);
      return peer && !peer.revoked && peer.deviceId === deviceId && peer.userId === device.userId &&
        peer.receivingKey === device.receivingKey && peer.signingKey === device.signingKey;
    });
    if (!hasEverySource) continue;
    assertTechnical(deviceId);
    const { userId, signingKey, receivingKey } = device;
    recipients.push({ deviceId, userId, signingKey, receivingKey });
  }
  return recipients.sort((left, right) => left.deviceId < right.deviceId ? -1 : left.deviceId > right.deviceId ? 1 : 0);
}

function rosterFingerprint(templateId: string, scopeId: string, devices: ReturnType<typeof templateRecipients>) {
  return payloadHash(canonicalE2eeValue({format:'genesis-protected-template-roster-v1',templateId,scopeId,devices}));
}

export function protectedTemplateRosterFingerprint(templateId: string, library: TemplateDirectory, sources: TemplateDirectory[]) {
  assertTechnical(templateId);
  if (!sources.length || sources.length > 50) invalid();
  const devices=templateRecipients({projectId:library.resourceId,sourceProjectIds:sources.map(source=>source.resourceId)},library,sources);
  return rosterFingerprint(templateId,library.scopeId,devices);
}

export async function verifyProjectedTemplateRecipients(templateId:string,library:TemplateDirectory,sources:TemplateDirectory[],
 priorRosterHash:string,nextRosterHash:string,recipientDeviceIds:readonly string[]){
 const candidates=templateRecipients({projectId:library.resourceId,sourceProjectIds:sources.map(source=>source.resourceId)},library,sources);
 if(await rosterFingerprint(templateId,library.scopeId,candidates)!==priorRosterHash)throw new Error('E2EE_MEMBERSHIP_STALE');
 const selected=new Set(recipientDeviceIds),projected=candidates.filter(device=>selected.has(device.deviceId));
 if(projected.length!==recipientDeviceIds.length||!samePrivateJson(projected.map(device=>device.deviceId),recipientDeviceIds)||
   await rosterFingerprint(templateId,library.scopeId,projected)!==nextRosterHash)throw new Error('E2EE_MEMBERSHIP_REVIEW_MISMATCH');
}

type SealInput = {
  lineage: ProtectedTemplateLineage;
  context: E2eeContext;
  libraryDirectory: TemplateDirectory;
  sourceDirectories: TemplateDirectory[];
  signingKey: CryptoKey;
  requireCurrent: () => void;
};

/** Callers supply verified library and source directories, never a list of requested recipients. */
export async function sealProtectedTemplateRecord(input: SealInput & {content: ProtectedTemplateContent}) {
  input.requireCurrent();
  return sealPayload(input, validateProtectedTemplateContent(snapshotE2eeValue(input.content)));
}

function auditDetails(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

export async function sealProtectedTemplateAudit(input: SealInput & {eventId: string; details: unknown}) {
  input.requireCurrent();
  return sealPayload(input, auditDetails(snapshotE2eeValue(input.details)), input.eventId);
}

async function sealPayload(input: SealInput, body: unknown, eventId?: string): Promise<ProtectedTemplateRecord> {
  const { requireCurrent, signingKey } = input;
  requireCurrent();
  const bound = protectedTemplateLineage(input.lineage);
  const context = contextFor(bound, input.context, eventId);
  const recipients = templateRecipients(bound, input.libraryDirectory, input.sourceDirectories);
  if (context.ownerId !== input.libraryDirectory.ownerId || !recipients.some(device => device.deviceId === context.deviceId))
    throw new Error('E2EE_TEMPLATE_KEY_UNAVAILABLE');
  if (recipients.length > 2048) invalid();
  const plaintext = encoder.encode(JSON.stringify({ lineage: bound, content: body }));
  const secret = freshSecret();
  try {
    const root = await importE2eeRoot(secret);
    requireCurrent();
    const { manifest, chunks } = await sealE2eeFile(root, signingKey, context, plaintext, { filename: '', mediaType: MEDIA });
    const capsules: RecipientCapsule[] = [];
    for (const { deviceId, receivingKey } of recipients) {
      requireCurrent();
      const capsule = await sealRoot(secret, receivingKey, recipientContext(context, deviceId));
      capsules.push({ deviceId, capsule });
    }
    requireCurrent();
    return { format: FORMAT, lineage: bound, capsules, manifest, chunks };
  } finally {
    secret.fill(0);
    plaintext.fill(0);
  }
}

type OpenInput = {
  lineage: ProtectedTemplateLineage;
  context: E2eeContext;
  record: unknown;
  deviceId: string;
  receivingKey: CryptoKey;
  signer: CryptoKey;
  requireCurrent: () => void;
};

/** The expected context and signer come from the verified library operation, never from this record. */
export async function openProtectedTemplateRecord(input: OpenInput): Promise<ProtectedTemplateContent> {
  return validateProtectedTemplateContent((await openPayload(input)).content);
}

function rekeyContext(
  previous: OpenInput,
  successor: Pick<SealInput, 'lineage' | 'context' | 'requireCurrent'>,
  eventId?: string,
) {
  previous.requireCurrent();
  successor.requireCurrent();
  const lineage=protectedTemplateLineage(previous.lineage);
  sameLineage(successor.lineage,lineage);
  const before = contextFor(lineage, previous.context, eventId);
  const after = contextFor(lineage, successor.context, eventId);
  if (after.ownerId !== before.ownerId || after.dataGeneration !== before.dataGeneration ||
      after.schemaVersion !== before.schemaVersion || after.revision !== before.revision + 1 ||
      after.securityEpoch < before.securityEpoch || after.keyId === before.keyId) {
    throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  }
  return { lineage, after };
}

/** Builds the successor from the authenticated previous bytes and the reviewed
 * successor directories. The membership coordinator owns atomic publication. */
export async function rekeyProtectedTemplateRecord(previous: OpenInput, successor: SealInput, eventId?: string) {
  rekeyContext(previous, successor, eventId);
  const requireCurrent = () => {
    previous.requireCurrent();
    successor.requireCurrent();
  };
  const { content } = await openPayload({ ...previous, requireCurrent }, eventId);
  return eventId === undefined
    ? sealProtectedTemplateRecord({ ...successor, requireCurrent, content: validateProtectedTemplateContent(content) })
    : sealProtectedTemplateAudit({ ...successor, requireCurrent, eventId, details: auditDetails(content) });
}

/** Independent owner review of a staged successor before the membership commit. */
export async function verifyProtectedTemplateRekey(
  previous: OpenInput,
  successor: OpenInput & Pick<SealInput, 'libraryDirectory' | 'sourceDirectories'>,
  eventId?: string,
) {
  const { lineage, after } = rekeyContext(previous, successor, eventId);
  const before = await openPayload(previous, eventId);
  const next = await openPayload(successor, eventId);
  const validateContent = eventId === undefined ? validateProtectedTemplateContent : auditDetails;
  if (!samePrivateJson(validateContent(before.content), validateContent(next.content))) {
    throw new Error('E2EE_TEMPLATE_REKEY_CONTENT_CHANGED');
  }
  const { libraryDirectory, sourceDirectories } = successor;
  const expected = templateRecipients(lineage, libraryDirectory, sourceDirectories);
  if(after.ownerId!==successor.libraryDirectory.ownerId||!samePrivateJson(next.recipients,expected.map(row=>row.deviceId)))
    throw new Error('E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED');
  try{
    const reused=await openE2eeEnvelope(before.root,successor.signer,after,next.manifest);
    reused.fill(0);
  }catch(error){
    if(!(error instanceof Error)||error.message!=='E2EE_CORRUPT_ENVELOPE')throw error;
    const fingerprint = await rosterFingerprint(lineage.templateId,libraryDirectory.scopeId,expected);
    previous.requireCurrent();
    successor.requireCurrent();
    if (!samePrivateJson(expected, templateRecipients(lineage, libraryDirectory, sourceDirectories))) {
      throw new Error('E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED');
    }
    return fingerprint;
  }
  throw new Error('E2EE_TEMPLATE_REKEY_KEY_REUSED');
}

type RekeyFile = Omit<OpenInput, 'record'> & {
  reference: unknown;
  file: Parameters<typeof decodeProtectedTemplatePayload>[1];
};

/** Prepare fresh ciphertext without publishing it. The caller retains these
 * exact bytes for staging and obtains the independent owner approvals. */
export async function prepareProtectedTemplateRekeyFile(
  previous: RekeyFile,
  successor: SealInput,
  expectedRosterHash: string,
  eventId?: string,
) {
  decodeE2eeBytes(expectedRosterHash,32);
  const lineage=protectedTemplateLineage(previous.lineage),nextLineage=protectedTemplateLineage(successor.lineage);
  sameLineage(nextLineage,lineage);
  const current=()=>{previous.requireCurrent();successor.requireCurrent();};
  current();
  const expected=await protectedTemplateRosterFingerprint(lineage.templateId,successor.libraryDirectory,successor.sourceDirectories);
  if(expected!==expectedRosterHash)throw new Error('E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED');
  current();
  const record=await decodeProtectedTemplatePayload(previous.reference,previous.file);
  current();
  const sealed=await rekeyProtectedTemplateRecord({...previous,lineage,record,requireCurrent:current},
    {...successor,lineage:nextLineage,requireCurrent:current},eventId);
  const prepared=await encodeProtectedTemplatePayload(sealed,'protected-template:'+crypto.randomUUID());
  try{
    const roster=await protectedTemplateRosterFingerprint(lineage.templateId,successor.libraryDirectory,successor.sourceDirectories);
    current();
    if(roster!==expectedRosterHash)throw new Error('E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED');
    return prepared;
  }catch(error){prepared.bytes.fill(0);throw error;}
}

/** Verify the exact encrypted originals before producing the technical
 * fingerprint that an owner can include in a later membership approval. */
export async function verifyProtectedTemplateRekeyFiles(
  previous: RekeyFile,
  successor: RekeyFile & Pick<SealInput, 'libraryDirectory' | 'sourceDirectories'>,
  expectedRosterHash: string,
  eventId?: string,
) {
  decodeE2eeBytes(expectedRosterHash,32);
  const lineage=protectedTemplateLineage(previous.lineage);
  const nextLineage=protectedTemplateLineage(successor.lineage);
  const before=protectedTemplateReference(previous.reference);
  const after=protectedTemplateReference(successor.reference);
  if(before.objectId===after.objectId||(before.revision??1)+1!==after.revision)
    throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  const current=()=>{previous.requireCurrent();successor.requireCurrent();};
  current();
  const previousRecord=await decodeProtectedTemplatePayload(before,previous.file);
  current();
  const successorRecord=await decodeProtectedTemplatePayload(after,successor.file);
  current();
  const rosterHash=await verifyProtectedTemplateRekey({...previous,lineage,record:previousRecord,requireCurrent:current},
    {...successor,lineage:nextLineage,record:successorRecord,requireCurrent:current},eventId);
  if(rosterHash!==expectedRosterHash)throw new Error('E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED');
  const binding={format:'genesis-protected-template-rekey-proof-v1',templateId:lineage.templateId,eventId:eventId??null,
    previous:{objectId:before.objectId,revision:before.revision??1,size:before.size,sha256:before.sha256},
    successor:{objectId:after.objectId,revision:after.revision,size:after.size,sha256:after.sha256},rosterHash};
  const bytes=canonicalE2eeValue(binding);
  try{
    const fingerprint=await payloadHash(bytes);current();
    return {...binding,fingerprint};
  }finally{bytes.fill(0);}
}

export async function openProtectedTemplateAudit(input: OpenInput & {eventId: string}) {
  return auditDetails((await openPayload(input, input.eventId)).content);
}

async function openPayload(input: OpenInput, eventId?: string) {
  const { requireCurrent, signer, receivingKey, deviceId } = input;
  requireCurrent();
  assertTechnical(deviceId);
  const bound = protectedTemplateLineage(input.lineage);
  const context = contextFor(bound, input.context, eventId);
  const record = input.record;
  exactKeys(record, ['format', 'lineage', 'capsules', 'manifest', 'chunks']);
  if (record.format !== FORMAT || !Array.isArray(record.capsules) || !record.capsules.length ||
      record.capsules.length > 2048 || !Array.isArray(record.chunks) ||
      record.chunks.length > Math.ceil(E2EE_MAX_FILE_BYTES / E2EE_CHUNK_BYTES)) invalid();
  sameLineage(record.lineage, bound);

  let capsule: unknown;
  let previous = '';
  const recipients: string[] = [];
  for (const candidate of record.capsules) {
    exactKeys(candidate, ['deviceId', 'capsule']);
    assertTechnical(candidate.deviceId);
    if (previous >= candidate.deviceId) invalid();
    previous = candidate.deviceId;
    recipients.push(candidate.deviceId);
    if (candidate.deviceId === deviceId) capsule = snapshotE2eeValue(candidate.capsule);
  }
  if (!capsule) throw new Error('E2EE_TEMPLATE_KEY_UNAVAILABLE');
  const manifest = validateE2eeEnvelope(record.manifest);
  const chunks = new Map<string, E2eeEnvelope>();
  for (const source of record.chunks) {
    const chunk = validateE2eeEnvelope(source);
    if (chunks.has(chunk.context.objectId)) invalid();
    chunks.set(chunk.context.objectId, chunk);
  }
  const root = await openRoot(capsule, receivingKey, recipientContext(context, deviceId));
  requireCurrent();
  const file = await openE2eeFile(root, signer, context, manifest, async id => {
    requireCurrent();
    const chunk = chunks.get(id);
    if (!chunk) invalid();
    chunks.delete(id);
    return chunk;
  });
  try {
    requireCurrent();
    if (file.filename !== '' || file.mediaType !== MEDIA || chunks.size) invalid();
    const value = parseLegacyMigrationJson(decoder.decode(file.bytes), 'E2EE_PROTECTED_TEMPLATE_INVALID', E2EE_MAX_FILE_BYTES);
    exactKeys(value, ['lineage', 'content']);
    sameLineage(value.lineage, bound);
    return {content:value.content,root,manifest,recipients};
  } finally {
    file.bytes.fill(0);
  }
}
