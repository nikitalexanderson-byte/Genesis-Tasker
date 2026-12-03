import { E2EE_SUITE, type E2eeContext } from './envelope.ts';
import type { VerifiedDirectory } from './directory.ts';
import type { MigrationContent, MigrationSourceContext } from './migration.ts';
import { parseLegacyMigrationJson } from './legacy-json.ts';
import { encodeProtectedTemplatePayload, protectedTemplateObjectId, sealProtectedTemplateAudit,
  sealProtectedTemplateRecord, validateProtectedTemplateContent,
  type ProtectedTemplateLineage } from './protected-template-record.ts';
import { validateSharedTemplateManifest } from './shared-domain-values.ts';

type Row = Record<string, unknown>;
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

async function prepareMigrationPayload(protectedRecord:Awaited<ReturnType<typeof sealProtectedTemplateRecord>>,requireCurrent:()=>void){
  const { reference, bytes } = await encodeProtectedTemplatePayload(protectedRecord, 'protected-template:' + crypto.randomUUID());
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
  const {reference,payload}=await prepareMigrationPayload(await sealProtectedTemplateRecord({...seal,content}),seal.requireCurrent);
  return{row:{...row,title:'',manifest_json:JSON.stringify(reference),source_notices_json:'[]'},payload};
}

export async function protectLegacyTemplateAudit(input:LegacyTemplateSource) {
  const {row,lineage}=input,eventId=row.id;
  if(typeof eventId!=='string'||row.object_id!==lineage.templateId||
     typeof row.action!=='string'||!row.action.startsWith('template.'))throw new Error('E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH');
  const seal=migrationSealInput(input,eventId);
  const details=parseLegacyMigrationJson(row.details_json,'E2EE_PROTECTED_TEMPLATE_INVALID');
  const {reference,payload}=await prepareMigrationPayload(await sealProtectedTemplateAudit({...seal,eventId,details}),seal.requireCurrent);
  return{row:{...row,details_json:JSON.stringify(reference)},payload};
}
