import { canonicalE2eeValue } from './commands.ts';
import { decodeE2eeBytes, encodeE2eeBytes, E2EE_SUITE, type E2eeContext } from './envelope.ts';
import type { VerifiedDirectory } from './directory.ts';
import type { MigrationContent, MigrationSourceContext } from './migration.ts';
import { parseLegacyMigrationJson } from './legacy-json.ts';
import { encodeProtectedTemplatePayload, protectedTemplateLineage, protectedTemplateObjectId, sealProtectedTemplateAudit,
  sealProtectedTemplateRecord, validateProtectedTemplateContent, protectedTemplateRosterFingerprint,
  type ProtectedTemplateLineage } from './protected-template-record.ts';
import { validateSharedTemplateManifest } from './shared-domain-values.ts';

type Row = Record<string, unknown>;
export const TEMPLATE_MIGRATION_PUBLICATION_PREFIX='protected-template:migration:';
type Binding = {
  library: VerifiedDirectory;
  deviceId: string;
  signingKey: CryptoKey;
  requireCurrent: () => void;
};
export type TemplateMigrationPlan = {
  binding: Binding;
  sourceHash: string;
  lineages: ReadonlyMap<string, ProtectedTemplateLineage>;
  sources: ReadonlyMap<string, VerifiedDirectory>;
};
export type TemplateMigrationPlanProvider = (context: MigrationSourceContext) => Promise<TemplateMigrationPlan | undefined>;

export type TemplateSourceCheckpoint = {
  projectId: string;
  scopeId: string;
  checkpointHash: string;
  directoryRevision: number;
};
export type TemplateMigrationReview = {
  lineages: ProtectedTemplateLineage[];
  sourceCheckpoints: ReadonlyMap<string, TemplateSourceCheckpoint>;
  reviewedSourceHash: string | null;
  reviewHash: string | null;
};

export async function prepareTemplateMigrationPlan(input: {
  binding: Binding;
  sourceHash: string;
  readReview: () => Promise<TemplateMigrationReview>;
  openSourceDirectory: (projectId: string) => Promise<VerifiedDirectory>;
}): Promise<TemplateMigrationPlan | undefined> {
  const {binding,sourceHash}=input;
  const {library,deviceId,requireCurrent}=binding;
  requireCurrent();
  decodeE2eeBytes(sourceHash,32).fill(0);
  const own=library.devices.get(deviceId);
  if(library.kind!=='project'||!own||own.revoked||own.userId!==library.ownerId||own.role!=='owner')
    throw new Error('E2EE_OWNER_REQUIRED');
  const {lineages:reviewed,sourceCheckpoints,reviewedSourceHash}=await input.readReview();requireCurrent();
  if(!reviewed.length)return undefined;
  if(reviewedSourceHash!==sourceHash)throw new Error('E2EE_SOURCE_CHANGED');
  const lineages=new Map<string,ProtectedTemplateLineage>(),sourceIds=new Set<string>();
  const spaceId=reviewed[0].spaceId;
  for(const entry of reviewed){
    const lineage=protectedTemplateLineage(entry);
    if(lineage.projectId!==library.resourceId||lineage.spaceId!==spaceId||lineages.has(lineage.templateId))
      throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
    lineages.set(lineage.templateId,lineage);
    for(const id of lineage.sourceProjectIds)if(id!==library.resourceId)sourceIds.add(id);
  }
  const sources=new Map<string,VerifiedDirectory>();
  if(sourceCheckpoints.size!==sourceIds.size)throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  for(const id of sourceIds){
    const checkpoint=sourceCheckpoints.get(id);
    if(!checkpoint||checkpoint.projectId!==id)throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
    const directory=await input.openSourceDirectory(id);requireCurrent();
    if(directory.scopeId!==checkpoint.scopeId||directory.checkpoint.hash!==checkpoint.checkpointHash||
      directory.checkpoint.revision!==checkpoint.directoryRevision)throw new Error('E2EE_DIRECTORY_CONFLICT');
    const peer=directory.devices.get(deviceId);
    if(directory.kind!=='project'||directory.state!=='active'||directory.resourceId!==id||
      !peer||peer.revoked||peer.userId!==own.userId||peer.receivingKey!==own.receivingKey||peer.signingKey!==own.signingKey)
      throw new Error('E2EE_TEMPLATE_KEY_UNAVAILABLE');
    sources.set(id,directory);
  }
  return{binding:{...binding},sourceHash,lineages,sources};
}

