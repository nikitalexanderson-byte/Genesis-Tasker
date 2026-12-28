package ru.genesis.calendar.security

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import kotlinx.coroutines.runBlocking
import ru.genesis.calendar.auth.nativeTemplateMigrationPlanProvider
import java.io.File
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.Signature
import java.util.UUID

class E2eeScopeClientTest {
    private fun templateOwnerReviewVector(version:Int=1): JSONObject {
        val vector=generateSequence(File(requireNotNull(System.getProperty("user.dir")))){it.parentFile}
            .map{File(it,"tests/fixtures/e2ee/template-owner-review-v$version.json")}.first{it.isFile}
        return JSONObject(vector.readText())
    }

    @Test
    fun templateBodyFingerprintMatchesWebForRealColumnNamesAndText() {
        val vector=templateOwnerReviewVector().getJSONObject("bodyFingerprint")
        val body=vector.getJSONObject("body")
        val record=body.getJSONObject("record")
        val expected=vector.getString("expected")
        assertEquals(expected,E2eeMembershipAtomicReview.templateBodyFingerprint(body))
        record.put("manifest_json","{\"successor\":2}")
        assertEquals(expected,E2eeMembershipAtomicReview.templateBodyFingerprint(body))
        record.put("project_count",1)
        assertNotEquals(expected,E2eeMembershipAtomicReview.templateBodyFingerprint(body))
        record.put("title","\ud800")
        reject("E2EE_MEMBERSHIP_REVIEW_MISMATCH"){E2eeMembershipAtomicReview.templateBodyFingerprint(body)}
    }

    @Test
    fun templateOwnerApprovalBindsTheSameUploadedFileAsWeb() {
        val data=templateOwnerReviewVector()
        val prepared=E2eeMembershipAtomicReview.prepareTemplateOwnerReview(data.getJSONObject("review"),
            data.getJSONObject("originals"),data.getJSONArray("proofs"),data.getJSONArray("products"),data.getJSONArray("uploads")){
            error("Unexpected prepared product update")
        }
        assertEquals(data.getString("expected"),prepared.fingerprint)
        val page=prepared.pages.getJSONObject(0)
        assertEquals("template-replacements",page.get("kind"))
        val item=page.getJSONArray("items").getJSONObject(0)
        assertTrue(E2eeProductJson.same(data.getJSONArray("proofs").getJSONObject(0),item.getJSONObject("proof")))
        assertTrue(E2eeProductJson.same(data.getJSONArray("uploads").getJSONObject(0),item.getJSONObject("upload")))
        assertTrue(item.isNull("operation"))
        item.getJSONObject("upload").put("objectId","protected-template:another-upload")
        reject("E2EE_MEMBERSHIP_ATOMIC_INVALID"){E2eeMembershipAtomicContract.page(page)}
    }

    @Test
    fun eachLibraryBindsItsOwnVerifiedPartToTheGroupedReview() {
        val data=templateOwnerReviewVector(2)
        val review=data.getJSONObject("review")
        val originals=data.getJSONObject("originals")
        val templates=review.getJSONArray("templatePlans")
        val full=E2eeMembershipAtomicReview.prepareTemplateOwnerReview(review,originals,data.getJSONArray("proofs"),
            data.getJSONArray("products"),data.getJSONArray("uploads")){error("Unexpected prepared product update")}
        val groupVector=data.getJSONArray("groups")
        val groups=(0 until groupVector.length()).map(groupVector::getString)
        assertEquals(groups,full.groups)
        assertEquals(data.getString("expected"),full.bindGroups(review,templates).fingerprint)
        for(index in 0 until templates.length()){
            val template=templates.getJSONObject(index)
            val one=JSONArray().put(template)
            val local=JSONObject(review.toString()).put("templatePlans",one)
            val part=JSONObject().put("templateRecords",JSONArray().put(originals.getJSONArray("templateRecords").getJSONObject(index)))
                .put("auditRecords",JSONArray().put(originals.getJSONArray("auditRecords").getJSONObject(index)))
            val held=E2eeMembershipAtomicReview.prepareTemplateOwnerReview(local,part,JSONArray().put(data.getJSONArray("proofs").getJSONObject(index)),
                JSONArray(),JSONArray().put(data.getJSONArray("uploads").getJSONObject(index))){error("Unexpected prepared product update")}
            val scopeId=template.getString("libraryScopeId")
            val delegated=held.bindGroups(local,one,scopeId to groups)
            assertEquals(full.bindGroups(review,templates).fingerprint,delegated.fingerprint)
            reject("E2EE_MEMBERSHIP_REVIEW_MISMATCH"){held.bindGroups(local,one,"project:source" to groups)}
            reject("E2EE_MEMBERSHIP_REVIEW_MISMATCH"){
                E2eeMembershipAtomicReview.combineTemplateScopeApprovals(local,delegated,JSONArray(),emptyMap()){}
            }
        }
    }

    @Test
    fun templateApprovalsRequireTheVerifiedSignaturesOfBothOwners() {
        val data=templateOwnerReviewVector()
        val review=data.getJSONObject("review")
        val prepared=E2eeMembershipAtomicReview.prepareTemplateOwnerReview(review,data.getJSONObject("originals"),
            data.getJSONArray("proofs"),data.getJSONArray("products"),data.getJSONArray("uploads")){error("Unexpected prepared product update")}
        val anchors=review.getJSONArray("templatePlans").getJSONObject(0).getJSONArray("directories")
        val directories=mutableMapOf<String,E2eeDirectory.Verified>()
        val files=(0 until anchors.length()).map{index->
            val anchor=anchors.getJSONObject(index)
            val scope=anchor.getString("scopeId")
            val owner=anchor.getString("ownerId")
            val revision=anchor.getLong("directoryRevision")
            val checkpoint=anchor.getString("checkpointHash")
            val deviceId="$owner-device"
            val keys=E2eeKeys.generateDeviceKeys()
            val public=E2eeKeys.publicKeys(keys)
            val device=E2eeDirectory.Device(deviceId,owner,"owner",public.getString("signingKey"),public.getString("receivingKey"),false,JSONObject())
            directories[scope]=E2eeDirectory.Verified(owner,scope,anchor.getString("projectId"),"project",1,1,"fixture-root",1,
                "active",E2eeDirectory.Checkpoint(revision,checkpoint),JSONObject(),JSONObject(),mutableMapOf(deviceId to device))
            fun sign(action:String,payload:JSONObject)=E2eeCommands.sign(JSONObject().put("protocol",1).put("scopeId",scope)
                .put("ownerId",owner).put("deviceId",deviceId).put("action",action).put("expectedRevision",revision)
                .put("checkpointHash",checkpoint).put("securityEpoch",1).put("operationId",action).put("payload",payload),keys.signing.private)
            fun binding()=JSONObject().put("intentId",review.get("intentId")).put("planHash",review.get("planHash"))
                .put("reviewFingerprint",prepared.fingerprint)
            val publications=JSONArray()
            val item=prepared.pages.getJSONObject(0).getJSONArray("items").getJSONObject(0)
            if(item.getJSONObject("upload").get("scopeId")==scope){
                val hash=E2eeMembershipAtomicContract.digest(JSONObject().put("proof",item.get("proof")).put("upload",item.get("upload")))
                publications.put(sign("membership-template-publication",binding().put("replacementHash",hash).put("operation",item.get("operation"))))
            }
            binding().put("format","genesis-membership-template-owner-approval-v1").put("scopeId",scope).put("publications",publications)
                .put("consent",sign("membership-template-owner-consent",binding().put("rosterChangesHash",review.get("rosterChangesHash"))))
        }
        val (library,source)=files
        fun combine(vararg input:JSONObject)=E2eeMembershipAtomicReview.combineTemplateScopeApprovals(review,prepared,JSONArray(input.toList()),directories){}
        val replacedPlan=JSONObject(review.toString())
        val templatePlan=replacedPlan.getJSONArray("templatePlans").getJSONObject(0)
        templatePlan.put("revision",templatePlan.getLong("revision")+1)
        reject("E2EE_MEMBERSHIP_REVIEW_MISMATCH"){
            E2eeMembershipAtomicReview.combineTemplateScopeApprovals(replacedPlan,prepared,JSONArray(),directories){}
        }
        val partial=combine(library,library)
        assertEquals(1,partial.getJSONArray("acceptedApprovals").length())
        assertEquals(2,partial.getInt("requiredScopeCount"))
        assertTrue(partial.isNull("pages"))
        val pages=combine(source,library).getJSONArray("pages")
        assertEquals("template-consents",pages.getJSONObject(0).get("kind"))
        assertEquals("template-replacements",pages.getJSONObject(1).get("kind"))
        val published=pages.getJSONObject(1).getJSONArray("items").getJSONObject(0).getJSONObject("publication")
        assertEquals(library.getJSONArray("publications").getJSONObject(0).get("signature"),published.get("signature"))
        val incomplete=JSONObject(library.toString()).put("publications",JSONArray())
        reject("E2EE_MEMBERSHIP_REVIEW_MISMATCH"){combine(source,incomplete)}
        val storage=Memory()
        val device=Device("review-initiator",storage)
        val preparation=E2eeMembershipAtomicContract.digest("preparation-accepted")
        val intent=review.getString("intentId")
        val plan=review.getString("planHash")
        fun approvalSlot(local:Device,file:JSONObject,fingerprint:String=prepared.fingerprint)=
            E2eeMembershipTemplateImportSlot(local,E2eeMembershipTemplateImportSlot.Binding(
                intent,plan,preparation,"approval",file.getString("scopeId"),fingerprint),local::requireOpen)
        val template=review.getJSONArray("templatePlans").getJSONObject(0)
        val templateId=template.getString("templateId")
        val request=JSONObject().put("intentId",intent).put("planHash",plan).put("templateId",templateId)
            .put("libraryOwner",JSONObject().put("ownerId","owner-library").put("scopeId",template.get("libraryScopeId")))
        val proof=data.getJSONArray("proofs").getJSONObject(0)
        val input=JSONObject().put("format","genesis-membership-library-successors-v1").put("request",request)
            .put("files",JSONArray().put(JSONObject().put("proof",proof).put("upload",data.getJSONArray("uploads").getJSONObject(0))
                .put("reference",JSONObject(proof.getJSONObject("successor").toString()).put("format","genesis-protected-shared-template-ref-v2"))))
            .put("products",JSONArray())
        fun contributionSlot(local:Device)=E2eeMembershipTemplateImportSlot(local,E2eeMembershipTemplateImportSlot.Binding(
            intent,plan,preparation,"contribution",templateId,null),local::requireOpen)
        contributionSlot(device).retainVerified(input)
        // Simulate another writer completing the same CAS immediately before this commit.
        storage.beforeCommit={
            storage.beforeCommit=null
            approvalSlot(device,library).retainVerified(library)
        }
        approvalSlot(device,library).retainVerified(library)
        approvalSlot(device,source).retainVerified(source)
        reject("E2EE_LOCAL_CONFLICT"){approvalSlot(device,library).retainVerified(incomplete)}
        val cold=device.reopen()
        try {
            assertTrue(E2eeProductJson.same(input,requireNotNull(contributionSlot(cold).read())))
            val restored=files.map{requireNotNull(approvalSlot(cold,it).read())}
            assertTrue(E2eeProductJson.same(pages,combine(*restored.toTypedArray()).getJSONArray("pages")))
            assertNull(approvalSlot(cold,library,E2eeMembershipAtomicContract.digest("another-review")).read())
            assertEquals(3,cold.vault.listLocal("draft",E2eeMembershipTemplateImportSlot.PREFIX).size)
            assertEquals(3,cold.vault.listLocal("draft","device-doc:").size)
            assertTrue(cold.vault.listContentArchiveDocuments().isEmpty())
        } finally { cold.vault.lock() }
    }

