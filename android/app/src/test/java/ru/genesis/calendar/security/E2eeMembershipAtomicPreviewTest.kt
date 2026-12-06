package ru.genesis.calendar.security

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class E2eeMembershipAtomicPreviewTest {
    @Test
    fun protectedRotationReviewBindsTheSameRosterAndManifestAsWeb() {
        val planHash="A".repeat(43)
        val reviewFingerprint=E2eeEnvelope.encode(ByteArray(32){1})
        val scope=JSONObject("""{"scopeId":"project:library","ownerId":"owner-library","resourceId":"library","kind":"project",
            "generation":1,"directoryRevision":2,"checkpointHash":"$planHash","cryptoEpoch":2,"securityEpoch":2,
            "roles":[{"deviceId":"owner-device","userId":"owner-library","role":"owner"}],
            "manifest":{"manifestHash":"$planHash","objectCount":4}}""")
        val fingerprint=E2eeMembershipAtomicPreview.templateRotationReviewFingerprint(planHash,reviewFingerprint,listOf(scope))
        assertEquals("DOzogI9cEF3CGBEfahfGFRFZFrTWD1EiN-7umROmF3g",fingerprint)
        scope.getJSONObject("manifest").put("objectCount",5)
        assertNotEquals(fingerprint,E2eeMembershipAtomicPreview.templateRotationReviewFingerprint(planHash,reviewFingerprint,listOf(scope)))
    }

    @Test
    fun preparationConsentBindsPredecessorsAndProjectedRolesAcrossClients() {
        val hash = "A".repeat(43)
        val input = JSONObject("""{
            "planHash":"$hash", "rosterChangesHash":"$hash",
            "templatePlans":[{"templateId":"template-1","revision":2}],
            "templateRecords":[{"templateId":"template-1","reference":{"objectId":"head-1"}}],
            "auditRecords":[{"templateId":"template-1","eventId":"audit-1","reference":{"objectId":"audit-file-1"}}],
            "scopePlans":[{"scopeId":"project:p1","roles":[{"deviceId":"device-1","role":"reader"}],"manifest":{"objectCount":4}}]
        }""")
        val fingerprint = E2eeMembershipAtomicReview.templatePreparationFingerprint(input)
        assertEquals("YFGsQFbevZt-PUNg-qsKoLyCXD9gTiPEfOQer9WcZf4", fingerprint)
        val scope = input.getJSONArray("scopePlans").getJSONObject(0)
        scope.getJSONObject("manifest").put("objectCount", 5)
        assertEquals(fingerprint, E2eeMembershipAtomicReview.templatePreparationFingerprint(input))
        scope.getJSONArray("roles").getJSONObject(0).put("role", JSONObject.NULL)
        assertNotEquals(fingerprint, E2eeMembershipAtomicReview.templatePreparationFingerprint(input))
    }

    @Test
    fun signedTemplatePreviewHasAnIndependentCursorAndChecksKnownProjects() {
        val hash = E2eeEnvelope.encode(ByteArray(32))
        val alternateHash = E2eeEnvelope.encode(ByteArray(32) { 1 })
        val directory = JSONObject()
            .put("projectId", "stage-project")
            .put("scopeId", "project:stage-project")
            .put("ownerId", "stage-owner")
            .put("generation", 1)
            .put("directoryRevision", 1)
            .put("checkpointHash", hash)
        val anchor = JSONObject(directory.toString()).apply { remove("projectId") }
            .put("resourceId", "stage-project")
            .put("kind", "project")
            .put("entityId", "project:stage-project")
            .put("revision", 1)
            .put("payloadHash", hash)
            .put("productIndexHash", hash)
        val operation = JSONObject().put("kind", "project-remove")
            .put("projectId", "stage-project").put("userId", "stage-member")
        val plan = JSONObject()
            .put("format", "genesis-membership-atomic-plan-v2")
            .put("actorId", "stage-owner")
            .put("intentId", "stage-intent")
            .put("spaceId", "stage-space")
            .put("reviewFingerprint", hash)
            .put("scopeIds", JSONArray().put("project:stage-project"))
            .put("pages", JSONArray().put(E2eeMembershipAtomicContract.pageRef(0,
                JSONObject().put("kind", "operation").put("items", JSONArray().put(operation))))
                .put(E2eeMembershipAtomicContract.pageRef(1,
                    JSONObject().put("kind", "anchors").put("items", JSONArray().put(anchor)))))
        val planHash = E2eeMembershipAtomicContract.digest(plan)
        assertEquals("DqjChdAPX2Y-iwPPhO2k8dmE7DjP9qDPo9bs71U6QhE",
            E2eeMembershipAtomicContract.changeHash(plan, alternateHash))
        val consent = JSONObject().put("intentId","stage-intent").put("planHash",planHash)
            .put("rosterChangesHash",hash).put("reviewFingerprint",alternateHash)
        val signed = JSONObject().put("protocol",1).put("ownerId","another-owner").put("scopeId","project:stage-source")
            .put("deviceId","source-device").put("action","membership-template-owner-consent").put("expectedRevision",1)
            .put("checkpointHash",hash).put("securityEpoch",1).put("operationId","source-consent").put("payload",consent)
        val consentPage = JSONObject().put("kind","template-consents")
            .put("items",JSONArray().put(JSONObject().put("command",signed).put("signature","A".repeat(86))))
        val packetBindings = E2eeMembershipAtomicContract.PacketBindings(plan)
        packetBindings.packetPage(consentPage)
        assertThrows(IllegalStateException::class.java) { packetBindings.packetPage(consentPage) }
        val changes = JSONArray().put(JSONObject().put("templateId", "stage-template")
            .put("priorRosterHash", hash).put("nextRosterHash", alternateHash))
        val rosterChangesHash = E2eeMembershipAtomicContract.digest(JSONObject()
            .put("format", "genesis-membership-template-roster-changes-v1").put("changes", changes))
        assertEquals("kb_oLqfmqPaa-J6yw3Mr5kDb-CldOEebwBy0Yekog5E", rosterChangesHash)
        val request = JSONObject().put("intentId", "stage-intent").put("planHash", planHash)
            .put("after", 2).put("templateReview", true).put("rosterChangesHash", rosterChangesHash)
        assertEquals(true, E2eeMembershipAtomicContract.stagingPayload("membership-atomic-preview", request).get("templateReview"))
        val invalidRequest = JSONObject(request.toString()).put("templateReview", false)
            .apply { remove("rosterChangesHash") }
        assertThrows(IllegalArgumentException::class.java) {
            E2eeMembershipAtomicContract.stagingPayload("membership-atomic-preview", JSONObject(request.toString())
                .apply { remove("rosterChangesHash") })
        }
        assertThrows(IllegalStateException::class.java) {
            E2eeMembershipAtomicContract.stagingPayload("membership-atomic-preview", invalidRequest)
        }
        val scopeRequest = JSONObject(request.toString()).put("templateReview", "scope-plans")
            .apply { remove("rosterChangesHash") }
        assertEquals("scope-plans", E2eeMembershipAtomicContract.stagingPayload("membership-atomic-preview", scopeRequest).get("templateReview"))
        scopeRequest.put("after", 5002)
        assertThrows(IllegalStateException::class.java) {
            E2eeMembershipAtomicContract.stagingPayload("membership-atomic-preview", scopeRequest)
        }
        val source = JSONObject(directory.toString()).put("projectId", "stage-source")
            .put("scopeId", "project:stage-source").put("ownerId", "another-owner")
        val row = JSONObject().put("templateId", "stage-template").put("libraryScopeId", "project:stage-project")
            .put("revision", 2).put("payloadHash", hash).put("priorRosterHash", hash)
            .put("nextRosterHash", alternateHash).put("directories", JSONArray().put(directory).put(source))
            .put("auditEventIds",JSONArray().put("existing-audit"))
        val page = JSONObject().put("intentId", "stage-intent").put("planHash", planHash)
            .put("changeHash", E2eeMembershipAtomicContract.changeHash(plan))
            .put("rosterChangesHash", rosterChangesHash)
            .put("templatePlans", JSONArray().put(row)).put("next", 3)
        val anchors = mapOf("project:stage-project" to anchor)
        val checked = E2eeMembershipAtomicPreview.templatePage(page, plan, planHash, 2, anchors, rosterChangesHash)
        assertEquals(3, checked.getInt("next"))
        E2eeMembershipAtomicPreview.requireCompleteTemplateRosterChanges(checked.getJSONArray("templatePlans"), rosterChangesHash)
        val libraryRequest=JSONObject(request.toString()).put("templateReview","library-scope").put("after",0).put("templateId",row.get("templateId"))
        assertEquals("library-scope",E2eeMembershipAtomicContract.stagingPayload("membership-atomic-preview",libraryRequest).get("templateReview"))
        val libraryScope=JSONObject(source.toString()).apply{remove("projectId")}.put("kind","project").put("resourceId",source.get("projectId"))
            .put("cryptoEpoch",1).put("securityEpoch",1).put("manifest",JSONObject().put("manifestHash",hash).put("objectCount",4))
            .put("roles",JSONArray().put(JSONObject().put("deviceId","library-owner-device").put("userId",source.get("ownerId")).put("role","owner")))
        val libraryResponse=JSONObject(page.toString()).apply{remove("templatePlans");remove("next")}
            .put("templateId",row.get("templateId")).put("scopePlan",libraryScope)
        val externalTemplate=JSONObject(row.toString()).put("libraryScopeId",source.get("scopeId"))
        assertEquals(source.get("scopeId"),E2eeMembershipAtomicPreview.templateLibrary(libraryResponse,plan,externalTemplate,rosterChangesHash).get("scopeId"))
        val libraryOwner=source.getString("ownerId")
        val delegated=JSONObject(libraryRequest.toString())
            .put("libraryOwner",JSONObject().put("ownerId",libraryOwner).put("scopeId",source.get("scopeId")))
            .put("templateHash",E2eeMembershipAtomicContract.digest(externalTemplate))
        val signedRequest=JSONObject(signed.toString()).put("action","membership-atomic-preview")
            .put("scopeId","personal:stage-owner").put("ownerId","stage-owner").put("payload",JSONObject(delegated.toString()))
        delegated.put("authorization",JSONObject().put("command",signedRequest).put("signature","A".repeat(86)))
        val checkedRequest=E2eeMembershipAtomicPreview.templateLibraryRequest(delegated,libraryOwner)
        assertThrows(IllegalStateException::class.java){E2eeMembershipAtomicPreview.templateLibraryRequest(delegated,"someone-else")}
        val second=JSONObject(delegated.toString()).apply{remove("authorization")}.put("templateId","stage-template-2")
        val secondCommand=JSONObject(signedRequest.toString()).put("payload",JSONObject(second.toString()))
        second.put("authorization",JSONObject().put("command",secondCommand).put("signature","A".repeat(86)))
        val group=E2eeMembershipAtomicPreview.libraryRequestFile(listOf(second,delegated))
        val unpacked=E2eeMembershipAtomicPreview.readLibraryRequestFile(group,libraryOwner)
        assertEquals(listOf("stage-template","stage-template-2"),unpacked.map{it.getString("templateId")})
        assertEquals(delegated.toString(),E2eeMembershipAtomicPreview.libraryRequestFile(listOf(delegated)).toString())
        assertThrows(IllegalStateException::class.java){E2eeMembershipAtomicPreview.libraryRequestFile(listOf(delegated,delegated))}
        val changed=JSONObject(second.toString()).apply{remove("authorization");getJSONObject("libraryOwner").put("scopeId","project:another-library")}
        val changedCommand=JSONObject(secondCommand.toString()).put("payload",JSONObject(changed.toString()))
        changed.put("authorization",JSONObject().put("command",changedCommand).put("signature","A".repeat(86)))
        assertThrows(IllegalStateException::class.java){E2eeMembershipAtomicPreview.libraryRequestFile(listOf(delegated,changed))}
        val handoff=JSONObject(libraryResponse.toString()).put("template",externalTemplate)
            .put("recipientDeviceIds",JSONArray().put("library-owner-device"))
        assertEquals(source.get("scopeId"),E2eeMembershipAtomicPreview.templateLibraryHandoff(handoff,checkedRequest)
            .getJSONObject("scopePlan").get("scopeId"))
        handoff.getJSONObject("template").put("revision",3)
        assertThrows(IllegalStateException::class.java){E2eeMembershipAtomicPreview.templateLibraryHandoff(handoff,checkedRequest)}
        libraryScope.put("checkpointHash",alternateHash)
        assertThrows(IllegalStateException::class.java){
            E2eeMembershipAtomicPreview.templateLibrary(libraryResponse,plan,externalTemplate,rosterChangesHash)
        }
        val staleRow=JSONObject(row.toString()).put("templateId", "stage-template-b")
        staleRow.getJSONArray("directories").getJSONObject(1).put("directoryRevision", 2)
        val twoChanges=JSONArray(changes.toString()).put(JSONObject(changes.getJSONObject(0).toString())
            .put("templateId", "stage-template-b"))
        assertEquals(rosterChangesHash,E2eeMembershipAtomicPreview.templateRosterChangesDigest(JSONArray().put(row)))
        val twoChangesHash=E2eeMembershipAtomicContract.digest(JSONObject()
            .put("format", "genesis-membership-template-roster-changes-v1").put("changes", twoChanges))
        assertNotEquals(twoChangesHash,E2eeMembershipAtomicPreview.templateRosterChangesDigest(JSONArray().put(row)))
        assertThrows(IllegalStateException::class.java) {
            E2eeMembershipAtomicPreview.requireCompleteTemplateRosterChanges(JSONArray().put(row).put(staleRow), twoChangesHash)
        }
        assertThrows(IllegalStateException::class.java) {
            E2eeMembershipAtomicPreview.requireCompleteTemplateRosterChanges(JSONArray(), rosterChangesHash)
        }
        assertThrows(IllegalStateException::class.java) {
            E2eeMembershipAtomicPreview.templatePage(page, plan, planHash, 2, anchors, hash)
        }
        assertThrows(IllegalStateException::class.java) {
            E2eeMembershipAtomicPreview.templatePage(page, plan, planHash, 1, anchors)
        }
        directory.put("scopeId", "project:substitute")
        row.put("libraryScopeId", "project:substitute")
        assertThrows(IllegalStateException::class.java) {
            E2eeMembershipAtomicPreview.templatePage(page, plan, planHash, 2, anchors)
        }
    }
}
