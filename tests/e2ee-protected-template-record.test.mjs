import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { E2EE_SUITE, importE2eeRoot, openE2eeEnvelope } from '../app/e2ee/envelope.ts';
import { sealE2eeFile } from '../app/e2ee/files.ts';
import { freshSecret, generateDeviceKeys, openRoot, publicDeviceKeys, sealRoot } from '../app/e2ee/keys.ts';
import { decodeProtectedTemplatePayload, encodeProtectedTemplatePayload, openProtectedTemplateAudit,
  openProtectedTemplateRecord, prepareProtectedTemplateRekeyFile, protectedTemplateRosterFingerprint, rekeyProtectedTemplateRecord, sealProtectedTemplateAudit,
  sealProtectedTemplateRecord, verifyProjectedTemplateRecipients, verifyProtectedTemplateRekey, verifyProtectedTemplateRekeyFiles } from '../app/e2ee/protected-template-record.ts';
import { sharedPublicTemplateStarters } from '../app/e2ee/shared-template-catalog.ts';
import { membershipTemplateOwnerReviewFingerprint, prepareMembershipTemplateOwnerReview } from '../app/e2ee/membership-atomic-review.ts';
import { validateMembershipAtomicPage } from '../app/e2ee/membership-atomic-contract.ts';

const noPreparedUpdates=()=>{throw new Error('Unexpected prepared product update');};

test('template owner approval binds the same uploaded file as Android', async () => {
  const {review,originals,proofs,products,uploads,expected}=JSON.parse(readFileSync(
    new URL('./fixtures/e2ee/template-owner-review-v1.json',import.meta.url),'utf8'));
  const prepared=await prepareMembershipTemplateOwnerReview(review,originals,proofs,products,uploads,noPreparedUpdates);
  assert.equal(prepared.fingerprint,expected);
  assert.deepEqual(prepared.pages,[{kind:'template-replacements',items:[{proof:proofs[0],upload:uploads[0],operation:null}]}]);
  const changed=structuredClone(prepared.pages[0]);
  changed.items[0].upload.objectId='protected-template:another-upload';
  assert.throws(()=>validateMembershipAtomicPage(changed),/E2EE_MEMBERSHIP_ATOMIC_INVALID/);
});

const lineage = { templateId: 'old-template', projectId: 'library', spaceId: 'space',
  sourceProjectIds: ['source-a', 'source-b'] };
const context = revision => ({
  cryptoProtocol: 1, suite: E2EE_SUITE, ownerId: 'owner', scopeId: 'template:old-template',
  domain: 'shared-project', objectId: 'template:old-template', schemaVersion: 1,
  dataGeneration: 1, writerProtocol: 9, cryptoEpoch: revision, securityEpoch: 1, revision,
  keyId: 'template-key-' + revision, deviceId: 'owner-device', operationId: 'template-revision-' + revision,
});
const recipientContext = (revision, recipientId) => ({
  ownerId: 'owner', scopeId: 'template:old-template', cryptoEpoch: revision, keyId: 'template-key-' + revision, recipientId,
});
const content = () => ({
  title: 'Private synthetic template title',
  manifest: structuredClone(sharedPublicTemplateStarters('en')[1].manifest),
  notices: [{ code: 'SYNTHETIC_NOTICE' }],
});

async function fixture() {
  const signer = await generateDeviceKeys();
  const approved = await generateDeviceKeys();
  const libraryOnly = await generateDeviceKeys();
  const removed = await generateDeviceKeys();
  const listed = async (deviceId, device) => ({ deviceId, userId: 'user-' + deviceId,
    revoked: false, ...await publicDeviceKeys(device) });
  const ownerEntry = await listed('owner-device', signer);
  const eligible = [ownerEntry, await listed('removed-device', removed), await listed('approved-device', approved)];
  const extra = await listed('library-only', libraryOnly);
  const directory = (resourceId, entries) => ({ kind: 'project', scopeId: 'project:' + resourceId, resourceId,
    ownerId: resourceId === 'library' ? 'owner' : 'different-owner:' + resourceId,
    devices: new Map(entries.map(entry => [entry.deviceId, entry])) });
  const libraryDirectory = directory('library', [...eligible, extra]);
  const sourceDirectories = [directory('source-a', [...eligible, extra]), directory('source-b', eligible)];
  const requireCurrent = () => {};
  const seal = (revision, body = content(), sources = sourceDirectories) =>
    sealProtectedTemplateRecord({ lineage, context: context(revision), content: body,
      libraryDirectory, sourceDirectories: sources, signingKey: signer.signing.privateKey, requireCurrent });
  const open = (record, revision, overrides = {}) =>
    openProtectedTemplateRecord({ lineage, context: context(revision), record, deviceId: 'approved-device',
      receivingKey: approved.receiving.privateKey, signer: signer.signing.publicKey, requireCurrent, ...overrides });
  const rotate = (record, next = context(2)) => rekeyProtectedTemplateRecord({
    lineage, context: context(1), record, deviceId: 'owner-device', receivingKey: signer.receiving.privateKey,
    signer: signer.signing.publicKey, requireCurrent,
  }, { lineage, context: next, libraryDirectory, sourceDirectories, signingKey: signer.signing.privateKey, requireCurrent });
  const review = (previous, next) => {
    const access={lineage,deviceId:'owner-device',receivingKey:signer.receiving.privateKey,
      signer:signer.signing.publicKey,requireCurrent};
    return verifyProtectedTemplateRekey({...access,context:context(1),record:previous},
      {...access,context:context(2),record:next,libraryDirectory,sourceDirectories});
  };
  return { seal, open, rotate, review, signer, approved, libraryOnly, removed, libraryDirectory, sourceDirectories };
}