    private class Memory : E2eeRecordStorage {
        var rows = mutableMapOf<String, E2eeLocalRecord>()
        var full = false
        var beforeCommit: ((List<E2eeStorageChange>) -> Unit)? = null
        var beforeGet: ((String) -> Unit)? = null
        override fun get(key: String): E2eeLocalRecord? { beforeGet?.invoke(key); return rows[key] }
        override fun list(prefix: String) = rows.keys.filter { it.startsWith(prefix) }
        override fun commit(changes: List<E2eeStorageChange>, requireOpen: () -> Unit) {
            requireOpen(); check(!full) { "SYNTHETIC_DISK_FULL" }
            beforeCommit?.invoke(changes)
            for (change in changes) check(rows[change.key]?.serial == change.expected) { "E2EE_LOCAL_CONFLICT" }
            val next = rows.toMutableMap()
            for (change in changes) if (change.value == null) next.remove(change.key) else next[change.key] = change.value
            requireOpen(); rows = next
        }
    }
    private class Device(override val ownerId: String, private val storage: Memory,
        private val privateKeys: E2eeKeys.DeviceKeys = E2eeKeys.generateDeviceKeys(), override val deviceId: String = "device-one",
        private val localRoot: javax.crypto.SecretKey = E2eeEnvelope.importRoot(E2eeKeys.freshSecret())) : E2eeScopeDevice {
        override val vault = UnlockedE2eeVault(storage, UnlockedE2eeVault.Scope(ownerId, "device:$deviceId", deviceId, 1, 1, 1, "local-one",
            privateKeys.signing.private, mapOf("local-one" to localRoot)) { if (it == deviceId) privateKeys.signing.public else null })
        override fun requireOpen() { vault.requireOpen() }
        override fun keys(): E2eeKeys.DeviceKeys { requireOpen(); return privateKeys }
        var durable = true
        override fun ensureDurableKeys() { requireOpen(); check(durable) { "E2EE_DEVICE_KEY_UNAVAILABLE" } }
        override fun rememberDirectory(scopeId: String, pin: JSONObject, events: JSONArray, scopeOwner: String,
            onVerified: ((E2eeDirectory.Verified) -> Unit)?): E2eeDirectory.Verified {
            val old = vault.read("key-check", "directory")
            try {
                val previous = old?.let { JSONObject(it.bytes.toString(Charsets.UTF_8)).let { saved -> E2eeDirectory.Checkpoint(saved.getLong("revision"), saved.getString("hash")) } }
                val value = E2eeDirectory.verify(scopeOwner, scopeId, pin, events, previous, onVerified)
                val bytes = JSONObject().put("revision", value.checkpoint.revision).put("hash", value.checkpoint.hash)
                    .put("ownerId",scopeOwner).put("pin",pin).put("events",events).toString().toByteArray()
                try { vault.write(listOf(UnlockedE2eeVault.Write("key-check", "directory", bytes, old?.serial))) } finally { bytes.fill(0) }
                return value
            } finally { old?.bytes?.fill(0) }
        }
        override fun savedDirectory(scopeId: String, onVerified: ((E2eeDirectory.Verified) -> Unit)?): E2eeDirectory.Verified? {
            val row = vault.read("key-check","directory") ?: return null
            try { val saved = JSONObject(row.bytes.toString(Charsets.UTF_8))
                return E2eeDirectory.verify(saved.getString("ownerId"),scopeId,saved.getJSONObject("pin"),saved.getJSONArray("events"),
                    E2eeDirectory.Checkpoint(saved.getLong("revision"),saved.getString("hash")),onVerified)
            } finally { row.bytes.fill(0) }
        }
        fun reopen(): Device { vault.lock(); return Device(ownerId, storage, privateKeys, deviceId, localRoot) }
    }
    private class Fixture(var crashAtWrite: Int = 0, val crashBeforePut: Boolean = false, val crashAfterCancel: Boolean = false,
        val kind:String="personal",val owner:String="native-owner",initialCount:Int=0) : E2eeScopeTransport {
        val scope = "$kind:$owner"; val storage = Memory()
        var device = Device(owner, storage)
        val recovery = E2eeKeys.createRecoveryKit(owner); val root = E2eeKeys.freshSecret(); val events = JSONArray()
        val objects = mutableMapOf<String, E2eeEnvelope.Envelope>(); val receipts = mutableMapOf<String, JSONObject>()
        val initial=JSONArray()
        var retired = JSONArray(); var writes = 0; var crashed = false; var beforeCrashed = false; var cancelCrashed = false
        var lastPut: JSONObject? = null
        var online = true; var network = 0
        var onCommandResult: ((JSONObject) -> Unit)? = null
        var beforeRotation: (() -> Unit)? = null
        var afterRotation: ((JSONObject) -> JSONObject)? = null
        var lastRotationPacket: JSONObject? = null
        var rotationCount = 0
        var servedEvents: JSONArray? = null
        lateinit var verified: E2eeDirectory.Verified
        init {
            val keys = E2eeKeys.publicKeys(device.keys())
            val command = JSONObject().put("protocol", 1).put("ownerId", owner).put("scopeId", scope).put("deviceId", device.deviceId)
                .put("action", "bootstrap").put("expectedRevision", 0).put("checkpointHash", "genesis").put("securityEpoch", 1).put("operationId", "bootstrap")
                .put("payload", JSONObject().put("kind", kind).put("resourceId", owner).put("keyId", "root-one").put("generation", 1)
                    .put("recoveryKit", recovery.kit).put("deviceKeys", keys)
                    .put("deviceCapsule", E2eeKeys.sealRoot(root, keys.getString("receivingKey"), E2eeKeys.RootRecipient(owner, scope, 1, "root-one", device.deviceId)))
                    .put("recoveryCapsule", E2eeKeys.sealRoot(root, recovery.kit.getJSONObject("authority").getString("receivingKey"), E2eeKeys.RootRecipient(owner, scope, 1, "root-one", "recovery"))))
            command.getJSONObject("payload").put("selfProof", E2eeCommands.sign(command, device.keys().signing.private).get("signature"))
            events.put(E2eeCommands.sign(command, recovery.keys.signing.private)); verify()
            if(initialCount>0){
                val context=E2eeEnvelope.Context.fromJson(JSONObject().put("cryptoProtocol",1).put("suite",E2eeEnvelope.SUITE)
                    .put("ownerId",owner).put("scopeId",scope).put("domain","attachment").put("objectId","initial-file")
                    .put("schemaVersion",1).put("dataGeneration",1).put("writerProtocol",9).put("cryptoEpoch",1)
                    .put("securityEpoch",1).put("revision",1).put("keyId","root-one").put("deviceId",device.deviceId).put("operationId","initial-file-op"))
                val file=E2eeFiles.seal(javax.crypto.spec.SecretKeySpec(root,"AES"),device.keys().signing.private,context,"original attachment".toByteArray(),"original.bin","application/octet-stream")
                for(envelope in file.chunks+file.manifest){
                    val view=envelope.context.toJson()
                    objects[view.getString("domain")+"\u0000"+view.getString("objectId")]=envelope
                    initial.put(JSONObject().put("domain",view.get("domain")).put("objectId",view.get("objectId")).put("revision",1).put("payloadHash",E2eeEnvelope.payloadHash(envelope)))
                }
                val paddingHash=E2eeEnvelope.encode(ByteArray(32))
                for(index in initial.length() until initialCount)initial.put(JSONObject().put("domain","workspace").put("objectId","shadow-$index").put("revision",1).put("payloadHash",paddingHash))
            }
            append("migration-commit", JSONObject().put("migrationId", "synthetic").put("fence", 1).put("generation", 1)
                .put("manifestHash", E2eeFiles.objectManifestHash(initial)).put("objectCount", initial.length()).put("verifiedCheckpoint", E2eeEnvelope.encode(E2eeKeys.freshSecret())))
        }
        fun verify() { verified = E2eeDirectory.verify(owner, scope, recovery.kit.getJSONObject("authority"), events) }
        fun append(action: String, payload: JSONObject) {
            events.put(E2eeCommands.sign(JSONObject().put("protocol", 1).put("ownerId", owner).put("scopeId", scope).put("deviceId", device.deviceId)
                .put("action", action).put("expectedRevision", verified.checkpoint.revision).put("checkpointHash", verified.checkpoint.hash)
                .put("securityEpoch", verified.securityEpoch).put("operationId", UUID.randomUUID().toString()).put("payload", payload), device.keys().signing.private))
            verify()
        }
        fun client() = E2eeScopeClient(device, owner, scope, recovery.kit.getJSONObject("authority"), this)
        fun reopen(): E2eeScopeClient { device = device.reopen(); return client() }
        private fun contentManifest() = JSONArray(objects.values.map { envelope ->
            val context = envelope.context.toJson()
            JSONObject().put("domain", context.get("domain")).put("objectId", context.get("objectId"))
                .put("revision", context.get("revision")).put("payloadHash", E2eeEnvelope.payloadHash(envelope))
        })
        fun enrollPersonalDevice(target: String) {
            val keys = E2eeKeys.generateDeviceKeys()
            val publicKeys = E2eeKeys.publicKeys(keys)
            val challenge = JSONObject(publicKeys.toString()).put("id", "revocation-challenge")
                .put("scopeId", scope).put("userId", owner).put("role", "owner")
                .put("sessionHash", "a".repeat(64)).put("nonce", "b".repeat(64))
                .put("deviceId", target).put("expiresAt", 2_000_000_000)
            val proof = E2eeDeviceAccessContract.proof(challenge)
            val signature = Signature.getInstance("SHA256withECDSA").run {
                initSign(keys.signing.private)
                update(proof)
                E2eeEnvelope.encode(E2eeEnvelope.derToP1363(sign()))
            }
            append("enroll", JSONObject().put("challenge", challenge).put("selfProof", signature)
                .put("historyCapsules", JSONArray()).put("capsule", E2eeKeys.sealRoot(root,
                    publicKeys.getString("receivingKey"), E2eeKeys.RootRecipient(owner, scope, 1, "root-one", target))))
        }
        fun rotate(membershipHash:String?=null, padding:Int=0): ByteArray {
            retired = JSONArray(objects.values.map { e -> e.context.toJson().let { JSONObject().put("domain", it.get("domain")).put("objectId", it.get("objectId"))
                .put("revision", it.get("revision")).put("payloadHash", E2eeEnvelope.payloadHash(e)) } })
            val paddingHash=E2eeEnvelope.encode(ByteArray(32))
            repeat(padding){retired.put(JSONObject().put("domain","attachment").put("objectId","padding-$it")
                .put("revision",1).put("payloadHash",paddingHash))}
            val next = E2eeKeys.freshSecret()
            val payload=JSONObject().put("revokedDeviceIds", JSONArray()).put("cryptoEpoch", 2).put("securityEpoch", 2).put("keyId", "root-two")
                .put("capsules", JSONArray().put(JSONObject().put("deviceId", device.deviceId).put("capsule", E2eeKeys.sealRoot(next,
                    E2eeKeys.publicKeys(device.keys()).getString("receivingKey"), E2eeKeys.RootRecipient(owner, scope, 2, "root-two", device.deviceId)))))
                .put("recoveryCapsule", E2eeKeys.sealRoot(next, recovery.kit.getJSONObject("authority").getString("receivingKey"), E2eeKeys.RootRecipient(owner, scope, 2, "root-two", "recovery")))
                .put("retiredManifestHash", E2eeFiles.objectManifestHash(retired)).put("retiredObjectCount", retired.length())
            if(membershipHash!=null)payload.put("membershipHash",membershipHash)
                .put("roleChanges",JSONArray().put(JSONObject().put("deviceId",device.deviceId).put("role","owner")))
            append(if(membershipHash==null)"rotate" else "rotate-membership",payload)
            return next
        }
        override fun directory(scopeId: String): JSONObject {
            network++
            check(online) { "SYNTHETIC_OFFLINE" }
            return JSONObject().put("events", JSONArray((servedEvents ?: events).toString()))
        }
        override fun command(packet: JSONObject): JSONObject {
            network++; check(online) { "SYNTHETIC_OFFLINE" }
            val command = E2eeCommands.verify(packet, device.keys().signing.public); val identity = E2eeCommands.hash(command)
            receipts[command.getString("operationId")]?.let { check(it.get("payloadHash") == identity); return it.getJSONObject("result") }
            check(command.getLong("expectedRevision") == verified.checkpoint.revision && command.get("checkpointHash") == verified.checkpoint.hash
                && command.getLong("securityEpoch") == verified.securityEpoch)
            val payload = command.getJSONObject("payload")
            if (command.getString("action") == "rotate") {
                lastRotationPacket = JSONObject(packet.toString())
                beforeRotation?.invoke()
                retired = contentManifest()
                events.put(JSONObject(packet.toString()))
                verify()
                rotationCount++
                val receipt = JSONObject().put("directoryRevision", verified.checkpoint.revision)
                    .put("checkpointHash", verified.checkpoint.hash).put("cryptoEpoch", verified.cryptoEpoch)
                    .put("securityEpoch", verified.securityEpoch).put("signInRequired", true)
                return afterRotation?.invoke(receipt) ?: receipt
            }
            if (command.getString("action") == "cancel-put") {
                val original = payload.getJSONObject("original").getJSONObject("command"); val hash = E2eeCommands.hash(original)
                val old = receipts.getOrPut(original.getString("operationId")) { JSONObject().put("payloadHash", hash).put("result", JSONObject().put("cancelled", true)) }
                check(old.get("payloadHash") == hash)
                val result = JSONObject().put("operationReceipt", old)
                receipts[command.getString("operationId")] = JSONObject().put("payloadHash", identity).put("result", result)
                if (crashAfterCancel && !cancelCrashed) { cancelCrashed = true; error("SYNTHETIC_PROCESS_DEATH") }; return result
            }
            lastPut = JSONObject(packet.toString())
            if (crashBeforePut && !beforeCrashed) { beforeCrashed = true; error("SYNTHETIC_PROCESS_DEATH") }
            val e = E2eeEnvelope.Envelope.fromJson(payload.getJSONObject("envelope")); val context = e.context.toJson()
            val key = "${context.getString("domain")}\u0000${context.getString("objectId")}"
            check((objects[key]?.context?.toJson()?.getLong("revision") ?: 0) == payload.getLong("expectedObjectRevision")) { "E2EE_OBJECT_CONFLICT" }
            val result = JSONObject().put("revision", context.get("revision")).put("generation", context.get("dataGeneration")).put("payloadHash", E2eeEnvelope.payloadHash(e))
            objects[key] = e; receipts[command.getString("operationId")] = JSONObject().put("payloadHash", identity).put("result", result); writes++
            onCommandResult?.invoke(packet)
            if (writes == crashAtWrite && !crashed) { crashed = true; error("SYNTHETIC_PROCESS_DEATH") }; return result
        }
        override fun read(packet: JSONObject): JSONObject {
            network++; check(online) { "SYNTHETIC_OFFLINE" }
            val command = E2eeCommands.verify(packet, device.keys().signing.public); check(command.get("checkpointHash") == verified.checkpoint.hash)
            val payload = command.getJSONObject("payload")
            val result = JSONObject().put("checkpointHash", command.get("checkpointHash")).put("directoryRevision", command.get("expectedRevision"))
            return when (command.getString("action")) {
                "active-heads" -> {
                    val rows = contentManifest()
                    result.put("objects", rows).put("manifestHash", E2eeFiles.objectManifestHash(rows))
                        .put("objectCount", rows.length())
                }
                "receipt" -> result.put("receipt", receipts[payload.getString("operationId")] ?: JSONObject.NULL)
                "sealed-heads" -> {
                    val rows=if(payload.getLong("cryptoEpoch")==0L) initial else retired
                    if(!payload.has("page"))result.put("objects",rows) else {
                        val start=payload.getInt("page")*256
                        result.put("objects",JSONArray().apply { for(i in start until minOf(start+256,rows.length()))put(rows.getJSONObject(i)) })
                    }
                }
                else -> result.put("envelopes", JSONArray().apply { objects["${payload.getString("domain")}\u0000${payload.getString("objectId")}"]?.let { put(it.toJson()) } })
            }
        }
        fun clearFloors() { storage.rows = storage.rows.filterValues { !it.envelope.context.toJson().getString("objectId").startsWith("floor:") }.toMutableMap() }
    }
    @Test fun signedInitialCatalogueReopensTheOriginalThroughFortyPages() {
        val fixture=Fixture(initialCount=10001)
        val client=fixture.client()
        client.refresh()
        assertEquals(10001,client.originalMigrationManifest().getInt("objectCount"))
        val reopened=fixture.reopen()
        reopened.refresh()
        assertArrayEquals("original attachment".toByteArray(),reopened.readMigrationOriginal("attachment","initial-file").bytes)
    }

    @Test fun pagedSeedAuthenticatesShortPagesAndFallsBackForAnOmittedObject() {
        val fixture = Fixture(initialCount = 10001)
        var pages = 0
        var gets = 0
        var mode = "short"
        val port = object : E2eeScopeTransport by fixture {
            override fun read(packet: JSONObject): JSONObject {
                val command = E2eeCommands.verify(packet, fixture.device.keys().signing.public)
                if (command.getString("action") != "read") {
                    if (command.getString("action") == "get") gets++
                    return fixture.read(packet)
                }
                pages++
                val payload = command.getJSONObject("payload")
                assertEquals(50, payload.getInt("limit"))
                val row = fixture.objects.values.map { it.toJson() }
                    .filter { it.getJSONObject("context").getString("domain") == payload.getString("domain") }
                    .sortedBy { it.getJSONObject("context").getString("objectId") }
                    .firstOrNull {
                        val id = it.getJSONObject("context").getString("objectId")
                        id > payload.getString("after") && (mode != "omit" || id != "initial-file")
                    }
                if (mode == "corrupt" && row?.getJSONObject("context")?.getString("objectId") == "initial-file") {
                    row.put("signature", E2eeEnvelope.encode(ByteArray(64)))
                }
                if (mode == "lock") fixture.device.vault.lock()
                return JSONObject().put("checkpointHash", command.get("checkpointHash"))
                    .put("directoryRevision", command.get("expectedRevision"))
                    .put("envelopes", JSONArray().apply { row?.let { put(it) } })
            }
        }
        val client = E2eeScopeClient(fixture.device, fixture.owner, fixture.scope, fixture.recovery.kit.getJSONObject("authority"), port)
        client.refresh()
        fun open() = client.withPagedOriginalReads(listOf("attachment")) { read ->
            requireNotNull(read("attachment", "initial-file")).bytes
        }
        val expected = "original attachment".toByteArray()
        assertArrayEquals(expected, open())
        assertEquals(3, pages)
        assertEquals(0, gets)
        mode = "omit"
        assertArrayEquals(expected, open())
        assertEquals(1, gets)
        mode = "corrupt"
        assertEquals("E2EE_CORRUPT_FILE", runCatching { open() }.exceptionOrNull()?.message)
        assertEquals(1, gets)
        mode = "lock"
        assertEquals("E2EE_UNLOCK_REQUIRED", runCatching { open() }.exceptionOrNull()?.message)
    }