type LegacyTemplateSource = {
  row: Readonly<Row>;
  lineage: ProtectedTemplateLineage;
  sourceDirectories: VerifiedDirectory[];
  migration: MigrationSourceContext;
  binding: Binding;
};

function migrationSealInput(input:LegacyTemplateSource,eventId?:string){
  const { row, lineage, sourceDirectories, migration, binding } = input;
  const { library, deviceId, signingKey, requireCurrent } = binding;
  requireCurrent();
  if (library.kind !== 'project' || library.resourceId !== lineage.projectId ||
      library.scopeId !== migration.scopeId || library.ownerId !== migration.ownerId ||
      row.project_id !== lineage.projectId) {
    throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  }
  // Bootstrap creates the first signed product revision. The original revision
  // remains in the retained row alongside the legacy timestamps and deletion.
  const context: E2eeContext = {
    cryptoProtocol: 1, suite: E2EE_SUITE, ownerId: library.ownerId, scopeId: 'template:' + lineage.templateId,
    domain: 'shared-project', objectId: protectedTemplateObjectId(lineage.templateId,eventId),
    schemaVersion: 1, dataGeneration: migration.generation, writerProtocol: 9,
    cryptoEpoch: 1, securityEpoch: library.securityEpoch, revision: 1, keyId: crypto.randomUUID(),
    deviceId, operationId: crypto.randomUUID(),
  };
  return{lineage,context,libraryDirectory:library,sourceDirectories,signingKey,requireCurrent};
}

async function prepareMigrationPayload(protectedRecord:Awaited<ReturnType<typeof sealProtectedTemplateRecord>>,
  {migration,lineage,binding,sourceDirectories}:LegacyTemplateSource,eventId:string|null){
  const {requireCurrent,library}=binding;
  const rosterHash=await protectedTemplateRosterFingerprint(lineage.templateId,library,sourceDirectories);
  const slot=canonicalE2eeValue({format:'genesis-template-migration-publication-v1',scopeId:migration.scopeId,
    migrationId:migration.migrationId,generation:migration.generation,sourceHash:migration.sourceHash,
    templateId:lineage.templateId,eventId,rosterHash});
  const objectId=TEMPLATE_MIGRATION_PUBLICATION_PREFIX+encodeE2eeBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',slot)));
  requireCurrent();
  const { reference, bytes } = await encodeProtectedTemplatePayload(protectedRecord,objectId);
  try {
    requireCurrent();
    const payload:MigrationContent&{filename:string;mediaType:string}={
      domain:'shared-project',objectId:reference.objectId,bytes,filename:'',mediaType:'application/json'};
    return{reference,payload};
  } catch (error) {
    bytes.fill(0);
    throw error;
  }
}

/** Project the legacy record before the shared migration writer serializes it.
 * The lineage and source directories come from the verified migration review. */
export async function protectLegacyTemplateRow(input:LegacyTemplateSource) {
  const {row,lineage}=input;
  const seal=migrationSealInput(input);
  if(row.id!==lineage.templateId||row.space_id!==lineage.spaceId)throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  const manifest=validateSharedTemplateManifest(parseLegacyMigrationJson(row.manifest_json,
    'E2EE_PROTECTED_TEMPLATE_INVALID',5_000_000));
  const notices=parseLegacyMigrationJson(row.source_notices_json,'E2EE_PROTECTED_TEMPLATE_INVALID');
  const content=validateProtectedTemplateContent({title:row.title,manifest,notices});
  if(row.kind!==manifest.kind||row.project_count!==manifest.projects.length||row.task_count!==manifest.tasks.length)
    throw new Error('E2EE_PROTECTED_TEMPLATE_INVALID');
  const {reference,payload}=await prepareMigrationPayload(await sealProtectedTemplateRecord({...seal,content}),input,null);
  return{row:{...row,title:'',manifest_json:JSON.stringify(reference),source_notices_json:'[]'},payload};
}

export async function protectLegacyTemplateAudit(input:LegacyTemplateSource) {
  const {row,lineage}=input,eventId=row.id;
  if(typeof eventId!=='string'||row.object_id!==lineage.templateId||
     typeof row.action!=='string'||!row.action.startsWith('template.'))throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  const seal=migrationSealInput(input,eventId);
  const details=parseLegacyMigrationJson(row.details_json,'E2EE_PROTECTED_TEMPLATE_INVALID');
  const {reference,payload}=await prepareMigrationPayload(await sealProtectedTemplateAudit({...seal,eventId,details}),input,eventId);
  return{row:{...row,details_json:JSON.stringify(reference)},payload};
}
