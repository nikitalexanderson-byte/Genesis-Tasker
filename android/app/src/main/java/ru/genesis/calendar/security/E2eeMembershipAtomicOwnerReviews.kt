package ru.genesis.calendar.security

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Matching encrypted paged owner review store. Requests and consent are saved
 * and read back before network verification or key rotation, never applied. */
internal class E2eeMembershipAtomicOwnerReviews(private val account:E2eeProductAccount,private val peers:E2eeMembershipPeerPorts,
    private val openOwned:(JSONObject)->E2eeScopeClient,private val guard:()->Unit,
    private val reviewEffects:suspend (JSONObject,JSONObject,(Int)->JSONObject)->JSONObject){
    companion object {
        val prefixes=listOf("membership-atomic-owner-review:","membership-atomic-owner-part:","membership-atomic-owner-consent:","membership-atomic-owner-approval:")
        fun id(owner:String,fingerprint:String,kind:Int=0,suffix:String=""):String {
            E2eeKeys.technical(owner);E2eeEnvelope.decode(fingerprint,32)
            return prefixes[kind]+E2eeMembershipAtomicContract.digest(JSONObject().put("format","genesis-membership-atomic-owner-key-v2").put("ownerId",owner).put("fingerprint",fingerprint))+suffix
        }
        fun scopeSuffix(scope:String):String {E2eeKeys.technical(scope);return ":"+E2eeMembershipAtomicContract.digest(scope)}
    }
    private data class Stored(val value:JSONObject,val serial:Long)
    private val reviewMutex=Mutex()
    private fun current(){guard();account.requireOpen()}
    private fun invalid():Nothing=error("E2EE_MEMBERSHIP_REVIEW_MISMATCH")
    private fun same(a:Any,b:Any)=E2eeProductJson.same(a,b)
    private fun rows(value:JSONArray)=(0 until value.length()).map{value.getJSONObject(it)}
    private suspend fun rotationPlans(stager:E2eeMembershipAtomicStager,review:JSONObject):List<JSONObject>{
        val intent=review.getString("intentId")
        val plans=mutableListOf<JSONObject>()
        var after=0
        while(true){
            val page=stager.previewPage(intent,after,true);current()
            if(page.get("planHash")!=review.get("planHash")||page.get("changeHash")!=review.get("changeHash"))invalid()
            plans.addAll(rows(page.getJSONArray("scopePlans")))
            if(page.isNull("next"))break
            after=page.getInt("next")
        }
        val covered=plans.map{it.getString("scopeId")}.toMutableSet()
        if(covered.size!=plans.size)invalid()
        for(template in rows(review.getJSONArray("templatePlans")))if(covered.add(template.getString("libraryScopeId"))){
            plans.add(stager.templateLibraryPreview(intent,template,review.getString("rosterChangesHash")));current()
        }
        return plans.sortedBy{it.getString("scopeId")}
    }

    suspend fun prepareTemplateReview(context:Context,stager:E2eeMembershipAtomicStager,intentId:String,
        displayedPreparationFingerprint:String?=null,contributions:JSONArray=JSONArray(),approvalTarget:Pair<String,String>?=null,
        approvals:JSONArray=JSONArray(),rotationApprovals:JSONArray=JSONArray()):JSONObject {
        current()
        check(!account.offline){"E2EE_ONLINE_REQUIRED"}
        val review=stager.templatePreview(intentId);current()
        val templates=review.getJSONArray("templatePlans")
        if(templates.length()==0){
            check(displayedPreparationFingerprint==null){"E2EE_MEMBERSHIP_STALE"}
            return review.put("templateRecords",JSONArray()).put("auditRecords",JSONArray()).put("scopePlans",JSONArray())
                .put("approvalScopes",JSONArray()).put("preparationFingerprint",JSONObject.NULL)
        }
        val directories=E2eeMembershipAtomicReview.verifyTemplateDirectories(templates,peers);current()
        val rotations=rotationPlans(stager,review)
        val scopes=JSONArray(rotations.filter{it.getString("scopeId") in directories})
        val excluded=E2eeMembershipAtomicReview.verifyTemplateRosters(templates,directories,scopes,::current)
        val projectedScopes=rows(scopes).associateBy{it.getString("scopeId")}
        val approvalScopes=JSONArray(directories.toSortedMap().map{(scope,directory)->
            val updated=projectedScopes[scope]
            val roles=updated?.getJSONArray("roles")?:JSONArray(directory.devices.values.filterNot{it.revoked}.sortedBy{it.deviceId}.map{device->
                JSONObject().put("deviceId",device.deviceId).put("userId",device.userId).put("role",device.role)
            })
            JSONObject().put("scopeId",scope).put("ownerId",directory.ownerId).put("roles",roles)
        })
        val templateOriginals=readTemplateOriginals(context,templates)
        val (originals,audits)=templateOriginals
        val result=review.put("scopePlans",scopes).put("templateRecords",JSONArray(originals.sortedBy{it.getString("templateId")}))
            .put("auditRecords",JSONArray(audits.sortedWith(compareBy({it.getString("libraryScopeId")},
            {it.getString("templateId")},{it.getString("eventId")}))))
        val preparationFingerprint=E2eeMembershipAtomicReview.templatePreparationFingerprint(result)
        result.put("approvalScopes",approvalScopes).put("preparationFingerprint",preparationFingerprint)
        if(displayedPreparationFingerprint==null)return result
        check(preparationFingerprint==displayedPreparationFingerprint){"E2EE_MEMBERSHIP_STALE"}
        val planHash=review.getString("planHash")
        suspend fun active(){
            val state=stager.inspect(intentId);current()
            check(!state.getBoolean("cancelRequested")){"E2EE_MEMBERSHIP_CANCELLED"}
            check(state.getBoolean("ready")&&state.get("planHash")==planHash){"E2EE_MEMBERSHIP_STALE"}
        }
        active()
        val libraryRequests=JSONArray()
        val owned=JSONArray()
        for(template in rows(templates)){
            val scope=template.getString("libraryScopeId")
            val library=directories[scope]?:invalid()
            if(library.ownerId==account.ownerId){owned.put(template);continue}
            active()
            libraryRequests.put(stager.exportTemplateLibraryRequest(intentId,template,review.getString("rosterChangesHash")));current()
        }
        fun importSlot(kind:String,slotId:String,reviewFingerprint:String?)=E2eeMembershipTemplateImportSlot(account.device,
            E2eeMembershipTemplateImportSlot.Binding(intentId,planHash,preparationFingerprint,kind,slotId,reviewFingerprint),::current)
        val contributionSlots=rows(libraryRequests).associate{request->
            val id=request.getString("templateId")
            id to importSlot("contribution",id,null)
        }
        val accepted=linkedMapOf<String,Pair<JSONObject,E2eeMembershipAtomicReview.LibraryContribution>>()
        fun collectContribution(raw:JSONObject):String {
            val input=JSONObject(raw.toString())
            val value=E2eeMembershipAtomicReview.libraryContribution(input,libraryRequests,templates,originals,audits)
            val templateId=value.template.getString("templateId")
            accepted[templateId]?.let{if(!same(it.first,input))invalid()}
            accepted[templateId]=input to value
            return templateId
        }
        for((templateId,slot) in contributionSlots)slot.read()?.let{if(collectContribution(it)!=templateId)invalid()}
        for(raw in rows(contributions))collectContribution(raw)
        val otherLibraries=rows(libraryRequests).filter{it.getString("templateId") !in accepted}
            .map{it.getJSONObject("libraryOwner").getString("scopeId")}.toSortedSet()
        val delegatedFiles=JSONArray()
        val delegatedProducts=JSONArray()
        val delegatedRepositories=mutableMapOf<String,E2eeSharedProduct>()
        for((_,value) in accepted.values){
            val template=value.template
            val scopeId=template.getString("libraryScopeId")
            val templateId=template.getString("templateId")
            val library=directories[scopeId]?:invalid()
            if(library.ownerId!=value.request.getJSONObject("libraryOwner").get("ownerId")||library.ownerId==account.ownerId)invalid()
            active()
            val records=E2eeSharedRecords(context,account,scopeId,"project",library.resourceId)
            delegatedRepositories[scopeId]=records.product
            val client=account.sharedScope(scopeId,"project",library.resourceId).client
            val spaceId=E2eeKeys.technical(client.readProductContext().getJSONObject("context").getString("spaceId"));current()
            for((replacement,previousReference) in value.files){
                active()
                val proof=replacement.getJSONObject("proof")
                val event=if(proof.isNull("eventId"))null else proof.getString("eventId")
                val payloadHash=event?.let{templateOriginals.uploads[Triple(scopeId,templateId,it)]}
                delegatedFiles.put(client.verifyMembershipTemplateSuccessor(intentId,planHash,template,spaceId,previousReference,
                    replacement,directories,excluded,payloadHash,::current));current()
            }
            for(product in value.products)delegatedProducts.put(product)
        }
        val (files,products,repositories)=prepareTemplateSuccessors(context,intentId,planHash,owned,templateOriginals,directories,excluded,::active)
        for(file in rows(delegatedFiles))files.put(file)
        for(product in rows(delegatedProducts))products.put(product)
        val readyIds=rows(owned).map{it.getString("templateId")}.toSet()+accepted.keys
        val readyTemplates=rows(templates).filter{it.getString("templateId") in readyIds}
        val readyOriginals=JSONObject().put("templateRecords",JSONArray(originals.filter{it.getString("templateId") in readyIds}))
            .put("auditRecords",JSONArray(audits.filter{it.getString("templateId") in readyIds}))
        val verified=if(readyTemplates.isEmpty())null else {
            val readyReview=JSONObject(review.toString()).put("templatePlans",JSONArray(readyTemplates))
            val prepared=E2eeMembershipAtomicReview.prepareTemplateOwnerReview(readyReview,readyOriginals,
                JSONArray(rows(files).map{it.getJSONObject("proof")}),products,JSONArray(rows(files).map{it.getJSONObject("upload")})){
                current()
                repositories[it]?:delegatedRepositories[it]?:invalid()
            }
            prepared
        }
        active()
        val ownerReview=verified?.takeIf{otherLibraries.isEmpty()}?.let{
            if(libraryRequests.length()>0&&it.groups.size>1)it.bindGroups(review,templates)else it
        }
        if(approvals.length()>0&&ownerReview==null)invalid()
        val approvalSlots=ownerReview?.let{verifiedReview->
            directories.keys.associateWith{scopeId->importSlot("approval",scopeId,verifiedReview.fingerprint)}
        }.orEmpty()
        val inputs=JSONArray(approvals.toString())
        val retainedScopes=mutableSetOf<String>()
        for((scopeId,slot) in approvalSlots)slot.read()?.let{inputs.put(it);retainedScopes.add(scopeId)}
        // Verify restored originals before allowing explicit local signing.
        var approvalSet=ownerReview?.let{E2eeMembershipAtomicReview.combineTemplateScopeApprovals(review,it,inputs,directories,::current)}
        if(approvalTarget!=null){
            val (scopeId,fingerprint)=approvalTarget
            if(ownerReview==null||ownerReview.fingerprint!=fingerprint||directories[scopeId]?.ownerId!=account.ownerId)invalid()
            if(scopeId !in retainedScopes){
                inputs.put(signTemplateScopeApproval(review,templates,ownerReview,scopeId,fingerprint,::active))
                approvalSet=E2eeMembershipAtomicReview.combineTemplateScopeApprovals(review,ownerReview,inputs,directories,::current)
            }
        }
        active()
        for((templateId,acceptedInput) in accepted){
            contributionSlots.getValue(templateId).retainVerified(acceptedInput.first);current()
        }
        for(approval in approvalSet?.getJSONArray("acceptedApprovals")?.let(::rows).orEmpty()){
            approvalSlots.getValue(approval.getString("scopeId")).retainVerified(approval);current()
        }
        val packetPages=approvalSet?.optJSONArray("pages")
        val rotationReview=if(ownerReview!=null&&packetPages?.let(::rows)?.any{it.get("kind")=="template-replacements"}==true){
            active()
            val refreshed=rotationPlans(stager,review)
            fun reviewedRoles(plans:List<JSONObject>)=JSONArray(plans.map{JSONObject(it.toString()).apply{remove("manifest")}})
            check(same(reviewedRoles(refreshed),reviewedRoles(rotations))){"E2EE_MEMBERSHIP_STALE"}
            // Ordinary scopes outside the template lineage still require authenticated recipient identities.
            val rotationDirectories=directories.toMutableMap()
            val trust=E2eeSharedTrust(account)
            for(scope in refreshed){
                val scopeId=scope.getString("scopeId")
                if(scopeId in rotationDirectories)continue
                rotationDirectories[scopeId]=trust.open(scopeId).directory;current()
            }
            E2eeMembershipAtomicReview.verifyTemplateRosters(JSONArray(),rotationDirectories,JSONArray(refreshed),::current);current()
            val rotationFingerprint=E2eeMembershipAtomicPreview.templateRotationReviewFingerprint(planHash,ownerReview.fingerprint,refreshed)
            val external=refreshed.filter{it.get("ownerId")!=account.ownerId}.associateBy{it.getString("scopeId")}
            val libraries=rows(libraryRequests).map{it.getJSONObject("libraryOwner").getString("scopeId")}.toSet()
            if(!libraries.containsAll(external.keys))invalid()
            val rotationSlots=external.mapValues{(scopeId,scope)->
                val fingerprint=E2eeMembershipAtomicPreview.templateRotationReviewFingerprint(planHash,ownerReview.fingerprint,listOf(scope))
                importSlot("rotation",scopeId,fingerprint)
            }
            val acceptedRotations=linkedMapOf<String,JSONObject>()
            fun collect(raw:JSONObject,expectedScope:String?=null){
                val scopeId=raw.getString("scopeId")
                if(expectedScope!=null&&scopeId!=expectedScope)invalid()
                val scope=external[scopeId]?:invalid()
                val directory=rotationDirectories[scopeId]?:invalid()
                val file=E2eeMembershipAtomicReview.verifyTemplateRotationApproval(raw,intentId,planHash,ownerReview.fingerprint,scope,directory,::current)
                acceptedRotations[scopeId]?.let{if(!same(it,file))invalid()}
                acceptedRotations[scopeId]=file
            }
            for((scopeId,slot) in rotationSlots)slot.read()?.let{collect(it,scopeId)}
            for(input in rows(rotationApprovals))collect(input)
            active()
            for((scopeId,file) in acceptedRotations)rotationSlots.getValue(scopeId).retainVerified(file)
            JSONObject().put("scopes",JSONArray(refreshed)).put("fingerprint",rotationFingerprint)
                .put("requiredExternalScopes",JSONArray(external.keys.toList())).put("acceptedRotations",JSONArray(acceptedRotations.values.toList()))
        }else {
            if(rotationApprovals.length()>0)invalid()
            JSONObject.NULL
        }
        active()
        return result.put("prepared",JSONObject().put("files",files).put("products",products)
            .put("otherLibraries",JSONArray(otherLibraries)).put("libraryRequests",libraryRequests)
            .put("acceptedContributions",JSONArray(accepted.values.map{it.first}))
            .put("ownerReview",ownerReview?.let{JSONObject().put("fingerprint",it.fingerprint).put("pages",it.pages)
                .put("groups",JSONArray(it.groups))}?:JSONObject.NULL)
            .put("approvalSet",approvalSet?:JSONObject.NULL).put("rotationReview",rotationReview))
    }

    suspend fun stageProtectedPackets(context:Context,stager:E2eeMembershipAtomicStager,intentId:String,
        preparationFingerprint:String,rotationFingerprint:String):JSONObject {
        val review=prepareTemplateReview(context,stager,intentId,preparationFingerprint);current()
        val prepared=review.optJSONObject("prepared")?:invalid()
        val rotationReview=prepared.optJSONObject("rotationReview")?:invalid()
        if(rotationReview.get("fingerprint")!=rotationFingerprint)invalid()
        val approvalPages=prepared.getJSONObject("approvalSet").getJSONArray("pages")
        val planHash=review.getString("planHash")
        val changeHash=E2eeMembershipAtomicContract.templateRotationHash(planHash,prepared.getJSONObject("ownerReview").getString("fingerprint"))
        val state=stager.inspect(intentId);current()
        check(!state.getBoolean("cancelRequested")&&state.getBoolean("ready")&&state.get("planHash")==planHash){"E2EE_MEMBERSHIP_STALE"}
        val rotationScopes=rows(rotationReview.getJSONArray("scopes"))
        val supplied=rows(rotationReview.getJSONArray("acceptedRotations")).associate{it.getString("scopeId") to it.getJSONObject("packet")}
        check(supplied.size==rotationReview.getJSONArray("requiredExternalScopes").length()){"E2EE_MEMBERSHIP_ROTATION_INCOMPLETE"}
        val trust=E2eeSharedTrust(account)
        val clients=mutableMapOf<String,E2eeScopeClient>()
        val rotations=JSONArray()
        val products=JSONArray()
        for(scope in rotationScopes){
            val id=scope.getString("scopeId")
            if(scope.get("ownerId")!=account.ownerId){
                rotations.put(supplied[id]?:error("E2EE_MEMBERSHIP_ROTATION_INCOMPLETE"))
                continue
            }
            val client=trust.open(id).client;current()
            clients[id]=client
            client.refresh();current()
            val roles=JSONArray(rows(scope.getJSONArray("roles")).map{JSONObject().put("deviceId",it.get("deviceId")).put("role",it.get("role"))})
            rotations.put(client.prepareMembershipRotation(changeHash,roles,scope.getJSONObject("manifest"),scope));current()
        }
        for((index,ref) in rows(state.getJSONObject("plan").getJSONArray("pages")).withIndex())if(ref.get("kind")=="product-operations"){
            val page=stager.readPlanPage(intentId,index);current()
            if(page.get("kind")!="product-operations")invalid()
            for(row in rows(page.getJSONArray("items"))){
                val client=clients[row.getString("scopeId")]?:invalid()
                products.put(client.prepareMembershipProduct(row.getString("intentId"),changeHash,row.getJSONArray("operations")));current()
            }
        }
        val pages=rows(E2eeMembershipAtomicContract.pages("rotation-packets",rotations))+
            rows(E2eeMembershipAtomicContract.pages("product-packets",products))+rows(approvalPages)
        return stager.createPackets(intentId,JSONArray(pages)).also{current()}
    }

    private suspend fun signTemplateScopeApproval(review:JSONObject,templates:JSONArray,
        ownerReview:E2eeMembershipAtomicReview.TemplateOwnerReview?,scopeId:String,reviewFingerprint:String,
        active:suspend ()->Unit):JSONObject {
        check(ownerReview!=null&&ownerReview.fingerprint==reviewFingerprint){"E2EE_MEMBERSHIP_REVIEW_MISMATCH"}
        ownerReview.requireBinding(review,templates)
        if(ownerReview.delegatedScopeId!=null){
            if(ownerReview.delegatedScopeId!=scopeId)invalid()
        }else E2eeMembershipAtomicPreview.requireCompleteTemplateRosterChanges(templates,review.getString("rosterChangesHash"))
        val anchor=rows(templates).asSequence().flatMap{rows(it.getJSONArray("directories")).asSequence()}
            .firstOrNull{it.get("scopeId")==scopeId}?:invalid()
        check(anchor.get("ownerId")==account.ownerId){"E2EE_OWNER_REQUIRED"}
        val client=account.sharedScope(scopeId,"project",anchor.getString("projectId")).client
        val payload=JSONObject().put("intentId",review.get("intentId")).put("planHash",review.get("planHash"))
            .put("rosterChangesHash",review.get("rosterChangesHash")).put("reviewFingerprint",reviewFingerprint)
        val publications=JSONArray()
        for(page in rows(ownerReview.pages))if(page.get("kind")=="template-replacements"){
            for(replacement in rows(page.getJSONArray("items")))if(replacement.getJSONObject("upload").get("scopeId")==scopeId){
                active()
                publications.put(client.prepareMembershipTemplatePublication(payload,replacement,anchor,reviewFingerprint));current()
            }
        }
        active()
        val consent=client.prepareMembershipTemplateConsent(payload,anchor,reviewFingerprint);current()
        active()
        return JSONObject().put("format","genesis-membership-template-owner-approval-v1").put("intentId",review.get("intentId"))
            .put("planHash",review.get("planHash")).put("reviewFingerprint",reviewFingerprint).put("scopeId",scopeId)
            .put("consent",consent).put("publications",publications)
    }
    private data class TemplateSuccessors(val files:JSONArray,val products:JSONArray,val repositories:Map<String,E2eeSharedProduct>)
    private suspend fun prepareTemplateSuccessors(context:Context,intentId:String,planHash:String,templates:JSONArray,
        templateOriginals:TemplateOriginals,directories:Map<String,E2eeDirectory.Verified>,excluded:Map<String,Set<String>>,
        active:suspend ()->Unit):TemplateSuccessors{
        val (originals,audits,auditUploads)=templateOriginals
        val heads=originals.associateBy{it.getString("templateId")}
        val events=audits.associateBy{it.getString("templateId") to it.getString("eventId")}
        val files=JSONArray()
        val products=JSONArray()
        val repositories=mutableMapOf<String,E2eeSharedProduct>()
        for(template in rows(templates)){
            val scope=template.getString("libraryScopeId")
            val templateId=template.getString("templateId")
            val library=directories[scope]?:invalid()
            check(library.ownerId==account.ownerId){"E2EE_OWNER_REQUIRED"}
            val records=E2eeSharedRecords(context,account,scope,"project",library.resourceId)
            repositories[scope]=records.product
            val client=account.sharedScope(scope,"project",library.resourceId).client
            val spaceId=E2eeKeys.technical(client.readProductContext().getJSONObject("context").getString("spaceId"));current()
            val original=heads[templateId]?:invalid()
            if(!original.isNull("reference")){
                active()
                val version=records.get("template",templateId);current()
                val body=version.getJSONObject("body")
                val manifest=body.getJSONObject("record").getString("manifest_json").toByteArray(Charsets.UTF_8)
                val stored=try{E2eeFileManifestJson.readPrivateValue(manifest)}finally{manifest.fill(0)}
                val before=original.getJSONObject("reference")
                check(stored is JSONObject&&same(stored,before)&&version.getLong("revision")==original.getLong("revision")&&
                    E2eeMembershipAtomicReview.templateBodyFingerprint(body)==original.get("bodyFingerprint")){"E2EE_MEMBERSHIP_STALE"}
                val file=client.prepareMembershipTemplateReplacement(intentId,planHash,template,spaceId,before,directories,excluded,guard=::current)
                current()
                active()
                val next=file.getJSONObject("reference")
                val productIntentId=E2eeMembershipAtomicContract.digest(JSONObject().put("format","genesis-membership-template-product-v1")
                    .put("intentId",intentId).put("planHash",planHash).put("libraryScopeId",scope).put("templateId",templateId).put("reference",next))
                val successor=JSONObject(body.toString()).also{it.getJSONObject("record").put("manifest_json",next.toString())}
                val edit=JSONObject().put("action","update").put("kind","template").put("entityId",version.get("entityId"))
                    .put("expectedRevision",version.get("revision")).put("parentId",version.get("parentId"))
                    .put("metadata",version.getJSONObject("metadata")).put("body",successor)
                records.product.stage(JSONArray().put(edit),productIntentId,intentId);current()
                val operation=records.product.prepare(productIntentId).getJSONObject(0);current()
                files.put(file)
                products.put(JSONObject().put("scopeId",scope).put("operation",operation))
            }
            val eventIds=template.getJSONArray("auditEventIds")
            for(index in 0 until eventIds.length()){
                active()
                val event=eventIds.getString(index)
                val before=events[templateId to event]?.getJSONObject("reference")?:invalid()
                files.put(client.prepareMembershipTemplateReplacement(intentId,planHash,template,spaceId,before,directories,excluded,
                    event,auditUploads[Triple(scope,templateId,event)],::current));current()
            }
        }
        return TemplateSuccessors(files,products,repositories)
    }
    suspend fun inspectTemplateLibraryRequest(context:Context,stager:E2eeMembershipAtomicStager,input:JSONObject,
        displayedFingerprint:String?=null,displayedOwnerFingerprint:String?=null,displayedRotationFingerprint:String?=null):JSONObject{
        current()
        check(!account.offline){"E2EE_ONLINE_REQUIRED"}
        val (requests,groups)=E2eeMembershipAtomicPreview.readGroupedLibraryRequestFile(input,account.ownerId)
        val request=requests.first()
        val handoffs=requests.map{stager.readTemplateLibraryRequest(it).also{current()}}
        val templates=JSONArray(handoffs.map{it.getJSONObject("template")})
        val scopePlans=JSONArray(handoffs.map{it.getJSONObject("scopePlan")})
        val directories=E2eeMembershipAtomicReview.verifyTemplateDirectories(templates,peers);current()
        val scopeId=request.getJSONObject("libraryOwner").getString("scopeId")
        val directory=directories[scopeId]?:invalid()
        if(directory.ownerId!=account.ownerId)invalid()
        val views=JSONArray()
        fun recipientIds(handoff:JSONObject)=handoff.getJSONArray("recipientDeviceIds").let{ids->(0 until ids.length()).map(ids::getString)}
        for(handoff in handoffs){
            val template=handoff.getJSONObject("template")
            val templateId=template.getString("templateId")
            val scope=handoff.getJSONObject("scopePlan")
            val roles=scope.getJSONArray("roles")
            if(directory.cryptoEpoch!=E2eeCommands.integer(scope.get("cryptoEpoch"),1)||
                directory.securityEpoch!=E2eeCommands.integer(scope.get("securityEpoch"),1)||roles.length()!=directory.devices.values.count{!it.revoked})invalid()
            for(role in rows(roles)){
                val device=directory.devices[role.getString("deviceId")]?:invalid()
                if(device.revoked||device.userId!=role.get("userId")||(role.get("role")=="owner")!=(device.userId==directory.ownerId))invalid()
            }
            val authorization=handoff.getJSONObject("request").getJSONObject("authorization")
            val command=authorization.getJSONObject("command")
            val linked=rows(template.getJSONArray("directories")).map{directories[it.getString("scopeId")]?:invalid()}
            val signer=linked.firstNotNullOfOrNull{entry->
                entry.devices[command.getString("deviceId")]?.takeIf{device->
                    !device.revoked&&device.userId==command.get("ownerId")&&device.role in setOf("owner","writer")
                }
            }?:invalid()
            E2eeCommands.verify(authorization,E2eeDirectory.signingKey(signer.signingKey));current()
            val recipientIds=recipientIds(handoff)
            E2eeProtectedTemplateRecord.verifyProjectedRecipients(templateId,directory,linked.filter{it.scopeId!=scopeId},
                template.getString("priorRosterHash"),template.getString("nextRosterHash"),recipientIds);current()
            val selected=recipientIds.toSet()
            val projected=JSONArray(rows(roles).map{row->JSONObject(row.toString()).apply{
                if(getString("deviceId") !in selected)put("role",JSONObject.NULL)
            }})
            views.put(JSONObject().put("templateId",templateId).put("roles",projected))
        }
        val originals=readTemplateOriginals(context,templates);current()
        val auditCounts=originals.audits.groupingBy{it.getString("templateId")}.eachCount()
        for(view in rows(views))view.put("auditCount",auditCounts[view.getString("templateId")]?:0)
        val fingerprintInput=JSONObject().put("planHash",request.get("planHash")).put("rosterChangesHash",request.get("rosterChangesHash"))
            .put("templatePlans",templates).put("scopePlans",scopePlans)
            .put("templateRecords",JSONArray(originals.records.sortedBy{it.getString("templateId")}))
            .put("auditRecords",JSONArray(originals.audits.sortedWith(compareBy({it.getString("libraryScopeId")},{it.getString("templateId")},{it.getString("eventId")}))))
        val fingerprint=E2eeMembershipAtomicReview.templatePreparationFingerprint(fingerprintInput)
        val packed=E2eeMembershipAtomicPreview.libraryRequestFile(requests)
        val result=JSONObject().put("request",if(groups==null)packed else E2eeMembershipAtomicPreview.groupedLibraryRequestFile(packed,groups))
            .put("scopeId",scopeId).put("templates",views).put("fingerprint",fingerprint)
        if(displayedFingerprint==null)return result
        check(displayedFingerprint==fingerprint){"E2EE_MEMBERSHIP_STALE"}
        val files=JSONArray()
        val products=JSONArray()
        val contributions=JSONArray()
        val repositories=mutableMapOf<String,E2eeSharedProduct>()
        for(handoff in handoffs){
            val selected=recipientIds(handoff).toSet()
            val part=prepareTemplateSuccessors(context,request.getString("intentId"),request.getString("planHash"),
                JSONArray().put(handoff.getJSONObject("template")),originals,directories,mapOf(scopeId to (directory.devices.keys-selected))){current()}
            current()
            for(file in rows(part.files))files.put(file)
            for(product in rows(part.products))products.put(product)
            repositories.putAll(part.repositories)
            contributions.put(JSONObject().put("format","genesis-membership-library-successors-v1")
                .put("request",handoff.getJSONObject("request")).put("files",part.files).put("products",part.products))
        }
        val complete=E2eeMembershipAtomicPreview.templateRosterChangesDigest(templates)==request.get("rosterChangesHash")
        val ownerReview=if(!complete&&groups==null)null else {
            val review=JSONObject(request.toString()).put("templatePlans",templates)
            val verified=E2eeMembershipAtomicReview.prepareTemplateOwnerReview(review,fingerprintInput,
                JSONArray(rows(files).map{it.getJSONObject("proof")}),products,JSONArray(rows(files).map{it.getJSONObject("upload")})){
                current()
                repositories[it]?:invalid()
            }
            if(groups==null)verified else verified.bindGroups(review,templates,scopeId to groups)
        }
        suspend fun refresh():List<JSONObject>{
            val live=requests.map{stager.readTemplateLibraryRequest(it).also{current()}}
            val refreshed=JSONObject(fingerprintInput.toString()).put("templatePlans",JSONArray(live.map{it.getJSONObject("template")}))
                .put("scopePlans",JSONArray(live.map{it.getJSONObject("scopePlan")}))
            check(E2eeMembershipAtomicReview.templatePreparationFingerprint(refreshed)==fingerprint&&
                live.indices.all{recipientIds(live[it])==recipientIds(handoffs[it])}){"E2EE_MEMBERSHIP_STALE"}
            return live
        }
        val scopeApproval=displayedOwnerFingerprint?.let{
            signTemplateScopeApproval(request,templates,ownerReview,scopeId,it){refresh()}
        }
        if(scopeApproval!=null&&ownerReview!=null){
            val live=refresh()
            val scope=live.first().getJSONObject("scopePlan")
            check(live.all{same(it.getJSONObject("scopePlan"),scope)}){"E2EE_MEMBERSHIP_STALE"}
            E2eeMembershipAtomicReview.verifyTemplateRosters(JSONArray(),directories,JSONArray().put(scope),::current)
            val planHash=request.getString("planHash")
            val reviewFingerprint=ownerReview.fingerprint
            val rotationFingerprint=E2eeMembershipAtomicPreview.templateRotationReviewFingerprint(planHash,reviewFingerprint,listOf(scope))
            result.put("rotationReview",JSONObject().put("scope",scope).put("fingerprint",rotationFingerprint))
            if(displayedRotationFingerprint!=null){
                check(displayedRotationFingerprint==rotationFingerprint){"E2EE_MEMBERSHIP_STALE"}
                val client=account.sharedScope(scopeId,"project",scope.getString("resourceId")).client
                client.refresh();current()
                val roles=JSONArray(rows(scope.getJSONArray("roles")).map{JSONObject().put("deviceId",it.get("deviceId")).put("role",it.get("role"))})
                val packet=client.prepareMembershipRotation(E2eeMembershipAtomicContract.templateRotationHash(planHash,reviewFingerprint),
                    roles,scope.getJSONObject("manifest"),scope);current()
                check(refresh().all{same(it.getJSONObject("scopePlan"),scope)}){"E2EE_MEMBERSHIP_STALE"}
                val intentId=request.getString("intentId")
                val file=JSONObject().put("format","genesis-membership-template-rotation-v1").put("intentId",intentId)
                    .put("planHash",planHash).put("reviewFingerprint",reviewFingerprint).put("rotationFingerprint",rotationFingerprint)
                    .put("scopeId",scopeId).put("packet",packet)
                result.put("rotationApproval",E2eeMembershipAtomicReview.verifyTemplateRotationApproval(
                    file,intentId,planHash,reviewFingerprint,scope,directory,::current))
            }
        }else if(displayedRotationFingerprint!=null)invalid()
        return result.put("ownerFingerprint",ownerReview?.fingerprint?:JSONObject.NULL).put("scopeApproval",scopeApproval?:JSONObject.NULL)
            .put("contributions",contributions)
    }
    private data class TemplateOriginals(val records:List<JSONObject>,val audits:List<JSONObject>,
        val uploads:Map<Triple<String,String,String>,String>)
    private fun readTemplateOriginals(context:Context,templates:JSONArray):TemplateOriginals{
        val originals=mutableListOf<JSONObject>()
        val audits=mutableListOf<JSONObject>()
        val auditUploads=mutableMapOf<Triple<String,String,String>,String>()
        for((scope,plans) in rows(templates).groupBy{it.getString("libraryScopeId")}){
            val directory=rows(plans.first().getJSONArray("directories")).singleOrNull{it.get("scopeId")==scope}?:invalid()
            val project=directory.getString("projectId")
            val records=E2eeSharedRecords(context,account,scope,"project",project)
            val entities=rows(records.index()).filter{it.get("kind")=="template"}.associateBy{it.getString("entityId")};current()
            for(plan in plans){
                val entity=entities[records.domain.entityId("template",plan.get("templateId"))]
                check(entity!=null&&E2eeCommands.integer(entity.get("revision"),1)==E2eeCommands.integer(plan.get("revision"),1)&&
                    entity.get("payloadHash")==plan.get("payloadHash")){"E2EE_MEMBERSHIP_STALE"}
                val version=records.read(entity);current()
                val reference=if(version.getBoolean("deleted"))JSONObject.NULL else {
                    val bytes=version.getJSONObject("body").getJSONObject("record").getString("manifest_json").toByteArray(Charsets.UTF_8)
                    val value=try{E2eeFileManifestJson.readPrivateValue(bytes)}finally{bytes.fill(0)}
                    check(E2eeProtectedTemplateRecord.isReference(value)&&E2eeProtectedTemplateRecord.referenceRevision(value as JSONObject)==
                        E2eeCommands.integer(plan.get("revision"),1)){"E2EE_TEMPLATE_WRITE_REVIEW_REQUIRED"}
                    value
                }
                val original=JSONObject().put("templateId",plan.get("templateId")).put("libraryScopeId",scope)
                    .put("revision",plan.get("revision")).put("payloadHash",plan.get("payloadHash")).put("reference",reference)
                if(reference!=JSONObject.NULL)original.put("bodyFingerprint",E2eeMembershipAtomicReview.templateBodyFingerprint(version.getJSONObject("body")))
                originals.add(original)
            }
            val ids=plans.map{it.getString("templateId")}.toSet()
            val found=mutableSetOf<String>()
            val eventsByTemplate=mutableMapOf<String,MutableList<String>>()
            val history=records.sourceTable("shared_audit_events");current()
            check(history.length()<=10000){"E2EE_SHARED_QUERY_TOO_LARGE"}
            for(row in rows(history)){
                val templateId=row.opt("object_id")
                if(templateId !is String||templateId !in ids||!row.optString("action").startsWith("template."))continue
                check(row.get("project_id")==project){"E2EE_SCOPE_BINDING_MISMATCH"}
                val event=E2eeKeys.technical(row.getString("id"))
                if(!found.add(event))invalid()
                val bytes=(row.opt("details_json") as? String?:invalid()).toByteArray(Charsets.UTF_8)
                val reference=try{
                    check(bytes.size<=4096){"E2EE_SHARED_DOMAIN_INVALID"}
                    E2eeFileManifestJson.readPrivateValue(bytes)
                }finally{bytes.fill(0)}
                check(E2eeProtectedTemplateRecord.isReference(reference)){"E2EE_TEMPLATE_WRITE_REVIEW_REQUIRED"}
                val latest=account.sharedScope(scope,"project",project).client.currentTemplateAuditPredecessor(templateId,event,reference as JSONObject)
                current()
                latest.optJSONObject("upload")?.let{auditUploads[Triple(scope,templateId,event)]=it.getString("payloadHash")}
                eventsByTemplate.getOrPut(templateId){mutableListOf()}.add(event)
                audits.add(JSONObject().put("libraryScopeId",scope).put("templateId",templateId)
                    .put("eventId",event).put("reference",latest.getJSONObject("reference")))
            }
            for(plan in plans){
                val expected=plan.getJSONArray("auditEventIds")
                val actual=JSONArray(eventsByTemplate[plan.getString("templateId")].orEmpty().sorted())
                check(E2eeProductJson.same(actual,expected)){"E2EE_MEMBERSHIP_STALE"}
            }
        }
        return TemplateOriginals(originals,audits,auditUploads)
    }
    private fun read(id:String):Stored? {
        current();val row=account.device.vault.read("outbox",id);if(row==null){current();return null}
        return try{current();check(row.bytes.size in 1..6*1024*1024){"E2EE_MEMBERSHIP_PAGE_TOO_LARGE"};Stored(E2eeFileManifestJson.readPrivateDocument(row.bytes),row.serial)}finally{row.bytes.fill(0)}
    }
    private fun save(id:String,value:JSONObject,expected:Long?):Stored {
        current();val bytes=value.toString().toByteArray(Charsets.UTF_8)
        try{check(bytes.size<=6*1024*1024){"E2EE_MEMBERSHIP_PAGE_TOO_LARGE"};account.device.vault.write(listOf(UnlockedE2eeVault.Write("outbox",id,bytes,expected)),::current)}finally{bytes.fill(0)}
        current();val saved=read(id)?:error("E2EE_LOCAL_CONFLICT");check(saved.serial==(expected?:0L)+1&&same(saved.value,value)){"E2EE_LOCAL_CONFLICT"};return saved
    }
    private fun request(fingerprint:String):JSONObject {
        val row=read(id(account.ownerId,fingerprint))?:error("E2EE_MEMBERSHIP_PLAN_REQUIRED");val value=row.value
        E2eeKeys.exact(value,setOf("format","ownerId","request"));if(row.serial!=1L||value.get("format")!="genesis-membership-atomic-owner-local-v2"||value.get("ownerId")!=account.ownerId)invalid()
        val request=E2eeMembershipAtomicReview.request(value.getJSONObject("request"));if(E2eeMembershipAtomicReview.fingerprint(request)!=fingerprint)invalid();return request
    }
    @Synchronized fun create(input:JSONObject):String {
        current();val request=E2eeMembershipAtomicReview.request(input);val fingerprint=E2eeMembershipAtomicReview.fingerprint(request);val key=id(account.ownerId,fingerprint)
        val value=JSONObject().put("format","genesis-membership-atomic-owner-local-v2").put("ownerId",account.ownerId).put("request",request);val old=read(key)
        if(old!=null){if(old.serial!=1L||!same(old.value,value))invalid()}else save(key,value,null);return fingerprint
    }
    @Synchronized fun putPart(input:JSONObject):JSONObject {
        current();val part=E2eeMembershipAtomicReview.part(input,request(input.getString("fingerprint")));val fingerprint=part.getString("fingerprint");val kind=part.getString("kind");val index=E2eeCommands.integer(part.get("index")).toInt()
        val key=id(account.ownerId,fingerprint,1,":"+kind+":"+index);val value=JSONObject().put("format","genesis-membership-atomic-owner-part-local-v2").put("ownerId",account.ownerId).put("part",part);val old=read(key)
        if(old!=null){if(old.serial!=1L||!same(old.value,value))invalid()}else save(key,value,null)
        return JSONObject().put("fingerprint",fingerprint).put("kind",kind).put("index",index)
    }
    private fun part(request:JSONObject,kind:String,index:Int):JSONObject {
        val fingerprint=E2eeMembershipAtomicReview.fingerprint(request);val row=read(id(account.ownerId,fingerprint,1,":"+kind+":"+index))?:error("E2EE_MEMBERSHIP_LOCAL_PAGE_REQUIRED");val value=row.value
        E2eeKeys.exact(value,setOf("format","ownerId","part"));if(row.serial!=1L||value.get("format")!="genesis-membership-atomic-owner-part-local-v2"||value.get("ownerId")!=account.ownerId)invalid()
        val part=E2eeMembershipAtomicReview.part(value.getJSONObject("part"),request);if(part.get("kind")!=kind||E2eeCommands.integer(part.get("index"))!=index.toLong())invalid();return part
    }
    @Synchronized fun part(fingerprint:String,kind:String,index:Int)=part(request(fingerprint),kind,index)
    @Synchronized fun inspect(fingerprint:String)=JSONObject().put("fingerprint",fingerprint).put("request",request(fingerprint))
    @Synchronized fun pending():JSONArray {
        current();val result=JSONArray();val keys=account.device.vault.listLocal("outbox",prefixes[0]);current()
        for(key in keys){val row=read(key)?:invalid();val raw=row.value;E2eeKeys.exact(raw,setOf("format","ownerId","request"));val fingerprint=E2eeMembershipAtomicReview.fingerprint(raw.getJSONObject("request"));if(key!=id(account.ownerId,fingerprint))invalid();result.put(inspect(fingerprint))};return result
    }
    private fun complete(request:JSONObject):JSONObject {
        check(!account.offline){"E2EE_ONLINE_REQUIRED"};val collector=E2eeMembershipAtomicReview.Collector(request,peers)
        for(kind in listOf("plan","preview","products")){
            val refs=when(kind){"plan"->request.getJSONObject("plan").getJSONArray("pages");"preview"->request.getJSONArray("previewPages");else->request.getJSONArray("productPages")}
            for(index in 0 until refs.length()){collector.consume(part(request,kind,index));current()}
        };return collector.finish()
    }
    suspend fun review(fingerprint:String):JSONObject=reviewMutex.withLock{
        val request=request(fingerprint);val result=complete(request)
        val privateEffects=JSONArray();for(scope in rows(result.getJSONArray("scopes")))if(scope.get("ownerId")==account.ownerId){val effects=reviewEffects(request,scope){index->part(request,"plan",index).getJSONObject("page")};current();privateEffects.put(JSONObject().put("scopeId",scope.get("scopeId")).put("effects",effects))};result.put("privateEffects",privateEffects)
    }
    private fun anchor(request:JSONObject,scope:String):JSONObject {
        val refs=request.getJSONObject("plan").getJSONArray("pages")
        for(index in 0 until refs.length())if(refs.getJSONObject(index).get("kind")=="anchors")for(row in rows(part(request,"plan",index).getJSONObject("page").getJSONArray("items")))if(row.get("scopeId")==scope)return row
        invalid()
    }
    private fun consent(raw:JSONObject,fingerprint:String,scope:String,roles:JSONArray):JSONObject {
        E2eeKeys.exact(raw,setOf("format","ownerId","fingerprint","scopeId","roles","packet"))
        if(raw.get("format")!="genesis-membership-atomic-owner-consent-local-v2"||raw.get("ownerId")!=account.ownerId||raw.get("fingerprint")!=fingerprint||raw.get("scopeId")!=scope||!same(raw.get("roles"),roles))invalid();return JSONObject(raw.toString())
    }
    suspend fun approve(fingerprint:String,scopeId:String,displayedFingerprint:String,explicitRoles:JSONArray):JSONObject=reviewMutex.withLock{
        current();if(displayedFingerprint!=fingerprint)error("E2EE_MEMBERSHIP_FINGERPRINT_REQUIRED");val request=request(fingerprint);val review=complete(request)
        val scope=rows(review.getJSONArray("scopes")).singleOrNull{it.get("scopeId")==scopeId}?:invalid();if(scope.get("ownerId")!=account.ownerId||!same(explicitRoles,scope.get("roles")))invalid()
        reviewEffects(request,scope){index->part(request,"plan",index).getJSONObject("page")};current()
        val key=id(account.ownerId,fingerprint,2,scopeSuffix(scopeId));val old=read(key);val value:JSONObject;val serial:Long
        if(old!=null){value=consent(old.value,fingerprint,scopeId,explicitRoles);serial=old.serial;if(serial!=(if(value.isNull("packet"))1L else 2L))invalid()}
        else{value=JSONObject().put("format","genesis-membership-atomic-owner-consent-local-v2").put("ownerId",account.ownerId).put("fingerprint",fingerprint).put("scopeId",scopeId).put("roles",JSONArray(explicitRoles.toString())).put("packet",JSONObject.NULL);serial=save(key,value,null).serial}
        val packet=if(value.isNull("packet")){
            val client=openOwned(scope);current();client.refresh();current();val roles=JSONArray(rows(explicitRoles).map{JSONObject().put("deviceId",it.get("deviceId")).put("role",it.get("role"))})
            val signed=client.prepareMembershipRotation(E2eeMembershipAtomicContract.changeHash(request.getJSONObject("plan")),roles,scope.getJSONObject("manifest"),scope);current();E2eeMembershipAtomicReview.rotationShape(signed,request,scope)
            save(key,JSONObject(value.toString()).put("packet",signed),serial);signed
        }else value.getJSONObject("packet")
        E2eeMembershipAtomicProofs.verify(request.getJSONObject("plan"),anchor(request,scopeId),packet,peers);current()
        E2eeMembershipAtomicReview.approval(JSONObject().put("format","genesis-membership-atomic-owner-approval-v2").put("requestFingerprint",fingerprint).put("scopeId",scopeId).put("packet",packet),request,scope)
    }
    @Synchronized fun acceptApproval(fingerprint:String,input:JSONObject):JSONObject {
        current();val request=request(fingerprint);if(request.getJSONObject("plan").get("actorId")!=account.ownerId)invalid();val reviewed=complete(request)
        val scope=rows(reviewed.getJSONArray("scopes")).singleOrNull{it.get("scopeId")==input.get("scopeId")}?:invalid();val approval=E2eeMembershipAtomicReview.approval(input,request,scope)
        val key=id(account.ownerId,fingerprint,3,scopeSuffix(scope.getString("scopeId")));val old=read(key);val serial:Long
        if(old!=null){val value=old.value;E2eeKeys.exact(value,setOf("format","ownerId","fingerprint","approval","verified"));if(value.get("format")!="genesis-membership-atomic-owner-relay-local-v2"||value.get("ownerId")!=account.ownerId||value.get("fingerprint")!=fingerprint||!same(value.get("approval"),approval)||value.get("verified") !is Boolean||old.serial!=(if(value.getBoolean("verified"))2L else 1L))invalid();serial=old.serial}
        else serial=save(key,JSONObject().put("format","genesis-membership-atomic-owner-relay-local-v2").put("ownerId",account.ownerId).put("fingerprint",fingerprint).put("approval",approval).put("verified",false),null).serial
        E2eeMembershipAtomicProofs.verify(request.getJSONObject("plan"),anchor(request,scope.getString("scopeId")),approval.getJSONObject("packet"),peers);current()
        if(serial==1L)save(key,JSONObject().put("format","genesis-membership-atomic-owner-relay-local-v2").put("ownerId",account.ownerId).put("fingerprint",fingerprint).put("approval",approval).put("verified",true),serial)
        return approval
    }
    /** Read-only exact original. A new directory state never creates a new
     * signature or fresh consent while exporting an older approval. */
    @Synchronized fun exportApproval(fingerprint:String,scopeId:String):JSONObject {
        current();val request=request(fingerprint);var scope:JSONObject?=null
        for(index in 0 until request.getJSONArray("previewPages").length()){
            scope=rows(part(request,"preview",index).getJSONObject("page").getJSONArray("scopePlans")).singleOrNull{it.get("scopeId")==scopeId};if(scope!=null)break
        }
        val target=scope?:invalid();val own=target.get("ownerId")==account.ownerId;val row=read(id(account.ownerId,fingerprint,if(own)2 else 3,scopeSuffix(scopeId)))?:error("E2EE_MEMBERSHIP_PLAN_REQUIRED")
        if(row.serial!=2L)error("E2EE_MEMBERSHIP_REVIEW_REQUIRED");val approval:JSONObject
        if(own){val value=consent(row.value,fingerprint,scopeId,target.getJSONArray("roles"));if(value.isNull("packet"))invalid();approval=JSONObject().put("format","genesis-membership-atomic-owner-approval-v2").put("requestFingerprint",fingerprint).put("scopeId",scopeId).put("packet",value.get("packet"))}
        else{val value=row.value;E2eeKeys.exact(value,setOf("format","ownerId","fingerprint","approval","verified"));if(value.get("format")!="genesis-membership-atomic-owner-relay-local-v2"||value.get("ownerId")!=account.ownerId||value.get("fingerprint")!=fingerprint||value.get("verified")!=true||request.getJSONObject("plan").get("actorId")!=account.ownerId)invalid();approval=value.getJSONObject("approval")}
        return E2eeMembershipAtomicReview.approval(approval,request,target)
    }
    override fun toString()="E2eeMembershipAtomicOwnerReviews([redacted])"
}