    @Test fun pagedCatalogueRestoresHistoricalAttachmentAndLatestEditAfterColdReopen() {
        val f=Fixture()
        var client=f.client()
        client.refresh()
        val file=ByteArray(600*1024){(it%251).toByte()}
        client.prepare("attachment","original-file",file,0,"sample.bin","application/octet-stream")
        client.flush("attachment","original-file")
        assertEquals(4,f.objects.size)
        repeat(32){index->
            client.prepare("workspace","personal-product-live-v1","edit-$index".toByteArray(),index.toLong())
            assertEquals(index+1L,client.flush("workspace","personal-product-live-v1"))
        }
        assertEquals(37,f.objects.size)
        f.rotate(padding=10001-f.objects.size)
        client.refresh()
        assertArrayEquals(file,client.read("attachment","original-file")!!.bytes)
        client=f.reopen()
        client.refresh()
        assertArrayEquals(file,client.read("attachment","original-file")!!.bytes)
        assertArrayEquals("edit-31".toByteArray(),client.read("workspace","personal-product-live-v1")!!.bytes)
    }

    // Actual native vault/envelope/directory/business-proof crypto; only the
    // server projection and HTTP delivery are modeled by this component port.
    @Test
    fun templateMembershipReviewRequiresEachOwnersPinnedLiveDirectory() {
        val library=Fixture(kind="project",owner="review-library")
        val source=Fixture(kind="project",owner="review-source")
        val fixtures=listOf(library,source).associateBy{it.scope}
        val checkpoints=mutableMapOf<String,E2eeDirectory.Checkpoint>()
        var reads=0
        val ports=object:E2eeMembershipPeerPorts{
            override fun current()=Unit
            override fun target(scopeId:String):JSONObject {
                val fixture=fixtures.getValue(scopeId)
                return JSONObject().put("scopeId",scopeId).put("ownerId",fixture.owner).put("kind","project")
                    .put("resourceId",fixture.owner).put("authority",fixture.recovery.kit.getJSONObject("authority"))
            }
            override fun checkpoint(scopeId:String)=checkpoints[scopeId]
            override fun directory(scopeId:String):JSONObject { reads++; return fixtures.getValue(scopeId).directory(scopeId) }
            override fun remember(target:JSONObject,events:JSONArray){
                val id=target.getString("scopeId")
                checkpoints[id]=E2eeDirectory.verify(target.getString("ownerId"),id,target.getJSONObject("authority"),events,checkpoints[id]).checkpoint
            }
        }
        fun directory(fixture:Fixture)=JSONObject().put("projectId",fixture.owner).put("scopeId",fixture.scope)
            .put("ownerId",fixture.owner).put("generation",fixture.verified.generation)
            .put("directoryRevision",fixture.verified.checkpoint.revision).put("checkpointHash",fixture.verified.checkpoint.hash)
        val libraryAnchor=directory(library)
        val sourceAnchor=directory(source)
        val directories=JSONArray().put(libraryAnchor).put(sourceAnchor)
        val templates=JSONArray().put(JSONObject().put("directories",directories)).put(JSONObject().put("directories",directories))
        try {
            E2eeMembershipAtomicReview.verifyTemplateDirectories(templates,ports)
            assertEquals(2,reads)
            val hash="A".repeat(43)
            val binding=JSONObject().put("intentId","template-consent").put("planHash",hash)
                .put("rosterChangesHash",hash).put("reviewFingerprint",hash)
            fun consent(fixture:Fixture,anchor:JSONObject):JSONObject {
                val client=fixture.client()
                client.refresh()
                return client.prepareMembershipTemplateConsent(binding,anchor,hash)
            }
            val libraryConsent=consent(library,libraryAnchor)
            val sourceConsent=consent(source,sourceAnchor)
            val approvals=JSONArray().put(libraryConsent).put(sourceConsent)
            E2eeMembershipAtomicReview.verifyTemplateOwnerConsents(templates,binding,approvals,ports)
            reject("E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE"){
                E2eeMembershipAtomicReview.verifyTemplateOwnerConsents(templates,binding,JSONArray().put(libraryConsent).put(libraryConsent),ports)
            }
            val wrongOwner=JSONObject(sourceAnchor.toString()).put("ownerId",library.owner)
            val invalid=JSONArray().put(JSONObject().put("directories",JSONArray().put(libraryAnchor).put(wrongOwner)))
            assertEquals("E2EE_MEMBERSHIP_REVIEW_MISMATCH",assertThrows(IllegalStateException::class.java){
                E2eeMembershipAtomicReview.verifyTemplateDirectories(invalid,ports)
            }.message)
            source.rotate().fill(0)
            reject("E2EE_MEMBERSHIP_STALE"){
                E2eeMembershipAtomicReview.verifyTemplateOwnerConsents(templates,binding,approvals,ports)
            }
            assertEquals("E2EE_MEMBERSHIP_STALE",assertThrows(IllegalStateException::class.java){
                E2eeMembershipAtomicReview.verifyTemplateDirectories(templates,ports)
            }.message)
        } finally {
            for(fixture in fixtures.values){
                fixture.device.vault.lock()
                fixture.recovery.secret.fill(0)
                fixture.root.fill(0)
            }
        }
    }

    @Test
    fun templateRosterUsesOnlyPinnedKeysAndRemovesProjectedRevocations() {
        val library=Fixture(kind="project",owner="roster-library")
        val source=Fixture(kind="project",owner="roster-source")
        val memberKeys=E2eeKeys.publicKeys(E2eeKeys.generateDeviceKeys())
        val member=E2eeDirectory.Device("member","roster-guest","reader",memberKeys.getString("signingKey"),
            memberKeys.getString("receivingKey"),false,JSONObject())
        library.verified.devices[member.deviceId]=member
        source.verified.devices.putAll(library.verified.devices)
        val directories=mapOf(library.scope to library.verified,source.scope to source.verified)
        val id="roster-template"
        val prior=E2eeProtectedTemplateRecord.rosterFingerprint(id,library.verified,listOf(source.verified))
        val after=E2eeProtectedTemplateRecord.rosterFingerprint(id,library.verified,listOf(source.verified),
            mapOf(library.scope to setOf(member.deviceId)))
        val template=JSONObject().put("templateId",id).put("libraryScopeId",library.scope)
            .put("priorRosterHash",prior).put("nextRosterHash",after)
            .put("directories",JSONArray().put(JSONObject().put("scopeId",library.scope)).put(JSONObject().put("scopeId",source.scope)))
        val removed=JSONObject().put("deviceId",member.deviceId).put("userId",member.userId).put("role",JSONObject.NULL)
        val scope=JSONObject().put("scopeId",library.scope).put("ownerId",library.owner).put("resourceId",library.owner)
            .put("kind","project").put("generation",library.verified.generation)
            .put("directoryRevision",library.verified.checkpoint.revision).put("checkpointHash",library.verified.checkpoint.hash)
            .put("cryptoEpoch",library.verified.cryptoEpoch).put("securityEpoch",library.verified.securityEpoch)
            .put("roles",JSONArray().put(JSONObject().put("deviceId",library.device.deviceId).put("userId",library.owner).put("role","owner")).put(removed))
        try {
            assertNotEquals(prior,after)
            E2eeMembershipAtomicReview.verifyTemplateRosters(JSONArray().put(template),directories,JSONArray().put(scope)){}
            val ownerRole=scope.getJSONArray("roles").getJSONObject(0)
            ownerRole.put("role","reader")
            assertEquals("E2EE_MEMBERSHIP_REVIEW_MISMATCH",assertThrows(IllegalStateException::class.java){
                E2eeMembershipAtomicReview.verifyTemplateRosters(JSONArray().put(template),directories,JSONArray().put(scope)){}
            }.message)
            ownerRole.put("role","owner")
            removed.put("userId","unexpected-user")
            assertEquals("E2EE_MEMBERSHIP_REVIEW_MISMATCH",assertThrows(IllegalStateException::class.java){
                E2eeMembershipAtomicReview.verifyTemplateRosters(JSONArray().put(template),directories,JSONArray().put(scope)){}
            }.message)
        } finally {
            for(fixture in listOf(library,source)){
                fixture.device.vault.lock()
                fixture.recovery.secret.fill(0)
                fixture.root.fill(0)
            }
        }
    }

    @Test
    fun ownerTemplateConsentRequiresTheDisplayedFingerprintAndCurrentDirectory() {
        val f=Fixture(crashAtWrite=1,kind="project")
        var client=f.client()
        try {
            client.refresh()
            val directory=f.verified
            val anchor=JSONObject().put("scopeId",directory.scopeId).put("projectId",directory.resourceId)
                .put("ownerId",directory.ownerId).put("generation",directory.generation)
                .put("directoryRevision",directory.checkpoint.revision).put("checkpointHash",directory.checkpoint.hash)
            val hash="A".repeat(43)
            val payload=JSONObject().put("intentId","template-consent").put("planHash",hash)
                .put("rosterChangesHash",hash).put("reviewFingerprint",hash)
            reject("E2EE_MEMBERSHIP_FINGERPRINT_REQUIRED"){client.prepareMembershipTemplateConsent(payload,anchor,"different")}
            val packet=client.prepareMembershipTemplateConsent(payload,anchor,hash)
            val command=E2eeCommands.verify(packet,f.device.keys().signing.public)
            assertEquals("membership-template-owner-consent",command.get("action"))
            assertEquals(directory.scopeId,command.get("scopeId"))
            assertEquals(directory.checkpoint.hash,command.get("checkpointHash"))
            assertTrue(E2eeProductJson.same(payload,command.getJSONObject("payload")))
            assertEquals(listOf("product-control"),retainedCustodyClaims(f).values.toList())
            val source=E2eeDirectory.Verified("independent-source","project:source","source","project",
                directory.cryptoEpoch,directory.securityEpoch,directory.keyId,directory.generation,directory.state,
                directory.checkpoint,directory.recoveryKit,directory.recoveryCapsule,directory.devices.toMutableMap())
            val lineage=JSONObject().put("templateId","staged-template").put("projectId",directory.resourceId)
                .put("spaceId","space").put("sourceProjectIds",JSONArray().put("source"))
            val context=E2eeEnvelope.Context.fromJson(JSONObject().put("cryptoProtocol",1).put("suite",E2eeEnvelope.SUITE)
                .put("ownerId",directory.ownerId).put("scopeId","template:staged-template").put("domain","shared-project")
                .put("objectId","template:staged-template").put("schemaVersion",1).put("dataGeneration",1).put("writerProtocol",9)
                .put("cryptoEpoch",2).put("securityEpoch",1).put("revision",2).put("keyId","new-template-key")
                .put("deviceId",f.device.deviceId).put("operationId","new-template"))
            val content=JSONObject().put("title","Synthetic template").put("manifest",JSONObject()).put("notices",JSONArray())
            val prepared=E2eeProtectedTemplateRecord.seal(content,lineage,context,directory,listOf(source),f.device,requireCurrent=f.device::requireOpen)
            try {
                val intent=payload.getString("intentId")
                assertTrue(E2eeProductJson.same(prepared.reference,client.stageMembershipTemplateRekeyFile(intent,prepared,anchor)))
                assertTrue(E2eeProductJson.same(prepared.reference,client.stageMembershipTemplateRekeyFile(intent,prepared,anchor)))
                val retained=client.readDraft("shared-project",prepared.reference.getString("objectId"))?:error("Missing draft")
                try{assertArrayEquals(prepared.bytes,retained)}finally{retained.fill(0)}
                val altered=E2eeProtectedTemplateRecord.Sealed(JSONObject(prepared.reference.toString()).put("sha256",hash),prepared.bytes)
                reject("E2EE_PROTECTED_TEMPLATE_INVALID"){client.stageMembershipTemplateRekeyFile(intent,altered,anchor)}
                reject("E2EE_PENDING_EDITOR_MISMATCH"){client.uploadStagedMembershipTemplateRekeyFile("other-intent",prepared.reference,anchor)}
                assertEquals(0,f.writes)
                reject("SYNTHETIC_PROCESS_DEATH"){client.uploadStagedMembershipTemplateRekeyFile(intent,prepared.reference,anchor)}
                assertEquals(1,f.writes)
                client=f.reopen()
                client.refresh()
                assertTrue(E2eeProductJson.same(packet,client.prepareMembershipTemplateConsent(payload,anchor,hash)))
                val uploaded=client.uploadStagedMembershipTemplateRekeyFile(intent,prepared.reference,anchor)
                assertEquals(prepared.reference.getString("objectId"),uploaded.getString("objectId"))
                assertEquals(1,uploaded.getInt("revision"))
                val writes=f.writes
                assertTrue(writes>0)
                assertTrue(E2eeProductJson.same(uploaded,client.uploadStagedMembershipTemplateRekeyFile(intent,prepared.reference,anchor)))
                assertEquals(writes,f.writes)
            }finally{prepared.bytes.fill(0)}
            val uploadedWrites=f.writes
            f.rotate().fill(0);client.refresh()
            reject("E2EE_MEMBERSHIP_STALE"){client.prepareMembershipTemplateConsent(payload,anchor,hash)}
            assertEquals(uploadedWrites,f.writes)
        } finally {
            f.device.vault.lock()
            f.recovery.secret.fill(0)
            f.root.fill(0)
        }
    }