test('template data is encrypted for approved devices and keyed to the exact source projects', async () => {
  const f = await fixture();
  const original = content();
  const sealed = await f.seal(1, original);
  assert.deepEqual(sealed.capsules.map(item => item.deviceId), ['approved-device', 'owner-device', 'removed-device']);
  assert(!JSON.stringify(sealed).includes(original.title));
  assert.deepEqual(await f.open(sealed, 1), original);
  await assert.rejects(f.open(sealed, 1, { deviceId: 'library-only', receivingKey: f.libraryOnly.receiving.privateKey }),
    /E2EE_TEMPLATE_KEY_UNAVAILABLE/);
  await assert.rejects(f.open(sealed, 1, { receivingKey: f.libraryOnly.receiving.privateKey }), /E2EE_CORRUPT_ROOT/);
  await assert.rejects(f.open(sealed, 1, { lineage: { ...lineage, sourceProjectIds: ['source-a'] } }),
    /E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH/);
  const capsule = sealed.capsules.find(item => item.deviceId === 'removed-device').capsule;
  const previous = await openRoot(capsule, f.removed.receiving.privateKey, recipientContext(1, 'removed-device'));
  await assert.rejects(f.seal(2, original, f.sourceDirectories.slice(0, 1)), /E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH/);
  const source = f.sourceDirectories[1].devices;
  source.set('removed-device', { ...source.get('removed-device'), revoked: true });
  await assert.rejects(f.rotate(sealed, context(3)), /E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH/);
  await assert.rejects(f.rotate(sealed, { ...context(2), schemaVersion: 2 }), /E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH/);
  await assert.rejects(f.rotate(sealed, { ...context(2), keyId: context(1).keyId }), /E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH/);
  const replacement = await f.rotate(sealed);
  await f.review(sealed,replacement);
  await assert.rejects(f.open(replacement, 2, { deviceId: 'removed-device', receivingKey: f.removed.receiving.privateKey }),
    /E2EE_TEMPLATE_KEY_UNAVAILABLE/);
  await assert.rejects(openE2eeEnvelope(previous, f.signer.signing.publicKey, context(2), replacement.manifest), /E2EE_CORRUPT_ENVELOPE/);
  assert.deepEqual(await f.open(replacement, 2), original);
  const changed=await f.seal(2,{...original,title:'Changed during review'});
  await assert.rejects(f.review(sealed,changed),/E2EE_TEMPLATE_REKEY_CONTENT_CHANGED/);
  await assert.rejects(f.review(sealed,{...replacement,capsules:[...replacement.capsules,{deviceId:'removed-device',capsule}]}),
    /E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED/);
});
test('a library owner verifies the projected intersection against every pinned source',async()=>{
  const {libraryDirectory,sourceDirectories}=await fixture(),templateId=lineage.templateId;
  const prior=await protectedTemplateRosterFingerprint(templateId,libraryDirectory,sourceDirectories);
  const projected=structuredClone(sourceDirectories);
  const devices=projected[1].devices;
  devices.set('removed-device',{...devices.get('removed-device'),revoked:true});
  const next=await protectedTemplateRosterFingerprint(templateId,libraryDirectory,projected);
  await verifyProjectedTemplateRecipients(templateId,libraryDirectory,sourceDirectories,prior,next,['approved-device','owner-device']);
  for(const ids of [['approved-device'],['approved-device','library-only','owner-device'],['approved-device','owner-device','removed-device']]){
    await assert.rejects(verifyProjectedTemplateRecipients(templateId,libraryDirectory,sourceDirectories,prior,next,ids),
      /E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
  }
});

test('template audit rekey preserves the event and notes for the remaining recipient devices', async () => {
  const { signer, libraryDirectory, sourceDirectories, removed, approved } = await fixture();
  const eventId = 'event-1';
  const details = { objectTitle: 'Synthetic audit title', changes: [{ name: 'status', value: 'ready' }] };
  const eventContext = revision => ({ ...context(revision), objectId: 'template-audit:' + eventId });
  const signing = { lineage, libraryDirectory, sourceDirectories, signingKey: signer.signing.privateKey,
    requireCurrent: () => {} };
  const reader = { lineage, deviceId: 'owner-device', receivingKey: signer.receiving.privateKey,
    signer: signer.signing.publicKey, requireCurrent: signing.requireCurrent };
  const original = await sealProtectedTemplateAudit({ ...signing, context: eventContext(1), eventId, details });
  const previous = { ...reader, context: eventContext(1), record: original };
  const directory = sourceDirectories[1].devices;
  directory.set('removed-device', { ...directory.get('removed-device'), revoked: true });

  const successor = { ...signing, context: eventContext(2) };
  const replacement = await rekeyProtectedTemplateRecord(previous, successor, eventId);
  const { reference, bytes } = await encodeProtectedTemplatePayload(replacement, 'protected-template:audit-successor');
  assert.equal(reference.format, 'genesis-protected-shared-template-ref-v2');
  assert.equal(reference.revision, 2);
  const file = { bytes, filename: '', mediaType: 'application/json', revision: 1 };
  assert.equal(JSON.stringify(await decodeProtectedTemplatePayload(reference, file)), JSON.stringify(replacement));
  const receivedBytes = file.bytes.slice();
  const captured = decodeProtectedTemplatePayload(reference, { ...file, bytes: receivedBytes });
  receivedBytes.fill(0);
  assert.equal(JSON.stringify(await captured), JSON.stringify(replacement));
  await assert.rejects(decodeProtectedTemplatePayload({ ...reference, revision: 3 }, file), /E2EE_PROTECTED_TEMPLATE_INVALID/);
  const { revision, ...oldReference } = reference;
  assert.equal(revision, 2);
  await assert.rejects(decodeProtectedTemplatePayload({
    ...oldReference, format: 'genesis-protected-shared-template-ref-v1',
  }, file), /E2EE_PROTECTED_TEMPLATE_INVALID/);
  const review = { ...successor, ...reader, record: replacement };
  const fingerprint = await verifyProtectedTemplateRekey(previous, review, eventId);
  const devices = ['approved-device', 'owner-device'].map(id => {
    const { deviceId, userId, signingKey, receivingKey } = libraryDirectory.devices.get(id);
    return { deviceId, userId, signingKey, receivingKey };
  });
  const php = process.env.GENESIS_QA_PHP ?? 'php';
  const serverRoot = fileURLToPath(new URL('../server/src/', import.meta.url));
  const serverHash = execFileSync(php, ['-r', `
    require $argv[1].'/e2ee-store.php';
    require $argv[1].'/e2ee-template-membership.php';
    $values=json_decode(stream_get_contents(STDIN),true,512,JSON_THROW_ON_ERROR);
    echo genesisE2eeTemplateRosterFingerprint($values['templateId'],$values['scopeId'],$values['devices']);
  `, serverRoot], {
    input: JSON.stringify({ templateId: lineage.templateId, scopeId: libraryDirectory.scopeId, devices }),
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(fingerprint, serverHash);
  const prior=await encodeProtectedTemplatePayload(original,'protected-template:audit-original');
  const priorInput={...previous,reference:prior.reference,file:{...file,bytes:prior.bytes}};
  const nextInput={...review,reference,file};
  try{
    const prepared=await prepareProtectedTemplateRekeyFile(priorInput,successor,serverHash,eventId);
    try{
      assert.equal(prepared.reference.revision,2);
      assert.notEqual(prepared.reference.sha256,reference.sha256);
      const preparedProof=await verifyProtectedTemplateRekeyFiles(priorInput,{...nextInput,reference:prepared.reference,
        file:{...file,bytes:prepared.bytes}},serverHash,eventId);
      assert.equal(preparedProof.previous.sha256,prior.reference.sha256);
      assert.equal(preparedProof.successor.sha256,prepared.reference.sha256);
    }finally{prepared.bytes.fill(0);}
    const proof=await verifyProtectedTemplateRekeyFiles(priorInput,nextInput,serverHash,eventId);
    assert.deepEqual(proof.previous,{objectId:prior.reference.objectId,revision:1,size:prior.reference.size,sha256:prior.reference.sha256});
    assert.deepEqual(proof.successor,{objectId:reference.objectId,revision:2,size:reference.size,sha256:reference.sha256});
    assert.equal(proof.eventId,eventId);
    assert.equal(proof.rosterHash,serverHash);
    const {fingerprint:proofFingerprint,...binding}=proof;
    const phpFingerprint=execFileSync(php,['-r',`
      require $argv[1].'/e2ee-commands.php';
      $body=json_decode(stream_get_contents(STDIN),true,64,JSON_THROW_ON_ERROR);
      echo rtrim(strtr(base64_encode(hash('sha256',genesisE2eeCanonical($body),true)),'+/','-_'),'=');
    `,serverRoot],{input:JSON.stringify(binding),encoding:'utf8',timeout:10_000});
    assert.equal(proofFingerprint,phpFingerprint);
    const planHash='A'.repeat(43),libraryScopeId=libraryDirectory.scopeId;
    const plan={templateId:lineage.templateId,libraryScopeId,revision:1,payloadHash:planHash,priorRosterHash:planHash,
      nextRosterHash:serverHash,directories:[libraryDirectory,...sourceDirectories].map(directory=>({
        projectId:directory.resourceId,scopeId:directory.scopeId,ownerId:directory.ownerId,generation:1,directoryRevision:1,checkpointHash:planHash,
      })),auditEventIds:[eventId]};
    const membership={intentId:'template-membership',planHash,rosterChangesHash:planHash,templatePlans:[plan]};
    const originals={templateRecords:[{templateId:plan.templateId,libraryScopeId,revision:1,payloadHash:planHash,reference:null}],
      auditRecords:[{templateId:plan.templateId,libraryScopeId,eventId,reference:prior.reference}]};
    const upload={scopeId:libraryScopeId,objectId:reference.objectId,revision:1,payloadHash:planHash};
    const ownerReviewHash=await membershipTemplateOwnerReviewFingerprint(membership,originals,[proof],[],[upload],noPreparedUpdates);
    assert.notEqual(ownerReviewHash,await membershipTemplateOwnerReviewFingerprint({...membership,intentId:'another-intent'},originals,[proof],[],[upload],noPreparedUpdates));
    assert.notEqual(ownerReviewHash,await membershipTemplateOwnerReviewFingerprint(membership,originals,[proof],[],[{...upload,payloadHash:reference.sha256}],noPreparedUpdates));
    await assert.rejects(membershipTemplateOwnerReviewFingerprint(membership,originals,[],[],[upload],noPreparedUpdates),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
    await assert.rejects(membershipTemplateOwnerReviewFingerprint(membership,originals,[proof],[],[],noPreparedUpdates),/E2EE_MEMBERSHIP_REVIEW_MISMATCH/);
    assert.deepEqual(await verifyProtectedTemplateRekeyFiles(priorInput,nextInput,serverHash,eventId),proof);
    await assert.rejects(verifyProtectedTemplateRekeyFiles(priorInput,{...nextInput,file:{...file,bytes:prior.bytes}},serverHash,eventId),
      /E2EE_PROTECTED_TEMPLATE_INVALID/);
    await assert.rejects(verifyProtectedTemplateRekeyFiles(priorInput,nextInput,'A'.repeat(43),eventId),
      /E2EE_TEMPLATE_REKEY_RECIPIENTS_CHANGED/);
  }finally{prior.bytes.fill(0);}
  assert.deepEqual(await openProtectedTemplateAudit({ ...review, eventId,
    deviceId: 'approved-device', receivingKey: approved.receiving.privateKey }), details);
  await assert.rejects(openProtectedTemplateAudit({ ...review, eventId,
    deviceId: 'removed-device', receivingKey: removed.receiving.privateKey }), /E2EE_TEMPLATE_KEY_UNAVAILABLE/);
  await assert.rejects(verifyProtectedTemplateRekey(previous, review, 'event-2'), /E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH/);
  await assert.rejects(rekeyProtectedTemplateRecord(previous, successor), /E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH/);
  const changed = await sealProtectedTemplateAudit({
    ...successor, eventId, details: { ...details, objectTitle: 'Changed audit title' },
  });
  await assert.rejects(verifyProtectedTemplateRekey(previous, { ...review, record: changed }, eventId),
    /E2EE_TEMPLATE_REKEY_CONTENT_CHANGED/);
});

test('legacy-sized template content survives chunking and refuses incomplete and extra parts', async () => {
  const f = await fixture();
  const original = content();
  const sample = original.manifest.tasks[0];
  original.manifest.tasks = Array.from({ length: 49 }, (_, index) => ({
    ...structuredClone(sample), key: 'synthetic-task-' + index, parentKey: null, dependsOnKeys: [], checklists: [],
    description: 'x'.repeat(100000),
  }));
  assert(Buffer.byteLength(JSON.stringify(original.manifest)) > 4 * 1024 * 1024);
  assert(Buffer.byteLength(JSON.stringify(original.manifest)) <= 5_000_000);
  const sealed = await f.seal(1, original);
  assert(sealed.chunks.length > 10);
  const { reference, bytes } = await encodeProtectedTemplatePayload(sealed, 'protected-template:fixture');
  assert(bytes.length > 4 * 1024 * 1024);
  assert(Buffer.byteLength(JSON.stringify(reference)) < 256);
  const file = { bytes, filename: '', mediaType: 'application/json', revision: 1 };
  assert.deepEqual(await f.open(await decodeProtectedTemplatePayload(reference, file), 1), original);
  await assert.rejects(decodeProtectedTemplatePayload(reference, { ...file, revision: 2 }), /E2EE_PROTECTED_TEMPLATE_INVALID/);
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(decodeProtectedTemplatePayload(reference, file), /E2EE_PROTECTED_TEMPLATE_INVALID/);
  await assert.rejects(f.open({ ...sealed, chunks: sealed.chunks.slice(1) }, 1), /E2EE_CORRUPT_FILE/);
  await assert.rejects(f.open({ ...sealed, chunks: [...sealed.chunks, sealed.chunks[0]] }, 1), /E2EE_PROTECTED_TEMPLATE_INVALID/);
});

test('a source device identifier alone does not grant a template capsule', async () => {
  const f = await fixture();
  const source = f.sourceDirectories[1].devices;
  const approved = source.get('approved-device');
  source.set('approved-device', { ...approved, userId: 'other-principal' });
  let sealed = await f.seal(1);
  assert(!sealed.capsules.some(row => row.deviceId === 'approved-device'));
  await assert.rejects(f.open(sealed, 1), /E2EE_TEMPLATE_KEY_UNAVAILABLE/);
  source.set('approved-device', { ...approved, receivingKey: (await publicDeviceKeys(f.libraryOnly)).receivingKey });
  sealed = await f.seal(1);
  assert(!sealed.capsules.some(row => row.deviceId === 'approved-device'));
  await assert.rejects(f.open(sealed, 1), /E2EE_TEMPLATE_KEY_UNAVAILABLE/);
});

test('owner review refuses a successor that only changes the key identifier', async () => {
  const f = await fixture();
  const secret = freshSecret();
  const bytes = new TextEncoder().encode(JSON.stringify({lineage,content:content()}));
  try {
    const root = await importE2eeRoot(secret);
    async function record(revision) {
      const {manifest,chunks} = await sealE2eeFile(root,f.signer.signing.privateKey,context(revision),bytes,
        {filename:'',mediaType:'application/json'});
      const capsules=[];
      for (const id of ['approved-device','owner-device','removed-device']) {
        const key=f.libraryDirectory.devices.get(id).receivingKey;
        capsules.push({deviceId:id,capsule:await sealRoot(secret,key,recipientContext(revision,id))});
      }
      return {format:'genesis-protected-shared-template-v1',lineage,manifest,chunks,capsules};
    }
    const previous=await record(1),successor=await record(2);
    await assert.rejects(f.review(previous,successor),/E2EE_TEMPLATE_REKEY_KEY_REUSED/);
  } finally {
    secret.fill(0);
    bytes.fill(0);
  }
});

test('a predecessor becoming unavailable during asynchronous rekey discards the replacement', async () => {
  const { seal, signer, libraryDirectory, sourceDirectories } = await fixture();
  const record = await seal(1);
  let current = true;
  let successorChecks = 0;
  await assert.rejects(rekeyProtectedTemplateRecord({
    lineage, context: context(1), record, deviceId: 'owner-device',
    receivingKey: signer.receiving.privateKey, signer: signer.signing.publicKey,
    requireCurrent: () => { if (!current) throw new Error('E2EE_SESSION_CHANGED'); },
  }, {
    lineage, context: context(2), libraryDirectory, sourceDirectories, signingKey: signer.signing.privateKey,
    requireCurrent: () => { if (++successorChecks === 4) current = false; },
  }), /E2EE_SESSION_CHANGED/);
});