    @Test
    fun reviewedTemplateReplacementSurvivesALostUploadReplyWithoutAnotherFile() {
        val f=Fixture(kind="project")
        val member=E2eeKeys.generateDeviceKeys()
        val applicant=E2eeKeys.publicKeys(member)
        val reader="template-member"
        val challenge=JSONObject(applicant.toString()).put("id","template-challenge").put("scopeId",f.scope)
            .put("userId","template-reader").put("role","reader").put("sessionHash","a".repeat(64)).put("nonce","b".repeat(64))
            .put("deviceId",reader).put("expiresAt",2_000_000_000)
        val proofBytes=E2eeDeviceAccessContract.proof(challenge)
        val signature=try{Signature.getInstance("SHA256withECDSA").run{
            initSign(member.signing.private);update(proofBytes);E2eeEnvelope.encode(E2eeEnvelope.derToP1363(sign()))
        }}finally{proofBytes.fill(0)}
        f.append("enroll",JSONObject().put("challenge",challenge).put("selfProof",signature).put("historyCapsules",JSONArray())
            .put("capsule",E2eeKeys.sealRoot(f.root,applicant.getString("receivingKey"),E2eeKeys.RootRecipient(f.owner,f.scope,1,"root-one",reader))))
        val library=f.verified
        val source=E2eeDirectory.Verified("source-owner","project:source","source","project",1,1,library.keyId,
            1,"active",library.checkpoint,library.recoveryKit,library.recoveryCapsule,library.devices.toMutableMap())
        val templateId="review-template";val spaceId="review-space";val sources=JSONArray().put("source")
        val lineage=JSONObject().put("templateId",templateId).put("projectId",f.owner).put("spaceId",spaceId).put("sourceProjectIds",sources)
        fun anchor(directory:E2eeDirectory.Verified)=JSONObject().put("scopeId",directory.scopeId).put("projectId",directory.resourceId)
            .put("ownerId",directory.ownerId).put("generation",directory.generation).put("directoryRevision",directory.checkpoint.revision)
            .put("checkpointHash",directory.checkpoint.hash)
        val excluded=mapOf(source.scopeId to setOf(reader))
        val template=JSONObject().put("templateId",templateId).put("libraryScopeId",f.scope).put("revision",1)
            .put("directories",JSONArray().put(anchor(library)).put(anchor(source))).put("auditEventIds",JSONArray())
            .put("nextRosterHash",E2eeProtectedTemplateRecord.rosterFingerprint(templateId,library,listOf(source),excluded))
        val transport=object:E2eeScopeTransport by f{
            override fun read(packet:JSONObject):JSONObject {
                if(packet.getJSONObject("command").get("action")!="product-context")return f.read(packet)
                val command=E2eeCommands.verify(packet,f.device.keys().signing.public)
                assertEquals(templateId,command.getJSONObject("payload").get("templateId"))
                return JSONObject().put("templateSources",lineage).put("checkpointHash",library.checkpoint.hash)
                    .put("directoryRevision",library.checkpoint.revision)
            }
        }
        fun client()=E2eeScopeClient(f.device,f.owner,f.scope,f.recovery.kit.getJSONObject("authority"),transport)
        val context=E2eeEnvelope.Context.fromJson(JSONObject().put("cryptoProtocol",1).put("suite",E2eeEnvelope.SUITE)
            .put("ownerId",f.owner).put("scopeId","template:$templateId").put("domain","shared-project").put("objectId","template:$templateId")
            .put("schemaVersion",1).put("dataGeneration",1).put("writerProtocol",9).put("cryptoEpoch",1).put("securityEpoch",1)
            .put("revision",1).put("keyId","prior-key").put("deviceId",f.device.deviceId).put("operationId","prior-template"))
        var client=client().also{it.refresh()}
        val original=E2eeProtectedTemplateRecord.seal(JSONObject().put("title","Private source").put("manifest",JSONObject())
            .put("notices",JSONArray()),lineage,context,library,listOf(source),f.device,requireCurrent=f.device::requireOpen)
        try {
            val id=original.reference.getString("objectId")
            client.prepare("shared-project",id,original.bytes,0)
            client.flush("shared-project",id)
            f.crashAtWrite=f.writes+1
            fun prepare()=client.prepareMembershipTemplateReplacement("template-rekey","A".repeat(43),template,spaceId,
                original.reference,mapOf(library.scopeId to library,source.scopeId to source),excluded,guard=f.device::requireOpen)
            reject("SYNTHETIC_PROCESS_DEATH"){prepare()}
            assertEquals(f.crashAtWrite,f.writes)
            f.reopen()
            client=client().also{it.refresh()}
            val replacement=prepare()
            assertEquals(2,replacement.getJSONObject("reference").getInt("revision"))
            assertEquals(id,replacement.getJSONObject("proof").getJSONObject("previous").getString("objectId"))
            val writes=f.writes
            val operation=JSONObject().put("action","update").put("kind","template").put("entityId","template:$templateId")
                .put("expectedRevision",1).put("domain","shared-project").put("objectId","product-version:00000000-0000-0000-0000-000000000001")
                .put("payloadHash","A".repeat(43)).put("parentId",JSONObject.NULL).put("metadata",JSONObject().put("protocol",1))
                .put("proposalId",JSONObject.NULL)
            val imported=JSONObject().put("proof",replacement.get("proof")).put("upload",replacement.get("upload")).put("operation",operation)
            fun verify(input:JSONObject)=client.verifyMembershipTemplateSuccessor("template-rekey","A".repeat(43),template,spaceId,
                original.reference,input,mapOf(library.scopeId to library,source.scopeId to source),excluded,null,f.device::requireOpen)
            assertTrue(E2eeProductJson.same(replacement,verify(imported)))
            val wrongReceipt=JSONObject(imported.toString())
            wrongReceipt.getJSONObject("upload").put("payloadHash","B"+"A".repeat(42))
            reject("E2EE_MANIFEST_MISMATCH"){verify(wrongReceipt)}
            assertTrue(E2eeProductJson.same(replacement,prepare()))
            assertEquals(writes,f.writes)
        }finally{original.bytes.fill(0);f.device.vault.lock();f.recovery.secret.fill(0);f.root.fill(0)}
    }

    @Test
    fun templateConsentRequiresTheFileNamedByTheAuthenticatedPreparedProduct() {
        val f=Fixture(kind="project")
        val client=f.client()
        try {
            client.refresh()
            val directory=f.verified
            val scope=directory.scopeId
            val templateId="staged-template"
            val hash="A".repeat(43)
            val original=JSONObject().put("objectId","protected-template:original").put("revision",1).put("size",128).put("sha256",hash)
            val replacement=JSONObject().put("objectId","protected-template:replacement").put("revision",2).put("size",192).put("sha256",hash)
            val originalReference=JSONObject(original.toString()).apply{remove("revision")}.put("format","genesis-protected-shared-template-ref-v1")
            val replacementReference=JSONObject(replacement.toString()).put("format","genesis-protected-shared-template-ref-v2")
            val anchor=JSONObject().put("scopeId",scope).put("projectId",directory.resourceId).put("ownerId",directory.ownerId)
                .put("generation",1).put("directoryRevision",directory.checkpoint.revision).put("checkpointHash",directory.checkpoint.hash)
            val plan=JSONObject().put("templateId",templateId).put("libraryScopeId",scope).put("revision",1).put("payloadHash",hash)
                .put("priorRosterHash",hash).put("nextRosterHash",hash).put("directories",JSONArray().put(anchor)).put("auditEventIds",JSONArray())
            val review=JSONObject().put("intentId","replace-template").put("planHash",hash).put("rosterChangesHash",hash)
                .put("templatePlans",JSONArray().put(plan))
            val originalTitle="Шаблон ☀"
            fun templateBody(reference:JSONObject,title:String)=JSONObject().put("format","genesis-shared-record-v1")
                .put("kind","template").put("scopeKind","project").put("scopeId",scope).put("resourceId",directory.resourceId)
                .put("table","shared_templates").put("execution","live").put("related",JSONObject())
                .put("record",JSONObject().put("id",templateId).put("project_id",directory.resourceId)
                    .put("title",title).put("manifest_json",reference.toString()).put("deleted_at",JSONObject.NULL).put("project_count",0))
            val old=JSONObject().put("templateId",templateId).put("libraryScopeId",scope).put("revision",1).put("payloadHash",hash)
                .put("reference",originalReference)
                .put("bodyFingerprint",E2eeMembershipAtomicReview.templateBodyFingerprint(templateBody(originalReference,originalTitle)))
            val originals=JSONObject().put("templateRecords",JSONArray().put(old)).put("auditRecords",JSONArray())
            val proof=JSONObject().put("format","genesis-protected-template-rekey-proof-v1").put("templateId",templateId)
                .put("eventId",JSONObject.NULL).put("previous",original).put("successor",replacement).put("rosterHash",hash)
            proof.put("fingerprint",E2eeMembershipAtomicContract.digest(proof))
            val uploads=JSONArray().put(JSONObject().put("scopeId",scope).put("objectId",replacement.get("objectId"))
                .put("revision",1).put("payloadHash",hash))
            val model=E2eeSharedProduct(f.device,client,scope,f.device::requireOpen){_,body,_->body}
            fun stage(intent:String,reference:JSONObject,title:String=originalTitle):JSONObject {
                val body=templateBody(reference,title)
                val edit=JSONObject().put("action","update").put("kind","template").put("entityId","template:$templateId")
                    .put("expectedRevision",1).put("parentId",JSONObject.NULL).put("metadata",JSONObject().put("protocol",1)).put("body",body)
                model.stage(JSONArray().put(edit),intent,review.getString("intentId"))
                return model.prepare(intent).getJSONObject(0)
            }
            val correct=stage("correct-update",replacementReference)
            val stale=stage("stale-update",originalReference)
            val edited=stage("content-update",replacementReference,"Different template title")
            fun approve(operation:JSONObject):String {
                val products=JSONArray().put(JSONObject().put("scopeId",scope).put("operation",operation))
                return E2eeMembershipAtomicReview.templateOwnerReviewFingerprint(review,originals,JSONArray().put(proof),products,uploads){
                    actualScope->assertEquals(scope,actualScope);model
                }
            }
            val reviewFingerprint=approve(correct)
            val binding=JSONObject().put("intentId",review.get("intentId")).put("planHash",hash)
                .put("rosterChangesHash",hash).put("reviewFingerprint",reviewFingerprint)
            val row=JSONObject().put("proof",proof).put("upload",uploads.getJSONObject(0)).put("operation",correct)
            val publication=client.prepareMembershipTemplatePublication(binding,row,anchor,reviewFingerprint)
            assertTrue(E2eeProductJson.same(publication,client.prepareMembershipTemplatePublication(binding,row,anchor,reviewFingerprint)))
            val command=E2eeCommands.verify(publication,f.device.keys().signing.public)
            assertEquals("membership-template-publication",command.get("action"))
            assertEquals(reviewFingerprint,command.getJSONObject("payload").get("reviewFingerprint"))
            assertEquals(E2eeMembershipAtomicContract.digest(correct),E2eeMembershipAtomicContract.digest(command.getJSONObject("payload").get("operation")))
            val page=JSONObject().put("kind","template-replacements").put("items",JSONArray().put(JSONObject(row.toString()).put("publication",publication)))
            E2eeMembershipAtomicContract.page(page)
            page.getJSONArray("items").getJSONObject(0).getJSONObject("upload").put("payloadHash","B".repeat(42)+"A")
            reject("E2EE_MEMBERSHIP_ATOMIC_INVALID"){E2eeMembershipAtomicContract.page(page)}
            reject("E2EE_MEMBERSHIP_FINGERPRINT_REQUIRED"){client.prepareMembershipTemplatePublication(binding,row,anchor,hash)}
            val auditProof=JSONObject(proof.toString()).put("eventId","audit-event").apply{remove("fingerprint")}
            auditProof.put("fingerprint",E2eeMembershipAtomicContract.digest(auditProof))
            val audit=JSONObject().put("proof",auditProof).put("upload",uploads.getJSONObject(0)).put("operation",JSONObject.NULL)
            val auditPublication=client.prepareMembershipTemplatePublication(binding,audit,anchor,reviewFingerprint)
            val auditCommand=E2eeCommands.verify(auditPublication,f.device.keys().signing.public)
            assertTrue(auditCommand.getJSONObject("payload").isNull("operation"))
            E2eeMembershipAtomicContract.templateReplacement(JSONObject(audit.toString()).put("publication",auditPublication))
            reject("E2EE_MEMBERSHIP_ATOMIC_INVALID"){
                E2eeMembershipAtomicContract.templateReplacement(JSONObject(audit.toString()).put("publication",publication))
            }
            reject("E2EE_MEMBERSHIP_REVIEW_MISMATCH"){approve(stale)}
            reject("E2EE_MEMBERSHIP_REVIEW_MISMATCH"){approve(edited)}
            reject("E2EE_MANIFEST_MISMATCH"){approve(JSONObject(correct.toString()).put("payloadHash",stale.get("payloadHash")))}
            reject("E2EE_PRODUCT_PROOF_INVALID"){client.verifyServiceProof(publication)}
            val signedAudit=JSONObject(audit.toString()).put("publication",auditPublication)
            reject("E2EE_PRODUCT_PROOF_INVALID"){client.verifyTemplateAuditPublication(signedAudit,templateId,"audit-event",originalReference)}
            f.rotate(E2eeMembershipAtomicContract.templateRotationHash(hash,reviewFingerprint)).fill(0)
            val cold=f.reopen()
            cold.refresh()
            assertEquals(E2eeCommands.hash(command),cold.verifyServiceProof(publication).get("proofHash"))
            reject("E2EE_PRODUCT_PROOF_INVALID"){cold.verifyServiceProof(auditPublication)}
            val auditSuccessor=cold.verifyTemplateAuditPublication(signedAudit,templateId,"audit-event",originalReference)
            assertEquals(E2eeMembershipAtomicContract.digest(replacementReference),E2eeMembershipAtomicContract.digest(auditSuccessor.getJSONObject("reference")))
            reject("E2EE_PRODUCT_PROOF_INVALID"){cold.verifyTemplateAuditPublication(signedAudit,templateId,"another-event",originalReference)}
            var auditNext:Any=JSONObject.NULL
            val auditTransport=object:E2eeScopeTransport by f{
                override fun read(packet:JSONObject):JSONObject {
                    val command=E2eeCommands.verify(packet,f.device.keys().signing.public)
                    if(command.get("action")!="template-audit-publications")return f.read(packet)
                    assertEquals(1L,command.getJSONObject("payload").getLong("after"))
                    return JSONObject().put("templateId",templateId).put("eventId","audit-event").put("replacements",JSONArray().put(signedAudit))
                        .put("next",auditNext).put("checkpointHash",command.get("checkpointHash")).put("directoryRevision",command.get("expectedRevision"))
                }
            }
            val auditReader=E2eeScopeClient(f.device,f.owner,f.scope,f.recovery.kit.getJSONObject("authority"),auditTransport)
            auditReader.refresh()
            val auditPage=auditReader.readTemplateAuditPublicationPage(templateId,"audit-event",originalReference)
            assertEquals(E2eeMembershipAtomicContract.digest(auditSuccessor),E2eeMembershipAtomicContract.digest(auditPage.apply{remove("next")}))
            auditNext=2
            reject("E2EE_PRODUCT_PROOF_INVALID"){auditReader.readTemplateAuditPublicationPage(templateId,"audit-event",originalReference)}
        } finally {
            f.device.vault.lock()
            f.recovery.secret.fill(0)
            f.root.fill(0)
        }
    }

    private class ImmutableProductFixture {
        val f=Fixture(kind="project");lateinit var page:JSONObject;var bodyGets=0;var indexReads=0
        private val transport=object:E2eeScopeTransport by f {
            override fun read(packet:JSONObject):JSONObject {
                if(packet.getJSONObject("command").getString("action")=="product-index"){indexReads++;return JSONObject(page.toString())}
                if(packet.getJSONObject("command").getString("action")=="get")bodyGets++
                return f.read(packet)
            }
        }
        private fun client()=E2eeScopeClient(f.device,f.owner,f.scope,f.recovery.kit.getJSONObject("authority"),transport)
        var scopeClient=client();private lateinit var baseline:JSONObject;private lateinit var stage:JSONObject
        private fun proof(action:String,payload:JSONObject):JSONObject {
            val directory=scopeClient.refresh()
            val command=JSONObject().put("protocol",1).put("ownerId",f.owner).put("scopeId",f.scope).put("deviceId",f.device.deviceId)
                .put("action",action).put("expectedRevision",directory.checkpoint.revision).put("checkpointHash",directory.checkpoint.hash)
                .put("securityEpoch",directory.securityEpoch).put("operationId",UUID.randomUUID().toString()).put("payload",payload)
            return JSONObject().put("proofHash",E2eeCommands.hash(command)).put("packet",E2eeCommands.sign(command,f.device.keys().signing.private).toString())
        }
        fun model()=E2eeSharedProduct(f.device,scopeClient,f.scope,f.device::requireOpen){_,body,_->body}
        fun update(title:String,revision:Int=1) {
            scopeClient.refresh();val objectId="product-version:${UUID.randomUUID()}";val metadata=JSONObject().put("protocol",1)
            val version=JSONObject().put("protocol",1).put("scopeId",f.scope).put("entityId","label:immutable-cache").put("kind","label").put("revision",revision)
                .put("parentId",JSONObject.NULL).put("deleted",false).put("metadata",metadata).put("body",JSONObject().put("title",title))
            val bytes=version.toString().toByteArray();try{scopeClient.prepare("shared-project",objectId,bytes,0);scopeClient.flush("shared-project",objectId)}finally{bytes.fill(0)}
            val reference=scopeClient.objectReference("shared-project",objectId)
            val entity=JSONObject().put("entityId","label:immutable-cache").put("kind","label").put("revision",revision).put("domain","shared-project")
                .put("objectId",objectId).put("payloadHash",reference.get("payloadHash")).put("parentId",JSONObject.NULL).put("authorId",f.owner).put("deleted",false).put("metadata",metadata).put("updatedAt","2026-11-24T00:00:00Z")
            val operation=JSONObject().put("action",if(revision==1)"create" else "update").put("entityId",entity.get("entityId")).put("kind","label").put("expectedRevision",revision-1)
                .put("domain","shared-project").put("objectId",objectId).put("payloadHash",entity.get("payloadHash")).put("parentId",JSONObject.NULL).put("metadata",metadata).put("proposalId",JSONObject.NULL)
            val head=if(revision==1){
                stage=proof("product-bootstrap-stage",JSONObject().put("intentId","cache-stage").put("bootstrapId","cache-bootstrap").put("partIndex",0).put("items",JSONArray().put(JSONObject().put("operation",operation).put("authorId",f.owner))))
                baseline=proof("product-bootstrap-complete",JSONObject().put("intentId","cache-complete").put("bootstrapId","cache-bootstrap").put("parts",JSONArray().put(JSONObject().put("partIndex",0).put("proofHash",stage.get("proofHash")))).put("expectedCount",1));stage
            }else proof("product-commit",JSONObject().put("intentId",UUID.randomUUID().toString()).put("operations",JSONArray().put(operation)))
            page=JSONObject().put("entities",JSONArray().put(entity)).put("heads",JSONArray().put(JSONObject().put("entityId",entity.get("entityId")).put("revision",revision).put("proofHash",head.get("proofHash"))))
                .put("proofs",JSONArray().put(baseline).put(head)).put("proposals",JSONArray()).put("attestations",JSONArray()).put("bootstrapProofHash",baseline.get("proofHash"))
                .put("checkpointHash",f.verified.checkpoint.hash).put("directoryRevision",f.verified.checkpoint.revision)
        }
        fun cold():E2eeSharedProduct{f.device=f.device.reopen();scopeClient=client();return model()}
        init{update("PRIVATE NATIVE IMMUTABLE CANARY")}
    }
    @Test fun immutableSnapshotsReuseEncryptedBodiesOnlyAfterFreshAuthorizationAndSurviveRestart() {
        val f=ImmutableProductFixture();try{
            val model=f.model();val before=f.bodyGets;val first=model.versions();val gets=f.bodyGets
            assertEquals("One manifest and one content chunk",2,gets-before)
            first.getJSONObject(0).getJSONObject("body").put("title","caller mutation")
            assertEquals("PRIVATE NATIVE IMMUTABLE CANARY",model.versions().getJSONObject(0).getJSONObject("body").getString("title"));assertEquals(gets,f.bodyGets);assertEquals(2,f.indexReads)
            assertEquals("PRIVATE NATIVE IMMUTABLE CANARY",f.cold().versions().getJSONObject(0).getJSONObject("body").getString("title"));assertEquals(gets,f.bodyGets);assertEquals(3,f.indexReads)
        }finally{f.f.device.vault.lock()}
    }
    @Test fun privateDocumentChecksTheExpectedReferenceBeforeCachingItsContents() {
        val f=ImmutableProductFixture();try{
            val entity=f.page.getJSONArray("entities").getJSONObject(0)
            val document=E2eePrivateDocument(f.f.device,f.scopeClient,f.f.scope,
                entity.getString("domain"),entity.getString("objectId"),{it},f.f.device::requireOpen,f.f.device::requireOpen)
            val expected=JSONObject().put("revision",2).put("payloadHash",entity.get("payloadHash")).put("currentGeneration",true)
            val before=f.bodyGets
            reject("E2EE_MANIFEST_MISMATCH"){document.load(expected=expected)}
            assertEquals(1,f.bodyGets-before)
            reject("E2EE_OFFLINE_CONTENT_UNAVAILABLE"){document.load(offline=true)}
            val opened=document.load(expected=expected.put("revision",1))
            assertEquals("PRIVATE NATIVE IMMUTABLE CANARY",opened.value.getJSONObject("body").getString("title"))
        }finally{f.f.device.vault.lock()}
    }
    @Test fun changedSignedHeadsFetchNewBytesAndForgedHeadsCannotSelectTheNativeCache() {
        val f=ImmutableProductFixture();try{
            val model=f.model();model.versions();val gets=f.bodyGets;f.update("new native immutable body",2)
            val next=model.versions().getJSONObject(0);assertEquals(2,next.getInt("revision"));assertEquals("new native immutable body",next.getJSONObject("body").getString("title"));assertTrue(f.bodyGets>gets)
            val acceptedGets=f.bodyGets;f.page.getJSONArray("entities").getJSONObject(0).put("payloadHash",E2eeEnvelope.encode(E2eeKeys.freshSecret()))
            reject("E2EE_PRODUCT_PROOF_INVALID"){model.versions()};assertEquals(acceptedGets,f.bodyGets)
        }finally{f.f.device.vault.lock()}
    }
    @Test fun refusedOnlineAuthorizationAndLockNeverReturnCachedNativeContent() {
        val f=ImmutableProductFixture();try{
            val model=f.model();model.versions();val gets=f.bodyGets;val reads=f.indexReads;f.f.online=false
            reject("SYNTHETIC_OFFLINE"){model.versions()};assertEquals(gets,f.bodyGets);assertEquals(reads,f.indexReads)
            f.f.device.vault.lock();reject("E2EE_UNLOCK_REQUIRED"){model.versions()};assertEquals(gets,f.bodyGets)
        }finally{f.f.device.vault.lock()}
    }
    private fun reject(message: String, action: () -> Unit) { try { action() } catch (error: Exception) { assertEquals(message, error.message); return }; fail("Forbidden operation accepted") }

    @Test fun personalRevocationPersistsReceiptBeforeReturning() {
        val fixture = Fixture()
        val target = "revoked-device"
        fixture.enrollPersonalDevice(target)
        val client = fixture.client()
        val review = client.reviewPersonalDevices()
        val original = JSONArray(fixture.events.toString())
        client.revokePersonalDevice(review, target) {}
        assertEquals(fixture.verified.checkpoint, fixture.device.savedDirectory(fixture.scope)?.checkpoint)
        assertEquals(1, fixture.rotationCount)
        fixture.servedEvents = original
        val reopened = fixture.reopen()
        assertEquals(true, reopened.hydrateOffline().devices[target]?.revoked)
        assertTrue(runCatching { reopened.refresh() }.isFailure)
        fixture.servedEvents = null
        reopened.refresh()
        reopened.prepare("diary", "new-note", "{}".toByteArray(), 0)
        assertEquals(1L, reopened.flush("diary", "new-note"))
        assertEquals(1, fixture.rotationCount)
    }

    @Test fun personalRevocationFencesWritesAcrossRestartUntilSignedHistoryConfirmsIt() {
        val fixture = Fixture()
        val target = "revoked-device"
        fixture.enrollPersonalDevice(target)
        val client = fixture.client()
        val review = client.reviewPersonalDevices()
        val original = JSONArray(fixture.events.toString())
        val sameScope = fixture.client().also { it.refresh() }
        fixture.afterRotation = { error("SYNTHETIC_CONNECTION_LOST") }
        reject("E2EE_REVOCATION_PENDING") { client.revokePersonalDevice(review, target) {} }
        // A scope client refreshed before the operation must also respect the fence.
        reject("E2EE_REVOCATION_PENDING") { sameScope.executeService("product-commit", JSONObject(), "attempt") }
        val reopened = fixture.reopen()
        fixture.online = false
        reopened.hydrateOffline()
        reject("SYNTHETIC_OFFLINE") { reopened.refresh() }
        fixture.online = true
        fixture.servedEvents = original
        reject("E2EE_REVOCATION_PENDING") { reopened.refresh() }
        reject("E2EE_REVOCATION_PENDING") { reopened.revokePersonalDevice(review, target) {} }
        fixture.servedEvents = null
        reopened.reconcilePersonalRevocation {}
        assertEquals(true, reopened.refresh().devices[target]?.revoked)
        reopened.prepare("diary", "new-note", "{}".toByteArray(), 0)
        assertEquals(1L, reopened.flush("diary", "new-note"))
        assertEquals(1, fixture.rotationCount)
        val writes = fixture.writes
        assertTrue(writes > 0)
        assertEquals(1L, reopened.flush("diary", "new-note"))
        assertEquals(writes, fixture.writes)
    }

    @Test fun explicitPersonalRevocationCheckRetriesTheSamePacketAfterLossBeforeAcceptance() {
        val fixture = Fixture()
        val target = "revoked-device"
        fixture.enrollPersonalDevice(target)
        val client = fixture.client()
        val review = client.reviewPersonalDevices()
        fixture.beforeRotation = { error("SYNTHETIC_CONNECTION_LOST_BEFORE_ACCEPTANCE") }
        reject("E2EE_REVOCATION_PENDING") { client.revokePersonalDevice(review, target) {} }
        val original = requireNotNull(fixture.lastRotationPacket)
        assertEquals(0, fixture.rotationCount)

        val reopened = fixture.reopen()
        reopened.hydrateOffline()
        reject("E2EE_REVOCATION_PENDING") { reopened.refresh() }
        fixture.beforeRotation = null
        reject("E2EE_REVOCATION_SIGN_IN_REQUIRED") { reopened.reconcilePersonalRevocation {} }
        assertTrue(E2eeProductJson.same(original, requireNotNull(fixture.lastRotationPacket)))
        assertEquals(1, fixture.rotationCount)

        val afterSignIn = fixture.reopen()
        afterSignIn.reconcilePersonalRevocation {}
        assertEquals(true, afterSignIn.refresh().devices[target]?.revoked)
        afterSignIn.prepare("diary", "post-reconciliation", "{}".toByteArray(), 0)
        assertEquals(1L, afterSignIn.flush("diary", "post-reconciliation"))
        assertEquals(1, fixture.rotationCount)
    }

    @Test fun personalRevocationDoesNotSendWithoutDurableStateAndCanRetryDefinitiveRefusal() {
        val fixture = Fixture()
        val target = "revoked-device"
        fixture.enrollPersonalDevice(target)
        val client = fixture.client()
        val review = client.reviewPersonalDevices()
        fixture.storage.beforeCommit = { batch ->
            if (batch.any { it.key.contains("personal-revoke:") }) error("SYNTHETIC_DISK_FULL")
        }
        reject("SYNTHETIC_DISK_FULL") { client.revokePersonalDevice(review, target) {} }
        assertEquals(0, fixture.rotationCount)
        fixture.storage.beforeCommit = null
        for (refusal in listOf("E2EE_MANIFEST_MISMATCH", "E2EE_DIRECTORY_CONFLICT",
            "E2EE_CHECKPOINT_MISMATCH", "E2EE_STALE_EPOCH")) {
            fixture.beforeRotation = { throw ru.genesis.calendar.auth.AuthApiError(refusal) }
            reject(refusal) { client.revokePersonalDevice(review, target) {} }
            assertEquals(0, fixture.rotationCount)
        }
        fixture.beforeRotation = null
        fixture.reopen().revokePersonalDevice(review, target) {}
        assertEquals(1, fixture.rotationCount)
    }

    @Test fun personalRevocationRecoversAfterLocalFailureFollowingReceipt() {
        val fixture = Fixture()
        val target = "revoked-device"
        fixture.enrollPersonalDevice(target)
        val client = fixture.client()
        val review = client.reviewPersonalDevices()
        fixture.afterRotation = { receipt -> fixture.storage.full = true; receipt }
        reject("E2EE_REVOCATION_PENDING") { client.revokePersonalDevice(review, target) {} }
        fixture.storage.full = false
        val reopened = fixture.reopen()
        assertEquals(review.checkpoint, reopened.hydrateOffline().checkpoint)
        assertEquals(true, reopened.refresh().devices[target]?.revoked)
        assertEquals(1, fixture.rotationCount)
    }

    @Test fun personalRevocationRequiresSpaceForOneEventAndEveryRemainingRecipient() {
        E2eeDirectory.requirePersonalRevocationCapacity(2047, 255)
        E2eeDirectory.requirePersonalRevocationCapacity(2047, 256)
        E2eeDirectory.requirePersonalRevocationCapacity(2048, 257)
        E2eeDirectory.requirePersonalRevocationCapacity(2049, 255)
        E2eeDirectory.requirePersonalRevocationCapacity(2111, 257)
        reject("E2EE_REVOCATION_CAPACITY") { E2eeDirectory.requirePersonalRevocationCapacity(2048, 258) }
        reject("E2EE_REVOCATION_CAPACITY") { E2eeDirectory.requirePersonalRevocationCapacity(2112, 255) }
    }

    @Test fun largeDirectoryUsesBoundedEncryptedRowsAndSurvivesColdRead() {
        val fixture = Fixture()
        val device = fixture.device
        val directory = fixture.verified
        val id = E2eeDirectoryStorage.id(fixture.scope)
        val pin = directory.recoveryKit.getJSONObject("authority")
        E2eeDirectoryStorage.persist(device.vault, id, pin, directory, fixture.events, null, null)
        val previous = requireNotNull(device.vault.read("key-check", id))
        val old = E2eeDirectoryStorage.index(JSONObject(previous.bytes.toString(Charsets.UTF_8)))
        assertEquals(0, old.eventBytes)

        val events = JSONArray()
        val syntheticBytes = "x".repeat(1250)
        repeat(2049) { events.put(JSONObject().put("offset", it).put("data", syntheticBytes)) }
        directory.checkpoint = E2eeDirectory.Checkpoint(2049, "B".repeat(43))
        fixture.storage.full = true
        reject("SYNTHETIC_DISK_FULL") { E2eeDirectoryStorage.persist(device.vault, id, pin, directory, events, previous, old) }
        assertEquals(previous.serial, device.vault.read("key-check", id)?.serial)
        fixture.storage.full = false
        E2eeDirectoryStorage.persist(device.vault, id, pin, directory, events, previous, old)
        previous.bytes.fill(0)

        val reopened = device.reopen()
        val header = requireNotNull(reopened.vault.read("key-check", id))
        val index = E2eeDirectoryStorage.index(JSONObject(header.bytes.toString(Charsets.UTF_8)))
        header.bytes.fill(0)
        assertEquals(directory.checkpoint, index.checkpoint)
        assertTrue(reopened.vault.listLocal("key-check", "directorydata:").size > 2)
        assertEquals(events.toString(), E2eeDirectoryStorage.events(reopened.vault, id, index).toString())
    }
    @Test fun retainedSharedTrustUploadIsReadOnlyAndUsesTheNormalDomainRegistry() {
        val f=Fixture();val client=f.client();client.refresh()
        val bytes=JSONObject().put("protocol",1).put("ownerId",f.owner).put("document",JSONObject().put("scopes",JSONArray())).put("base",JSONObject().put("scopes",JSONArray())).toString().toByteArray()
        client.prepare("key-check","personal-shared-trust-live-v1",bytes,0)
        try {
            val claims=retainedCustodyClaims(f)
            assertTrue(claims.values.contains("product-job"));assertTrue(claims.values.contains("product-cipher"));assertEquals(0,f.writes)
        }finally{bytes.fill(0);f.device.vault.lock()}
    }

    private fun retainedCustodyClaims(f:Fixture):Map<Pair<String,String>,String> {
        val file=generateSequence(java.io.File(requireNotNull(System.getProperty("user.dir")))){it.parentFile}.map{java.io.File(it,"contracts/e2ee/private-paths-v1.json")}.first{it.isFile}
        val inventory=E2eePrivatePaths(JSONObject(file.readText()));val claims=mutableMapOf<Pair<String,String>,String>()
        val readOnly=object:E2eeDeviceReadView {
            override val ownerId=f.owner
            override val deviceId=f.device.deviceId
            override val authorityPin=f.recovery.kit.getJSONObject("authority")
            override val vault=f.device.vault
            override fun requireOpen()=f.device.requireOpen()
            override fun readKeys()=f.device.keys().let{E2eeKeys.ReadKeys(E2eeKeys.publicKeys(it),it.receiving,it.signing.public)}
            override fun readSavedDirectory(scopeId:String,onVerified:((E2eeDirectory.Verified)->Unit)?)=f.device.savedDirectory(scopeId,onVerified)
        }
        val beforeCommit=f.storage.beforeCommit
        f.storage.beforeCommit={error("READ_ONLY_CUSTODY_MUST_NOT_WRITE")}
        try {
            E2eeRetainedProductCustody.inspect(E2eeRetainedProductCustody.Options(readOnly,f.device.vault,inventory,
                f.device.vault.listMigrationPlanOutputs().first,emptyList(),emptyList(),emptyList(),f.scope.takeIf{f.verified.kind=="personal"},f.device::requireOpen,
                {domain,id->claims.containsKey(domain to id)}, {domain,id,scope,role->assertEquals(f.scope,scope);claims[domain to id]=role},
                {scope,select->assertEquals(f.scope,scope);assertTrue(select(f.verified));f.verified}))
            assertFalse(inventory.allowsProductDomain("project","diary"));assertFalse(inventory.allowsProductDomain("space","workspace"))
            return claims
        }finally{f.storage.beforeCommit=beforeCommit}
    }

    @Test fun parameterlessReadsAndBootstrapCursorsUseUnambiguousSignedPayloads() {
        val f=Fixture();val actions=setOf("stoicheion-state","product-context","resource-transition-candidates","shared-read-history","advice-policy")
        val seen=mutableListOf<String>();val cursors=mutableListOf<Any>()
        val transport=object:E2eeScopeTransport by f {
            override fun read(packet:JSONObject):JSONObject {
                val command=E2eeCommands.verify(packet,f.device.keys().signing.public);val action=command.getString("action")
                if(action !in actions&&action!="product-bootstrap-state")return f.read(packet)
                val payload=command.getJSONObject("payload");val result=JSONObject().put("checkpointHash",command.get("checkpointHash")).put("directoryRevision",command.get("expectedRevision"))
                if(action=="product-bootstrap-state"){E2eeKeys.exact(payload,setOf("afterPart"));cursors+=payload.get("afterPart");return result.put("bootstrap",JSONObject.NULL).put("part",JSONObject.NULL)}
                E2eeKeys.exact(payload,setOf("protocol"));assertEquals(1,payload.getInt("protocol"));seen+=action
                return if(action=="shared-read-history")result.put("history",JSONObject().put("ownerId",f.owner).put("readFlags",JSONObject()).put("watching",JSONObject()))else result
            }
        }
        val client=E2eeScopeClient(f.device,f.owner,f.scope,f.recovery.kit.getJSONObject("authority"),transport)
        try {
            client.refresh();client.readStoicheionState();client.readProductContext();client.readTransitionCandidates();client.sharedReadHistory();client.readAdvicePolicy()
            assertEquals(actions,seen.toSet());assertEquals(5,seen.size)
            client.readBootstrapState();for(part in listOf(-1,0,255,256,4095))client.readBootstrapState(part)
            assertEquals(listOf(JSONObject.NULL,JSONObject.NULL,0,255,256,4095),cursors)
            for(part in listOf(-2,4096))reject("E2EE_INVALID_LIMIT"){client.readBootstrapState(part)}
            assertEquals(0,f.writes);reject("E2EE_INVALID_COMMAND"){E2eeCommands.canonical(JSONObject())}
        }finally{f.device.vault.lock()}
    }
    @Test fun templateOriginsBindToTheSignedLibraryAndDirectoryCheckpoint() {
        val f=Fixture(kind="project")
        val sources=JSONObject().put("templateId","template").put("projectId",f.owner).put("spaceId","space")
            .put("sourceProjectIds",JSONArray(listOf("source-a","source-b")))
        var stale=false
        val transport=object:E2eeScopeTransport by f{
            override fun read(packet:JSONObject):JSONObject{
                val command=E2eeCommands.verify(packet,f.device.keys().signing.public)
                if(command.getString("action")!="product-context")return f.read(packet)
                val payload=command.getJSONObject("payload")
                val batch=payload.getInt("protocol")==4
                if(batch){
                    E2eeKeys.exact(payload,setOf("protocol","templateIds"))
                    assertEquals("[\"template\"]",payload.getJSONArray("templateIds").toString())
                }else{
                    E2eeKeys.exact(payload,setOf("protocol","templateId"))
                    assertEquals(3,payload.getInt("protocol"))
                    assertEquals("template",payload.getString("templateId"))
                }
                return JSONObject().put("checkpointHash",command.get("checkpointHash"))
                    .put("directoryRevision",command.getLong("expectedRevision")+if(stale)1L else 0L)
                    .put("templateSources",if(batch)JSONArray(listOf(JSONObject(sources.toString())))else JSONObject(sources.toString()))
            }
        }
        val client=E2eeScopeClient(f.device,f.owner,f.scope,f.recovery.kit.getJSONObject("authority"),transport)
        try{
            client.refresh()
            assertEquals(listOf("source-a","source-b"),client.readProductTemplateSources("template",f.owner,"space"))
            reject("E2EE_SCOPE_BINDING_MISMATCH"){client.readProductTemplateSources("template","other-project","space")}
            reject("E2EE_SCOPE_BINDING_MISMATCH"){client.readProductTemplateSources("template",f.owner,"other-space")}
            sources.put("sourceProjectIds",JSONArray(listOf("source-a",15)))
            reject("E2EE_SHARED_DOMAIN_INVALID"){client.readProductTemplateSources("template",f.owner,"space")}
            sources.put("sourceProjectIds",JSONArray(listOf("source-a","source-a")))
            reject("E2EE_SHARED_DOMAIN_INVALID"){client.readProductTemplateSources("template",f.owner,"space")}
            sources.put("sourceProjectIds",JSONArray(listOf("source-a","source-b")))
            val templateScope="template:template"
            val envelopeContext=E2eeEnvelope.Context.fromJson(JSONObject()
                .put("cryptoProtocol",1).put("suite",E2eeEnvelope.SUITE).put("ownerId",f.owner)
                .put("scopeId",templateScope).put("domain","shared-project").put("objectId",templateScope)
                .put("schemaVersion",1).put("dataGeneration",1).put("writerProtocol",9).put("cryptoEpoch",1)
                .put("securityEpoch",1).put("revision",1).put("keyId","template-key")
                .put("deviceId",f.device.deviceId).put("operationId","synthetic-template-read"))
            val protectedContent=JSONObject().put("title","Synthetic template")
                .put("manifest",JSONObject()).put("notices",JSONArray())
            val approvedSources=listOf("source-a","source-b").map{id->f.verified.let{directory->
                E2eeDirectory.Verified(directory.ownerId,"project:$id",id,"project",directory.cryptoEpoch,
                    directory.securityEpoch,directory.keyId,directory.generation,directory.state,directory.checkpoint,
                    directory.recoveryKit,directory.recoveryCapsule,directory.devices.toMutableMap())
            }}
            fun referenceFor(content:JSONObject,eventId:String?=null):JSONObject{
                val keyId=if(eventId==null)"template-key" else "template-audit-key"
                val context=E2eeEnvelope.Context.fromJson(envelopeContext.toJson().put("keyId",keyId)
                    .put("objectId",if(eventId==null)templateScope else "template-audit:$eventId"))
                val protected=E2eeProtectedTemplateRecord.seal(content,sources,context,f.verified,approvedSources,
                    f.device,eventId,f.device::requireOpen)
                val objectId=protected.reference.getString("objectId")
                val outerContext=E2eeEnvelope.Context.fromJson(context.toJson().put("scopeId",f.scope)
                    .put("objectId",objectId).put("keyId","root-one").put("operationId","synthetic-template-file"))
                val outer=try{E2eeFiles.seal(E2eeEnvelope.importRoot(f.root),f.device.keys().signing.private,
                    outerContext,protected.bytes,"","application/json")}finally{protected.bytes.fill(0)}
                f.objects["shared-project\u0000$objectId"]=outer.manifest
                for(chunk in outer.chunks)f.objects["attachment\u0000${chunk.context.toJson().getString("objectId")}"]=chunk
                return protected.reference
            }
            val reference=referenceFor(protectedContent)
            val incompleteLineage=JSONObject(sources.toString()).put("sourceProjectIds",JSONArray(listOf(f.owner)))
            val incompleteRecord=JSONObject().put("format","genesis-protected-shared-template-v1")
                .put("lineage",incompleteLineage).put("capsules",JSONArray()).put("manifest",JSONObject())
                .put("chunks",JSONArray())
            reject("E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"){
                E2eeProtectedTemplateRecord.open(incompleteRecord,incompleteLineage,1,f.verified,f.device,
                    requireCurrent=f.device::requireOpen)
            }
            val event=JSONObject().put("objectTitle","Synthetic historical title")
            val auditReference=referenceFor(event,"event-one")
            val sourceHash="A".repeat(43)
            var previewReads=0
            var staleSource=false
            var staleSourceHash=false
            var requiresTemplateReview=false
            val preview=E2eeSignedMigrationTransport(f.device,f.verified,setOf("shared-project")){path,packet->
                if(path=="/source"){
                    if(requiresTemplateReview)error("E2EE_TEMPLATE_SOURCE_REVIEW_REQUIRED")
                    return@E2eeSignedMigrationTransport JSONObject().put("sourceHash","I".repeat(43))
                }
                assertEquals("/read",path)
                val command=E2eeCommands.verify(packet,f.device.keys().signing.public)
                assertEquals("product-context",command.get("action"))
                val request=command.getJSONObject("payload")
                val result=JSONObject().put("checkpointHash",command.get("checkpointHash"))
                    .put("directoryRevision",command.get("expectedRevision"))
                val page=JSONObject().put("projectId",f.owner).put("spaceId","space")
                        .put("templates",JSONArray(listOf(sources))).put("nextAfter",JSONObject.NULL)
                        .put("sourceCheckpoints",JSONArray(approvedSources.map{source->
                            JSONObject().put("projectId",source.resourceId).put("scopeId",source.scopeId)
                                .put("checkpointHash",source.checkpoint.hash)
                                .put("directoryRevision",source.checkpoint.revision + if(staleSource) 1 else 0)
                        }))
                if(request.getInt("protocol")==8){
                    val header=JSONObject().put("format","genesis-template-migration-review-v1")
                        .put("scopeId",f.scope).put("checkpointHash",command.get("checkpointHash"))
                        .put("directoryRevision",command.get("expectedRevision")).put("deviceId",f.device.deviceId)
                    val digest=MessageDigest.getInstance("SHA-256")
                    for(row in listOf(header,page)){
                        val bytes=E2eeCommands.canonical(row)
                        digest.update(ByteBuffer.allocate(4).putInt(bytes.size).array())
                        digest.update(bytes)
                    }
                    val expected=E2eeEnvelope.encode(digest.digest())
                    assertEquals(expected,request.get("reviewHash"))
                    result.put("templateMigrationReviewHash",expected)
                        .put("reviewedSourceHash",if(staleSourceHash) "E".repeat(43) else sourceHash)
                }else{
                    assertEquals(6,request.getInt("protocol"))
                    assertEquals("",request.get("after"))
                    previewReads++
                    result.put("templateMigrationPreview",page)
                }
            }
            val legacyRow=JSONObject().put("id","template").put("project_id",f.owner).put("space_id","space")
                .put("title","Private migration title").put("kind","task").put("project_count",1).put("task_count",0)
                .put("manifest_json",JSONObject().put("kind","task").put("projects",JSONArray(listOf(JSONObject())))
                    .put("tasks",JSONArray()).toString()).put("source_notices_json","[]")
            val wrapped=JSONObject().put("content",JSONObject(legacyRow.toString())).put("original",legacyRow)
                .put("execution","history-only")
            val captured=JSONObject().put("resourceId",f.owner).put("pathId","project.content")
                .put("tables",JSONObject().put("shared_templates",JSONArray(listOf(wrapped.toString()))))
            val migration=E2eeMigrationSourceContext(f.owner,f.scope,"project-migration",1,sourceHash,1)
            val provider=nativeTemplateMigrationPlanProvider(f.verified,f.device,f.device::requireOpen,
                preview::templateMigrationReview){id->approvedSources.single{it.resourceId==id}}
            val plan=runBlocking{
                val reviewed=requireNotNull(provider(migration))
                assertSame(reviewed,provider(migration))
                reviewed
            }
            assertEquals(1,previewReads)
            staleSource=true
            try{
                val freshProvider=nativeTemplateMigrationPlanProvider(f.verified,f.device,f.device::requireOpen,
                    preview::templateMigrationReview){id->approvedSources.single{it.resourceId==id}}
                reject("E2EE_DIRECTORY_CONFLICT"){runBlocking{freshProvider(migration)}}
            }finally{staleSource=false}
            staleSourceHash=true
            try{
                val freshProvider=nativeTemplateMigrationPlanProvider(f.verified,f.device,f.device::requireOpen,
                    preview::templateMigrationReview){error("Stale source reached directory opening")}
                reject("E2EE_SOURCE_CHANGED"){runBlocking{freshProvider(migration)}}
            }finally{staleSourceHash=false}
            runBlocking{
                assertEquals(E2eeMigrationStartSource("I".repeat(43)),preview.startSource())
                requiresTemplateReview=true
                val reviewed=preview.templateMigrationReview()
                assertEquals(E2eeMigrationStartSource(sourceHash,reviewed.reviewHash),preview.startSource())
            }
            val staged=plan.project(captured,migration,"project.content").single()
            try{
                val projected=JSONObject(captured.getJSONObject("tables").getJSONArray("shared_templates").getString(0))
                val projectedRow=projected.getJSONObject("content")
                assertEquals("",projectedRow.getString("title"))
                assertEquals("Private migration title",projected.getJSONObject("original").getString("title"))
                val stagedReference=JSONObject(projectedRow.getString("manifest_json"))
                assertEquals(staged.objectId,stagedReference.getString("objectId"))
                val restored=E2eeProtectedTemplateRecord.decode(stagedReference,
                    E2eeScopeClient.Opened(staged.bytes,staged.filename,staged.mediaType,1))
                assertEquals("Private migration title",E2eeProtectedTemplateRecord.open(restored,sources,1,
                    f.verified,f.device,requireCurrent=f.device::requireOpen).getString("title"))
            }finally{staged.bytes.fill(0)}
            reject("E2EE_SOURCE_CHANGED"){plan.project(captured,
                E2eeMigrationSourceContext(f.owner,f.scope,"project-migration",1,"B".repeat(43),1),"project.content")}
            val batch=client.productTemplateReadBatch(f.owner,"space",listOf("template"))
            assertTrue(E2eeProductJson.same(protectedContent,client.openProductProtectedTemplate(batch,"template",1,reference,null)))
            assertTrue(E2eeProductJson.same(event,client.openProductProtectedTemplate(batch,"template",1,auditReference,"event-one")))
            reject("E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"){client.openProductProtectedTemplate(batch,"template",1,auditReference,"different-event")}
            val opened=client.openProductProtectedTemplate("template",f.owner,"space",1,reference)
            assertTrue(E2eeProductJson.same(protectedContent,opened))
            val changed=JSONObject(reference.toString()).put("sha256","A".repeat(43))
            reject("E2EE_PROTECTED_TEMPLATE_INVALID"){client.openProductProtectedTemplate("template",f.owner,"space",1,changed)}
            sources.put("sourceProjectIds",JSONArray(listOf("source-a","source-c")))
            reject("E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH"){client.openProductProtectedTemplate("template",f.owner,"space",1,reference)}
            sources.put("sourceProjectIds",JSONArray(listOf("source-a","source-b")))
            stale=true
            reject("E2EE_DIRECTORY_CONFLICT"){client.readProductTemplateSources("template",f.owner,"space")}
            assertEquals(0,f.writes)
        }finally{f.device.vault.lock()}
    }

    @Test fun protectedAuditRekeyKeepsTheExactEventAndCurrentRecipientIntersection() {
        val f = Fixture(kind = "project")
        val owner = f.device
        val removed = Device("synthetic-member", Memory(), deviceId = "removed-device")
        val keys = E2eeKeys.publicKeys(removed.keys())
        val eventId = "event-one"
        val lineage = JSONObject().put("templateId", "template-one").put("projectId", f.owner)
            .put("spaceId", "space").put("sourceProjectIds", JSONArray(listOf("source")))
        val details = JSONObject().put("objectTitle", "Synthetic history")
        val library = f.verified
        val source = E2eeDirectory.Verified("independent-source-owner", "project:source", "source", "project",
            library.cryptoEpoch, library.securityEpoch, library.keyId, library.generation, library.state,
            library.checkpoint, library.recoveryKit, library.recoveryCapsule, library.devices.toMutableMap())
        for (directory in listOf(library, source)) {
            directory.devices[removed.deviceId] = E2eeDirectory.Device(removed.deviceId, removed.ownerId, "reader",
                keys.getString("signingKey"), keys.getString("receivingKey"), false, JSONObject())
        }
        fun context(revision: Long, objectId: String = "template-audit:$eventId") =
            E2eeEnvelope.Context.fromJson(JSONObject().put("cryptoProtocol", 1).put("suite", E2eeEnvelope.SUITE)
                .put("ownerId", f.owner).put("scopeId", "template:template-one").put("domain", "shared-project")
                .put("objectId", objectId).put("schemaVersion", 1).put("dataGeneration", 1).put("writerProtocol", 9)
                .put("cryptoEpoch", revision).put("securityEpoch", 1).put("revision", revision)
                .put("keyId", "template-key-$revision").put("deviceId", owner.deviceId).put("operationId", "rekey-$revision"))
        val owned=mutableListOf<E2eeProtectedTemplateRecord.Sealed>()
        fun file(sealed:E2eeProtectedTemplateRecord.Sealed)=E2eeScopeClient.Opened(sealed.bytes,"","application/json",1)
        fun decode(sealed: E2eeProtectedTemplateRecord.Sealed, revision: Long): JSONObject {
            owned.add(sealed)
            assertEquals(revision, E2eeProtectedTemplateRecord.referenceRevision(sealed.reference))
            if (revision > 1) reject("E2EE_PROTECTED_TEMPLATE_INVALID") {
                val altered = JSONObject(sealed.reference.toString()).put("revision", revision + 1)
                E2eeProtectedTemplateRecord.decode(altered, file(sealed))
            }
            return E2eeProtectedTemplateRecord.decode(sealed.reference, file(sealed))
        }

        try {
            val sealedOriginal=E2eeProtectedTemplateRecord.seal(details,lineage,context(1),library,listOf(source),owner,eventId,owner::requireOpen)
            val original=decode(sealedOriginal,1)
            assertTrue(E2eeProductJson.same(details, E2eeProtectedTemplateRecord.open(original, lineage, 1, library,
                removed, eventId, removed::requireOpen)))
            source.devices.getValue(removed.deviceId).revoked = true
            reject("E2EE_TEMPLATE_SOURCE_CONTEXT_MISMATCH") {
                E2eeProtectedTemplateRecord.rekey(original, lineage, 1, library, context(2, "template-audit:event-two"),
                    library, listOf(source), owner, eventId, owner::requireOpen)
            }
            val sealedReplacement=E2eeProtectedTemplateRecord.rekey(original,lineage,1,library,context(2),
                library,listOf(source),owner,eventId,owner::requireOpen)
            val replacement=decode(sealedReplacement,2)
            val reviewHash = E2eeProtectedTemplateRecord.verifyRekey(original, replacement, lineage, 1, library, library, listOf(source),
                owner, eventId, owner::requireOpen)
            val rosterDevice = E2eeKeys.publicKeys(owner.keys()).put("deviceId", owner.deviceId).put("userId", owner.ownerId)
            val expectedRoster = JSONObject().put("format", "genesis-protected-template-roster-v1")
                .put("templateId", "template-one").put("scopeId", f.scope).put("devices", JSONArray(listOf(rosterDevice)))
            assertEquals(E2eeEnvelope.encode(MessageDigest.getInstance("SHA-256").digest(E2eeCommands.canonical(expectedRoster))),
                reviewHash)
            val priorFile=E2eeProtectedTemplateRecord.ReviewFile(sealedOriginal.reference,file(sealedOriginal))
            val nextFile=E2eeProtectedTemplateRecord.ReviewFile(sealedReplacement.reference,file(sealedReplacement))
            val prepared=E2eeProtectedTemplateRecord.prepareRekeyFile(priorFile,lineage,library,context(2),library,listOf(source),
                owner,reviewHash,eventId,owner::requireOpen)
            owned.add(prepared)
            assertNotEquals(sealedReplacement.reference.get("sha256"),prepared.reference.get("sha256"))
            val preparedFile=E2eeProtectedTemplateRecord.ReviewFile(prepared.reference,file(prepared))
            val preparedProof=E2eeProtectedTemplateRecord.verifyRekeyFiles(priorFile,preparedFile,lineage,library,library,listOf(source),
                owner,reviewHash,eventId,owner::requireOpen)
            assertEquals(prepared.reference.get("sha256"),preparedProof.getJSONObject("successor").get("sha256"))
            val proof=E2eeProtectedTemplateRecord.verifyRekeyFiles(priorFile,nextFile,lineage,library,library,listOf(source),
                owner,reviewHash,eventId,owner::requireOpen)
            assertEquals(sealedOriginal.reference.get("sha256"),proof.getJSONObject("previous").get("sha256"))
            assertEquals(sealedReplacement.reference.get("sha256"),proof.getJSONObject("successor").get("sha256"))
            assertEquals(eventId,proof.get("eventId"))
            val binding=JSONObject(proof.toString()).apply{remove("fingerprint")}
            assertEquals(E2eeMembershipAtomicContract.digest(binding),proof.get("fingerprint"))
            val planHash="A".repeat(43)
            val templateId=lineage.getString("templateId")
            val directories=JSONArray(listOf(library,source).map{directory->
                JSONObject().put("projectId",directory.resourceId).put("scopeId",directory.scopeId).put("ownerId",directory.ownerId)
                    .put("generation",directory.generation).put("directoryRevision",directory.checkpoint.revision)
                    .put("checkpointHash",directory.checkpoint.hash)
            })
            val plan=JSONObject().put("templateId",templateId).put("libraryScopeId",library.scopeId)
                .put("revision",1).put("payloadHash",planHash).put("priorRosterHash",planHash).put("nextRosterHash",reviewHash)
                .put("directories",directories).put("auditEventIds",JSONArray().put(eventId))
            val membership=JSONObject().put("intentId","template-membership").put("planHash",planHash)
                .put("rosterChangesHash",planHash).put("templatePlans",JSONArray().put(plan))
            val originals=JSONObject().put("templateRecords",JSONArray().put(JSONObject().put("templateId",templateId)
                .put("libraryScopeId",library.scopeId).put("revision",1).put("payloadHash",planHash).put("reference",JSONObject.NULL)))
                .put("auditRecords",JSONArray().put(JSONObject().put("templateId",templateId).put("eventId",eventId)
                    .put("libraryScopeId",library.scopeId).put("reference",sealedOriginal.reference)))
            val upload=JSONObject().put("scopeId",library.scopeId).put("objectId",sealedReplacement.reference.getString("objectId"))
                .put("revision",1).put("payloadHash",planHash)
            val uploads=JSONArray().put(upload)
            val proofs=JSONArray().put(proof)
            fun ownerReview(input:JSONObject,files:JSONArray,uploaded:JSONArray)=
                E2eeMembershipAtomicReview.templateOwnerReviewFingerprint(input,originals,files,JSONArray(),uploaded){
                    error("Unexpected prepared product update")
                }
            val ownerReviewHash=ownerReview(membership,proofs,uploads)
            val otherIntent=JSONObject(membership.toString()).put("intentId","other-intent")
            assertNotEquals(ownerReviewHash,ownerReview(otherIntent,proofs,uploads))
            val otherUpload=JSONObject(upload.toString()).put("payloadHash",sealedReplacement.reference.getString("sha256"))
            assertNotEquals(ownerReviewHash,ownerReview(membership,proofs,JSONArray().put(otherUpload)))
            reject("E2EE_MEMBERSHIP_REVIEW_MISMATCH") {
                ownerReview(membership,JSONArray(),uploads)
            }
            reject("E2EE_MEMBERSHIP_REVIEW_MISMATCH") {
                ownerReview(membership,proofs,JSONArray())
            }
            reject("E2EE_PROTECTED_TEMPLATE_INVALID"){
                val replaced=E2eeProtectedTemplateRecord.ReviewFile(sealedReplacement.reference,file(sealedOriginal))
                E2eeProtectedTemplateRecord.verifyRekeyFiles(priorFile,replaced,lineage,library,library,listOf(source),
                    owner,reviewHash,eventId,owner::requireOpen)
            }
            assertTrue(E2eeProductJson.same(details, E2eeProtectedTemplateRecord.open(replacement, lineage, 2, library,
                owner, eventId, owner::requireOpen)))
            reject("E2EE_TEMPLATE_KEY_UNAVAILABLE") {
                E2eeProtectedTemplateRecord.open(replacement, lineage, 2, library, removed, eventId, removed::requireOpen)
            }
            val changed = decode(E2eeProtectedTemplateRecord.seal(JSONObject().put("objectTitle", "Changed history"),
                lineage, context(2), library, listOf(source), owner, eventId, owner::requireOpen), 2)
            reject("E2EE_TEMPLATE_REKEY_CONTENT_CHANGED") {
                E2eeProtectedTemplateRecord.verifyRekey(original, changed, lineage, 1, library, library, listOf(source),
                    owner, eventId, owner::requireOpen)
            }
        } finally {
            owned.forEach{it.bytes.fill(0)}
            owner.vault.lock()
            removed.vault.lock()
        }
    }

    @Test fun restartRetriesExactCiphertextAfterLostAcknowledgement() {
        val f = Fixture(crashAtWrite = 1); var client = f.client(); client.refresh()
        client.prepare("workspace", "one", "PRIVATE OFFLINE EDIT".toByteArray(), 0)
        assertEquals(0, f.writes); assertFalse(f.storage.rows.values.any { it.envelope.toJson().toString().contains("PRIVATE OFFLINE") })
        reject("SYNTHETIC_PROCESS_DEATH") { client.flush("workspace", "one") }
        val old = requireNotNull(f.lastPut).toString(); client = f.reopen(); client.refresh()
        assertEquals("PRIVATE OFFLINE EDIT", client.readDraft("workspace", "one")!!.toString(Charsets.UTF_8))
        assertEquals(1L, client.flush("workspace", "one")); assertEquals(2, f.writes)
        assertTrue(f.receipts.values.any { it.get("payloadHash") == E2eeCommands.hash(JSONObject(old).getJSONObject("command")) })
        assertEquals("PRIVATE OFFLINE EDIT", client.read("workspace", "one")!!.bytes.toString(Charsets.UTF_8))
    }
    @Test fun fullStorageAndLockCannotAcceptOrLoseDrafts() {
        val f = Fixture(); val client = f.client(); client.refresh(); f.storage.full = true
        reject("SYNTHETIC_DISK_FULL") { client.prepare("diary", "one", byteArrayOf(1), 0) }; assertEquals(0, f.writes)
        f.storage.full = false; client.prepare("diary", "one", byteArrayOf(1), 0)
        reject("E2EE_PENDING_SAVE_REQUIRED") { client.prepare("diary", "one", byteArrayOf(2), 0) }
        f.device.vault.lock(); reject("E2EE_UNLOCK_REQUIRED") { client.flush("diary", "one") }; assertEquals(0, f.writes)
        val reopened = f.reopen(); reopened.refresh(); assertArrayEquals(byteArrayOf(1), reopened.readDraft("diary", "one"))
    }
    @Test fun signedRotationFloorRejectsCurrentEpochRollbackWithoutLocalFloor() {
        val f = Fixture(); val client = f.client(); client.refresh()
        for (expected in 0L..1L) { client.prepare("workspace", "one", "version-${expected + 1}".toByteArray(), expected); client.flush("workspace", "one") }
        val original = f.objects.getValue("workspace\u0000one"); val root = f.rotate(); client.refresh(); f.clearFloors()
        reject("E2EE_OBJECT_CONFLICT") { client.prepare("workspace", "one", "STALE".toByteArray(), 0) }
        val stale = E2eeFiles.seal(E2eeEnvelope.importRoot(root), f.device.keys().signing.private,
            E2eeEnvelope.Context.fromJson(original.context.toJson().put("cryptoEpoch", 2).put("securityEpoch", 2).put("keyId", "root-two").put("revision", 1).put("operationId", "stale")),
            "STALE BUT AUTHENTIC".toByteArray(), "", "application/json")
        f.objects["workspace\u0000one"] = stale.manifest
        reject("E2EE_REMOTE_ROLLBACK") { client.read("workspace", "one") }
    }
    @Test fun rebaseRetainsMetadataAndBlocksDelayedOriginalAfterCrash() {
        val f = Fixture(crashBeforePut = true, crashAfterCancel = true); var client = f.client(); client.refresh()
        client.prepare("attachment", "photo", "SYNTHETIC IMAGE".toByteArray(), 0, "private.png", "image/png")
        reject("SYNTHETIC_PROCESS_DEATH") { client.flush("attachment", "photo") }; val original = requireNotNull(f.lastPut)
        f.rotate(); client.refresh(); reject("SYNTHETIC_PROCESS_DEATH") { client.rebase("attachment", "photo", 0) }
        client = f.reopen(); client.refresh(); assertEquals("rebased", client.rebase("attachment", "photo", 0))
        assertEquals(true, f.command(original).getBoolean("cancelled")); client.flush("attachment", "photo")
        val opened = client.read("attachment", "photo")!!
        assertEquals("private.png", opened.filename); assertEquals("image/png", opened.mediaType); assertEquals("SYNTHETIC IMAGE", opened.bytes.toString(Charsets.UTF_8))
        assertFalse(f.storage.rows.values.any { it.envelope.toJson().toString().contains("private.png") })
    }
    @Test fun signedExistenceAndHistoricalAuthenticitySurviveCleanFloor() {
        val f = Fixture(); val client = f.client(); client.refresh(); client.prepare("diary", "one", "HISTORY".toByteArray(), 0); client.flush("diary", "one")
        val original = f.objects.getValue("diary\u0000one"); f.rotate(); client.refresh(); f.clearFloors()
        assertEquals("HISTORY", client.read("diary", "one")!!.bytes.toString(Charsets.UTF_8)); f.clearFloors()
        f.objects.remove("diary\u0000one"); reject("E2EE_REMOTE_ROLLBACK") { client.read("diary", "one") }
        f.objects["diary\u0000one"] = E2eeEnvelope.seal(E2eeEnvelope.importRoot(f.root), f.device.keys().signing.private,
            E2eeEnvelope.Context.fromJson(original.context.toJson().put("operationId", "forged")), "FORGED LATER".toByteArray())
        reject("E2EE_REMOTE_ROLLBACK") { client.read("diary", "one") }
    }
    @Test fun offlineUnlockPreservesDraftAndAcceptsNewEditsWithoutNetwork() {
        val f=Fixture();var client=f.client();client.refresh();client.prepare("diary","one","SAVED BEFORE OFFLINE".toByteArray(),0)
        client=f.reopen();f.online=false;val requests=f.network
        assertEquals("SAVED BEFORE OFFLINE",client.readDraft("diary","one")!!.toString(Charsets.UTF_8))
        client.hydrateOffline();client.prepare("diary","two","NEW OFFLINE DRAFT".toByteArray(),0)
        assertEquals("NEW OFFLINE DRAFT",client.readDraft("diary","two")!!.toString(Charsets.UTF_8));assertEquals(requests,f.network)
        reject("E2EE_REFRESH_REQUIRED"){client.flush("diary","two")};assertEquals(requests,f.network)
    }
    @Test fun repeatedOfflineEditsSurvivePendingUploadRestartAndFullDisk() {
        val f=Fixture(crashAtWrite=1);var client=f.client();client.refresh();var editor=E2eeEditorQueue(f.device,client,f.scope,"diary","one")
        val first=editor.stage("FIRST EDIT".toByteArray(),null,0);editor.stage("SECOND EDIT".toByteArray(),first,0)
        reject("SYNTHETIC_PROCESS_DEATH"){editor.flush()}
        val previous=editor.load()!!;editor.stage("THIRD EDIT WHILE PENDING".toByteArray(),previous.serial,0)
        f.storage.full=true;val saved=editor.load()!!;reject("SYNTHETIC_DISK_FULL"){editor.stage("MUST NOT REPLACE".toByteArray(),saved.serial,0)};f.storage.full=false
        client=f.reopen();client.hydrateOffline();editor=E2eeEditorQueue(f.device,client,f.scope,"diary","one")
        assertEquals("THIRD EDIT WHILE PENDING",editor.load()!!.bytes.toString(Charsets.UTF_8));client.refresh();assertEquals(2L,editor.flush())
        assertEquals("THIRD EDIT WHILE PENDING",client.read("diary","one")!!.bytes.toString(Charsets.UTF_8));assertFalse(editor.load()!!.pending)
    }
    @Test fun newEditDuringAcknowledgementIsRetainedAndStaleTabCannotOverwriteIt() {
        val f=Fixture();val client=f.client();client.refresh();val editor=E2eeEditorQueue(f.device,client,f.scope,"diary","one")
        val oldSerial=editor.stage("INITIAL".toByteArray(),null,0);var edited=false
        f.onCommandResult={packet->if(!edited&&packet.getJSONObject("command").getJSONObject("payload").getJSONObject("envelope").getJSONObject("context").getString("domain")=="diary"){
            edited=true;val saved=editor.load()!!;editor.stage("EDIT DURING ACK".toByteArray(),saved.serial,saved.remoteRevision)
        }}
        assertEquals(2L,editor.flush());assertEquals("EDIT DURING ACK",client.read("diary","one")!!.bytes.toString(Charsets.UTF_8))
        val second=E2eeEditorQueue(f.device,client,f.scope,"diary","one");reject("E2EE_LOCAL_CONFLICT"){second.stage("STALE TAB".toByteArray(),oldSerial,0)}
    }
    @Test fun crashBetweenScopeReceiptAndEditorCommitNeedsNoSecondRemoteWrite() {
        val f=Fixture();val client=f.client();client.refresh();val editor=E2eeEditorQueue(f.device,client,f.scope,"diary","one")
        editor.stage("PRIVATE FINAL EDIT".toByteArray(),null,0);var crashed=false
        f.storage.beforeCommit={changes->if(f.writes==2&&!crashed&&changes.any{it.value?.envelope?.context?.toJson()?.getString("objectId")?.startsWith("editor:")==true}){
            crashed=true;error("SYNTHETIC_PROCESS_DEATH")
        }}
        reject("SYNTHETIC_PROCESS_DEATH"){editor.flush()};assertTrue(client.localJob("diary","one")!!.complete)
        val writes=f.writes;assertEquals(1L,editor.flush());assertEquals(writes,f.writes);assertFalse(editor.load()!!.pending)
    }
    @Test fun missingDurableKeyBlocksNewEditorSaveAndRetainsPreviousSnapshot() {
        val f=Fixture();val client=f.client();client.refresh();val editor=E2eeEditorQueue(f.device,client,f.scope,"diary","one")
        val serial=editor.stage("PRESERVED".toByteArray(),null,0);f.device.durable=false
        reject("E2EE_DEVICE_KEY_UNAVAILABLE"){editor.stage("UNSAFE".toByteArray(),serial,0)};assertEquals("PRESERVED",editor.load()!!.bytes.toString(Charsets.UTF_8))
    }
    @Test fun actualRebasedRevisionWinsIfAnotherWorkerCompletesBeforeRebaseCall() {
        val f=Fixture(crashBeforePut=true);val client=f.client();client.refresh();val editor=E2eeEditorQueue(f.device,client,f.scope,"diary","one")
        editor.stage("LOCAL EDIT".toByteArray(),null,0);reject("SYNTHETIC_PROCESS_DEATH"){editor.flush()}
        val context=requireNotNull(f.lastPut).getJSONObject("command").getJSONObject("payload").getJSONObject("envelope").getJSONObject("context")
            .put("domain","diary").put("objectId","one").put("revision",5).put("operationId","other-device-head")
        val remote=E2eeFiles.seal(E2eeEnvelope.importRoot(f.root),f.device.keys().signing.private,E2eeEnvelope.Context.fromJson(context),"OTHER EDIT".toByteArray(),"","application/json")
        f.objects["diary\u0000one"]=remote.manifest;for(chunk in remote.chunks)f.objects["attachment\u0000${chunk.context.toJson().getString("objectId")}"]=chunk
        var interleaved=false
        f.storage.beforeGet={key->if(!interleaved&&f.storage.rows[key]?.envelope?.context?.toJson()?.getString("objectId")?.startsWith("editor:")==true){
            interleaved=true;val job=client.localJob("diary","one")!!;client.rebase("diary","one",5,originId=job.originId);client.flush("diary","one",job.originId)
        }}
        assertEquals("already-confirmed",editor.rebasePending(5));val saved=editor.load()!!;assertEquals(6L,saved.remoteRevision);assertFalse(saved.pending)
        editor.stage("NEXT".toByteArray(),saved.serial,6)
    }
    @Test fun crossScopeOrDeviceQueueIsRejectedBeforeAcceptingPrivateText() {
        val f=Fixture();val client=f.client()
        reject("E2EE_SCOPE_BINDING_MISMATCH"){E2eeEditorQueue(f.device,client,"project:foreign","mindmap","one")}
        reject("E2EE_SCOPE_BINDING_MISMATCH"){E2eeEditorQueue(Device(f.owner,Memory()),client,f.scope,"mindmap","one")}
        assertTrue(f.storage.rows.isEmpty());assertEquals(0,f.writes)
    }
    @Test fun verifiedRemoteUpdateCanReconcileCleanAndUnpreparedDirtyEditor() {
        for(dirty in listOf(false,true)){
            val f=Fixture();val client=f.client();client.refresh();val editor=E2eeEditorQueue(f.device,client,f.scope,"diary","one")
            editor.stage("INITIAL".toByteArray(),null,0);editor.flush();var saved=editor.load()!!
            if(dirty){editor.stage("UNSENT".toByteArray(),saved.serial,1);saved=editor.load()!!}
            client.prepare("diary","one","REMOTE UPDATE".toByteArray(),1);client.flush("diary","one");client.read("diary","one")
            if(dirty)reject("E2EE_OBJECT_CONFLICT"){editor.flush()}
            saved=editor.load()!! // Failed preparation still retains its durable origin.
            reject("E2EE_VERIFIED_REMOTE_REQUIRED"){editor.reconcile("UNVERIFIED".toByteArray(),saved.serial,3)}
            val retained=f.storage.rows.size
            editor.reconcile((if(dirty)"MERGED LOCAL AND REMOTE" else "REMOTE UPDATE").toByteArray(),saved.serial,2,cache=!dirty)
            assertTrue(f.storage.rows.size>retained);saved=editor.load()!!;assertEquals(2L,saved.remoteRevision);assertEquals(dirty,saved.pending)
            if(!dirty)editor.stage("NEXT EDIT".toByteArray(),saved.serial,2)
            assertEquals(3L,editor.flush())
        }
    }
    @Test fun reconciliationCanConsumeOlderCompletedReceiptWithoutDowngradingNewBase() {
        val f=Fixture();val client=f.client();client.refresh();val editor=E2eeEditorQueue(f.device,client,f.scope,"diary","one")
        editor.stage("LOCAL A".toByteArray(),null,0);var crashed=false
        f.storage.beforeCommit={changes->if(f.writes==2&&!crashed&&changes.any{it.value?.envelope?.context?.toJson()?.getString("objectId")?.startsWith("editor:")==true}){
            crashed=true;error("SYNTHETIC_PROCESS_DEATH")
        }}
        reject("SYNTHETIC_PROCESS_DEATH"){editor.flush()};assertTrue(client.localJob("diary","one")!!.complete)
        val original=f.objects.getValue("diary\u0000one")
        val remote=E2eeFiles.seal(E2eeEnvelope.importRoot(f.root),f.device.keys().signing.private,
            E2eeEnvelope.Context.fromJson(original.context.toJson().put("revision",2).put("operationId","remote-after-crash")),"REMOTE B".toByteArray(),"","application/json")
        f.objects["diary\u0000one"]=remote.manifest;for(chunk in remote.chunks)f.objects["attachment\u0000${chunk.context.toJson().getString("objectId")}"]=chunk
        client.read("diary","one");val saved=editor.load()!!;editor.reconcile("MERGED A AND B".toByteArray(),saved.serial,2)
        assertEquals(3L,editor.flush());assertEquals(3L,editor.load()!!.remoteRevision)
        assertEquals("MERGED A AND B",client.read("diary","one")!!.bytes.toString(Charsets.UTF_8))
    }
}
