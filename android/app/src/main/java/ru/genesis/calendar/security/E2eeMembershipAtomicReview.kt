package ru.genesis.calendar.security

import org.json.JSONArray
import org.json.JSONObject
import java.nio.CharBuffer
import java.nio.charset.CharacterCodingException

/** Paged v2 effects review. V1 request/consent bytes cannot enter this codec. */
internal object E2eeMembershipAtomicReview {
    const val MAX_LIBRARY_CONTRIBUTION_BYTES=32*1024*1024
    private fun invalid():Nothing=error("E2EE_MEMBERSHIP_REVIEW_MISMATCH")
    private fun number(value:Any,max:Long)=E2eeCommands.integer(value).also{if(it>max)invalid()}
    private fun rows(value:JSONArray)=(0 until value.length()).map{value.getJSONObject(it)}
    private fun strings(value:JSONArray)=(0 until value.length()).map{value.getString(it)}
    private fun same(a:Any,b:Any)=E2eeProductJson.same(a,b)
    private fun digest(value:Any)=E2eeMembershipAtomicContract.digest(value)
    data class ContributionFile(val replacement:JSONObject,val previousReference:JSONObject)
    data class LibraryContribution(val request:JSONObject,val template:JSONObject,val files:List<ContributionFile>,val products:List<JSONObject>)
    fun libraryContribution(input:JSONObject,requests:JSONArray,templates:JSONArray,
        originals:List<JSONObject>,audits:List<JSONObject>):LibraryContribution {
        E2eeKeys.exact(input,setOf("format","request","files","products"))
        if(input.get("format")!="genesis-membership-library-successors-v1")invalid()
        val request=rows(requests).firstOrNull{same(it,input.get("request"))}?:invalid()
        val templateId=request.getString("templateId")
        val scopeId=request.getJSONObject("libraryOwner").getString("scopeId")
        val template=rows(templates).singleOrNull{it.get("templateId")==templateId&&it.get("libraryScopeId")==scopeId}?:invalid()
        val original=originals.singleOrNull{it.get("templateId")==templateId&&it.get("libraryScopeId")==scopeId}?:invalid()
        val files=input.getJSONArray("files")
        val writes=input.getJSONArray("products")
        if(writes.length()!=(if(original.isNull("reference"))0 else 1)||
            files.length()!=writes.length()+template.getJSONArray("auditEventIds").length())invalid()
        val products=rows(writes).map{row->
            E2eeKeys.exact(row,setOf("scopeId","operation"))
            if(row.get("scopeId")!=scopeId)invalid()
            JSONObject().put("scopeId",scopeId).put("operation",E2eeProductContract.operation(row.getJSONObject("operation")))
        }
        val predecessors=mutableMapOf<String?,JSONObject>()
        original.optJSONObject("reference")?.let{predecessors[null]=it}
        for(row in audits)if(row.get("templateId")==templateId&&row.get("libraryScopeId")==scopeId)
            predecessors[row.getString("eventId")]=row.getJSONObject("reference")
        val checked=rows(files).map{file->
            E2eeKeys.exact(file,setOf("proof","upload","reference"))
            val proof=file.getJSONObject("proof")
            val upload=file.getJSONObject("upload")
            val eventId=if(proof.isNull("eventId"))null else proof.getString("eventId")
            val replacement=JSONObject().put("proof",proof).put("upload",upload)
                .put("operation",if(eventId==null)products.singleOrNull()?.getJSONObject("operation")?:invalid() else JSONObject.NULL)
            E2eeMembershipAtomicContract.templateReplacement(replacement)
            val previous=predecessors.remove(eventId)?:invalid()
            val claimed=proof.getJSONObject("previous")
            if(proof.get("templateId")!=templateId||upload.get("scopeId")!=scopeId||proof.get("rosterHash")!=template.get("nextRosterHash")||
                listOf("objectId","sha256").any{claimed.get(it)!=previous.get(it)}||
                E2eeCommands.integer(claimed.get("size"))!=E2eeCommands.integer(previous.get("size"))||
                E2eeCommands.integer(claimed.get("revision"))!=E2eeProtectedTemplateRecord.referenceRevision(previous)||
                !same(file.get("reference"),JSONObject(proof.getJSONObject("successor").toString()).put("format","genesis-protected-shared-template-ref-v2")))invalid()
            ContributionFile(replacement,previous)
        }
        if(predecessors.isNotEmpty())invalid()
        return LibraryContribution(request,template,checked,products)
    }
    fun previewRef(index:Int,page:JSONObject,after:Int):JSONObject {
        number(index,5000);number(after,5000)
        return JSONObject().put("index",index).put("after",after).put("count",page.getJSONArray("scopePlans").length())
            .put("pageHash",digest(JSONObject().put("format","genesis-membership-atomic-preview-page-v2").put("after",after).put("page",page)))
    }
    fun request(input:JSONObject):JSONObject {
        E2eeKeys.exact(input,setOf("format","plan","previewPages","productPages","authorization")+(if(input.has("createdAt"))setOf("createdAt")else emptySet()));if(input.get("format")!="genesis-membership-atomic-review-v2")invalid()
        if(input.has("createdAt")){val time=input.getString("createdAt");if(!time.matches(Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z")))invalid();java.time.Instant.parse(time)}
        val plan=E2eeMembershipAtomicContract.plan(input.getJSONObject("plan"));val previews=input.getJSONArray("previewPages");val size=plan.getJSONArray("scopeIds").length()
        val authorization=input.getJSONObject("authorization");E2eeKeys.exact(authorization,setOf("command","signature"));val command=authorization.getJSONObject("command");E2eeCommands.commandBytes(command).fill(0);E2eeEnvelope.decode(authorization.getString("signature"),64)
        val payload=command.getJSONObject("payload");E2eeKeys.exact(payload,setOf("intentId","planHash"));if(command.get("ownerId")!=plan.get("actorId")||command.get("action")!="membership-atomic-begin"||payload.get("intentId")!=plan.get("intentId")||payload.get("planHash")!=digest(plan))invalid()
        if(previews.length() !in 1..size)invalid();var next=0L
        for((index,ref)in rows(previews).withIndex()){
            E2eeKeys.exact(ref,setOf("index","after","count","pageHash"));if(number(ref.get("index"),5000)!=index.toLong()||number(ref.get("after"),5000)!=next)invalid()
            val count=number(ref.get("count"),200);if(count<1)invalid();next+=count;E2eeEnvelope.decode(ref.getString("pageHash"),32)
        }
        if(next!=size.toLong())invalid();val products=E2eeMembershipAtomicContract.refs(input.getJSONArray("productPages"),true)
        if(rows(products).any{it.get("kind")!="product-packets"})invalid();return JSONObject(input.toString())
    }
    fun fingerprint(input:JSONObject)=digest(request(input))
    fun templatePreparationFingerprint(input:JSONObject):String {
        fun hashes(key:String)=JSONArray(rows(input.getJSONArray(key)).map(::digest))
        val scopes=rows(input.getJSONArray("scopePlans")).sortedBy{it.getString("scopeId")}.map { row ->
            val scope=JSONObject(row.toString());scope.remove("manifest");digest(scope)
        }
        return digest(JSONObject().put("format","genesis-membership-template-preparation-v1")
            .put("planHash",input.getString("planHash")).put("rosterChangesHash",input.getString("rosterChangesHash"))
            .put("templates",hashes("templatePlans")).put("originals",hashes("templateRecords"))
            .put("audit",hashes("auditRecords")).put("scopes",JSONArray(scopes)))
    }
    fun part(input:JSONObject,rawRequest:JSONObject):JSONObject {
        val header=request(rawRequest);E2eeKeys.exact(input,setOf("format","fingerprint","kind","index","page"))
        if(input.get("format")!="genesis-membership-atomic-review-part-v2"||input.get("fingerprint")!=fingerprint(header)||input.get("kind") !in setOf("plan","preview","products"))invalid()
        val index=number(input.get("index"),9999).toInt();val page=input.getJSONObject("page")
        if(input.get("kind")=="preview"){
            val refs=header.getJSONArray("previewPages");if(index !in 0 until refs.length())invalid();val ref=refs.getJSONObject(index)
            E2eeKeys.exact(page,setOf("intentId","planHash","changeHash","scopePlans","next"));if(page.getJSONArray("scopePlans").length().toLong()!=number(ref.get("count"),200)||!same(previewRef(index,page,number(ref.get("after"),5000).toInt()),ref))invalid()
        }else{
            E2eeMembershipAtomicContract.page(page);val refs=if(input.get("kind")=="plan")header.getJSONObject("plan").getJSONArray("pages")else header.getJSONArray("productPages")
            if(index !in 0 until refs.length()||!same(E2eeMembershipAtomicContract.pageRef(index,page),refs.getJSONObject(index))||input.get("kind")=="products"&&page.get("kind")!="product-packets")invalid()
        };return JSONObject(input.toString())
    }
    fun rotationShape(input:JSONObject,header:JSONObject,scope:JSONObject):JSONObject {
        val plan=JSONObject(scope.toString()).put("roles",JSONArray(rows(scope.getJSONArray("roles")).map{JSONObject().put("deviceId",it.get("deviceId")).put("role",it.get("role"))}))
        return E2eeMembershipExchange.rotationShapeForHash(input,E2eeMembershipAtomicContract.changeHash(header.getJSONObject("plan")),plan)
    }
    fun approval(input:JSONObject,header:JSONObject,scope:JSONObject):JSONObject {
        E2eeKeys.exact(input,setOf("format","requestFingerprint","scopeId","packet"))
        if(input.get("format")!="genesis-membership-atomic-owner-approval-v2"||input.get("requestFingerprint")!=fingerprint(header)||input.get("scopeId")!=scope.get("scopeId"))invalid()
        rotationShape(input.getJSONObject("packet"),header,scope);return JSONObject(input.toString())
    }
    /** Template dependencies can include projects outside the rotation plan. */
    fun verifyTemplateDirectories(templates:JSONArray,ports:E2eeMembershipPeerPorts):Map<String,E2eeDirectory.Verified> {
        val expected=linkedMapOf<String,JSONObject>()
        for(template in rows(templates))for(directory in rows(template.getJSONArray("directories"))){
            val prior=expected.put(directory.getString("scopeId"),directory)
            if(prior!=null&&!same(prior,directory))invalid()
        }
        val verified=mutableMapOf<String,E2eeDirectory.Verified>()
        for((id,directory) in expected){
            ports.current()
            val target=E2eeDeviceAccessContract.target(ports.target(id));ports.current()
            val owner=directory.getString("ownerId")
            val project=directory.getString("projectId")
            if(target.get("scopeId")!=id||target.get("ownerId")!=owner||target.get("kind")!="project"||target.get("resourceId")!=project)invalid()
            val prior=ports.checkpoint(id);ports.current()
            val events=ports.directory(id).getJSONArray("events");ports.current()
            val observed=E2eeDirectory.verify(owner,id,target.getJSONObject("authority"),events,prior);ports.current()
            check(observed.checkpoint.revision==E2eeCommands.integer(directory.get("directoryRevision"),1)&&
                observed.checkpoint.hash==directory.get("checkpointHash")&&observed.generation==E2eeCommands.integer(directory.get("generation"),1)&&
                observed.kind=="project"&&observed.resourceId==project&&observed.state in setOf("active","retirement")){"E2EE_MEMBERSHIP_STALE"}
            ports.remember(target,events);ports.current();verified[id]=observed
        }
        return verified
    }
    /** A role projection can remove a device, but cannot supply new keys. */
    fun verifyTemplateRosters(templates:JSONArray,directories:Map<String,E2eeDirectory.Verified>,scopes:JSONArray,current:()->Unit):Map<String,Set<String>> {
        val excluded=mutableMapOf<String,Set<String>>()
        for(scope in rows(scopes)){
            val id=scope.getString("scopeId")
            val directory=directories[id]?:continue
            if(directory.ownerId!=scope.get("ownerId")||directory.resourceId!=scope.get("resourceId")||directory.kind!=scope.get("kind")||
                directory.generation!=E2eeCommands.integer(scope.get("generation"),1)||directory.checkpoint.revision!=E2eeCommands.integer(scope.get("directoryRevision"),1)||
                directory.checkpoint.hash!=scope.get("checkpointHash")||directory.cryptoEpoch!=E2eeCommands.integer(scope.get("cryptoEpoch"),1)||
                directory.securityEpoch!=E2eeCommands.integer(scope.get("securityEpoch"),1)||id in excluded)invalid()
            val roles=rows(scope.getJSONArray("roles"))
            if(roles.size!=directory.devices.values.count{!it.revoked})invalid()
            val seen=mutableSetOf<String>()
            val revoked=mutableSetOf<String>()
            for(role in roles){
                val device=directory.devices[role.getString("deviceId")]?:invalid()
                if(device.revoked||device.userId!=role.get("userId")||!seen.add(device.deviceId)||
                    (role.get("role")=="owner")!=(device.userId==directory.ownerId))invalid()
                if(role.isNull("role"))revoked.add(device.deviceId)
            }
            excluded[id]=revoked
        }
        for(template in rows(templates)){
            current()
            val id=template.getString("templateId")
            val library=directories[template.getString("libraryScopeId")]?:invalid()
            val sources=rows(template.getJSONArray("directories")).filter{it.get("scopeId")!=library.scopeId}
                .map{directories[it.getString("scopeId")]?:invalid()}
            if(E2eeProtectedTemplateRecord.rosterFingerprint(id,library,sources)!=template.get("priorRosterHash")||
                E2eeProtectedTemplateRecord.rosterFingerprint(id,library,sources,excluded)!=template.get("nextRosterHash"))invalid()
            current()
        }
        return excluded
    }
    class TemplateOwnerReview(val fingerprint:String,val pages:JSONArray,private val reviewBinding:String,
        val groups:List<String>,val delegatedScopeId:String?=null) {
        fun requireBinding(review:JSONObject,templates:JSONArray){
            if(reviewBinding!=templateOwnerReviewBinding(review,templates))invalid()
        }

        fun bindGroups(review:JSONObject,templates:JSONArray,delegated:Pair<String,List<String>>?=null):TemplateOwnerReview {
            requireBinding(review,templates)
            val groupDigests=delegated?.second?.toList()?:groups
            if(groupDigests.size !in 2..10000||groupDigests.zipWithNext().any{(a,b)->a>=b})invalid()
            groupDigests.forEach{E2eeEnvelope.decode(it,32)}
            val scopeId=delegated?.first
            if(scopeId!=null){
                if(groups.size!=1||groups.single() !in groupDigests||templates.length()==0||
                    rows(templates).any{it.get("libraryScopeId")!=scopeId})invalid()
            }else E2eeMembershipAtomicPreview.requireCompleteTemplateRosterChanges(templates,review.getString("rosterChangesHash"))
            val hash=digest(JSONObject().put("format","genesis-membership-template-owner-review-v2").put("intentId",review.get("intentId"))
                .put("planHash",review.get("planHash")).put("rosterChangesHash",review.get("rosterChangesHash")).put("groups",JSONArray(groupDigests)))
            return TemplateOwnerReview(hash,pages,reviewBinding,groupDigests,scopeId)
        }
    }

    private fun templateOwnerReviewBinding(review:JSONObject,templates:JSONArray)=digest(
        JSONObject().put("intentId",review.get("intentId")).put("planHash",review.get("planHash"))
            .put("rosterChangesHash",review.get("rosterChangesHash")).put("templates",JSONArray(rows(templates).map{digest(it)})))

    /** A recipient rotation may only replace the authenticated manifest reference. */
    fun templateBodyFingerprint(body:JSONObject):String {
        E2eeKeys.exact(body,setOf("format","kind","scopeId","scopeKind","resourceId","table","record","related","execution"))
        if(body.get("format")!="genesis-shared-record-v1"||body.get("kind")!="template"||
            body.get("scopeKind")!="project"||body.get("table")!="shared_templates")invalid()
        E2eeKeys.exact(body.getJSONObject("related"),emptySet())
        val source=body.getJSONObject("record")
        val record=JSONArray()
        for(key in source.keys().asSequence().filter{it!="manifest_json"}.sorted()){
            // Column names and private text are values, not keys of a signed command.
            val value=when(val raw=source.get(key)){
                is String->{
                    val encoded=try{Charsets.UTF_8.newEncoder().encode(CharBuffer.wrap(raw))}
                    catch(_ : CharacterCodingException){invalid()}
                    E2eeEnvelope.encode(ByteArray(encoded.remaining()).also{encoded.get(it)})
                }
                is Number->E2eeCommands.integer(raw)
                JSONObject.NULL->JSONObject.NULL
                else->invalid()
            }
            record.put(JSONArray().put(key).put(value))
        }
        return digest(JSONObject().put("format","genesis-template-body-fingerprint-v1").put("scopeId",body.get("scopeId"))
            .put("resourceId",body.get("resourceId")).put("execution",body.get("execution")).put("record",record))
    }

    /** Commit to all verified rekey bytes and the complete proposed product operations. */
    fun prepareTemplateOwnerReview(reviewInput:JSONObject,originalsInput:JSONObject,proofs:JSONArray,products:JSONArray,uploads:JSONArray,
        openProduct:(String)->E2eeSharedProduct):TemplateOwnerReview {
        val review=JSONObject(reviewInput.toString())
        val originals=JSONObject(originalsInput.toString())
        val intent=E2eeKeys.technical(review.getString("intentId"))
        val planHash=review.getString("planHash")
        val rosterChangesHash=review.getString("rosterChangesHash")
        E2eeEnvelope.decode(planHash,32);E2eeEnvelope.decode(rosterChangesHash,32)
        val templatePlans=rows(review.getJSONArray("templatePlans"))
        val originalRows=rows(originals.getJSONArray("templateRecords"))
        val auditRows=rows(originals.getJSONArray("auditRecords"))
        val templates=originalRows.associateBy{it.getString("templateId")}
        val audits=auditRows.associateBy{it.getString("templateId")+"\u0000"+it.getString("eventId")}.toMutableMap()
        val replacements=rows(JSONArray(proofs.toString())).associateBy{
            it.getString("templateId")+"\u0000"+if(it.isNull("eventId"))"" else it.getString("eventId")
        }.toMutableMap()
        val writes=rows(JSONArray(products.toString())).associateBy{it.getJSONObject("operation").getString("entityId")}.toMutableMap()
        val uploaded=rows(JSONArray(uploads.toString())).associateBy{file->
            E2eeKeys.exact(file,setOf("scopeId","objectId","revision","payloadHash"))
            val scope=E2eeKeys.technical(file.getString("scopeId"))
            val objectId=E2eeKeys.technical(file.getString("objectId"))
            if(E2eeCommands.integer(file.get("revision"),1)!=1L)invalid()
            E2eeEnvelope.decode(file.getString("payloadHash"),32)
            "$scope\u0000$objectId"
        }.toMutableMap()
        if(templates.size!=originalRows.size||templates.size!=templatePlans.size||audits.size!=auditRows.size||
            replacements.size!=proofs.length()||writes.size!=products.length()||uploaded.size!=uploads.length())invalid()
        var previous=""
        val plans=JSONArray()
        val staged=JSONArray()
        for(plan in templatePlans){
            val id=E2eeKeys.technical(plan.getString("templateId"))
            val library=plan.getString("libraryScopeId")
            val revision=E2eeCommands.integer(plan.get("revision"),1)
            val payloadHash=plan.getString("payloadHash")
            val priorRosterHash=plan.getString("priorRosterHash")
            val nextRosterHash=plan.getString("nextRosterHash")
            val original=templates[id]?:invalid()
            if(id<=previous||original.get("libraryScopeId")!=library||E2eeCommands.integer(original.get("revision"),1)!=revision||
                original.get("payloadHash")!=payloadHash)invalid()
            previous=id
            fun consume(eventId:String?,reference:JSONObject,operation:JSONObject?=null):Pair<String,JSONObject> {
                val key=id+"\u0000"+(eventId?:"")
                val proof=replacements.remove(key)?:invalid()
                E2eeKeys.exact(proof,setOf("format","templateId","eventId","previous","successor","rosterHash","fingerprint"))
                if(proof.get("format")!="genesis-protected-template-rekey-proof-v1"||proof.get("templateId")!=id||
                    proof.get("eventId")!=(eventId?:JSONObject.NULL)||proof.get("rosterHash")!=nextRosterHash)invalid()
                val fingerprint=proof.getString("fingerprint")
                val binding=JSONObject(proof.toString()).apply{remove("fingerprint")}
                val before=proof.getJSONObject("previous")
                val after=proof.getJSONObject("successor")
                E2eeKeys.exact(before,setOf("objectId","revision","size","sha256"))
                val prior=E2eeProtectedTemplateRecord.referenceRevision(reference)
                val successor=JSONObject(after.toString()).put("format","genesis-protected-shared-template-ref-v2")
                val next=E2eeProtectedTemplateRecord.referenceRevision(successor)
                if(fingerprint!=digest(binding)||E2eeCommands.integer(before.get("revision"),1)!=prior||
                    before.get("objectId")!=reference.get("objectId")||before.get("sha256")!=reference.get("sha256")||
                    E2eeCommands.integer(before.get("size"),1)!=E2eeCommands.integer(reference.get("size"),1)||
                    after.get("objectId")==reference.get("objectId")||next!=prior+1)invalid()
                val upload=uploaded.remove(library+"\u0000"+after.getString("objectId"))?:invalid()
                staged.put(JSONObject().put("proof",proof).put("upload",upload).put("operation",operation?:JSONObject.NULL))
                return digest(JSONObject().put("fileProof",fingerprint).put("upload",upload)) to successor
            }
            val entity="template:$id"
            var successorProductHash:Any=JSONObject.NULL
            var templateProof:Any=JSONObject.NULL
            if(!original.isNull("reference")){
                val write=writes.remove(entity)?:invalid()
                if(write.get("scopeId")!=library)invalid()
                val operation=E2eeProductContract.operation(write.getJSONObject("operation"))
                if(operation.get("kind")!="template"||operation.get("action")!="update"||
                    E2eeCommands.integer(operation.get("expectedRevision"))!=revision||operation.get("payloadHash")==payloadHash)invalid()
                val (proof,successor)=consume(null,original.getJSONObject("reference"),operation)
                val verified=openProduct(library).readPreparedUpdate(operation)
                if(verified.get("scopeId")!=library)invalid()
                val body=verified.getJSONObject("body")
                val manifest=body.getJSONObject("record").getString("manifest_json").toByteArray(Charsets.UTF_8)
                val actual=try{E2eeFileManifestJson.readPrivateValue(manifest)}finally{manifest.fill(0)}
                if(!E2eeProtectedTemplateRecord.isReference(actual)||!same(actual,successor)||
                    templateBodyFingerprint(body)!=original.opt("bodyFingerprint"))invalid()
                successorProductHash=digest(operation)
                templateProof=proof
            }
            val auditProofs=JSONArray()
            for(eventId in strings(plan.getJSONArray("auditEventIds"))){
                val audit=audits.remove(id+"\u0000"+eventId)?:invalid()
                if(audit.get("libraryScopeId")!=library)invalid()
                auditProofs.put(consume(eventId,audit.getJSONObject("reference")).first)
            }
            plans.put(JSONObject().put("templateId",id).put("libraryScopeId",library).put("revision",revision)
                .put("payloadHash",payloadHash).put("successorProductHash",successorProductHash).put("priorRosterHash",priorRosterHash)
                .put("nextRosterHash",nextRosterHash).put("templateProof",templateProof)
                .put("directoriesHash",digest(plan.getJSONArray("directories"))).put("auditProofsHash",digest(auditProofs)))
        }
        if(replacements.isNotEmpty()||writes.isNotEmpty()||audits.isNotEmpty()||uploaded.isNotEmpty())invalid()
        val fingerprint=digest(JSONObject().put("format","genesis-membership-template-owner-review-v1").put("intentId",intent)
            .put("planHash",planHash).put("rosterChangesHash",rosterChangesHash).put("plans",plans))
        val groups=rows(plans).groupBy{it.getString("libraryScopeId")}.map{(scopeId,libraryRows)->
            digest(JSONObject().put("format","genesis-membership-template-owner-group-v1")
                .put("libraryScopeId",scopeId).put("rows",JSONArray(libraryRows)))
        }.sorted()
        return TemplateOwnerReview(fingerprint,E2eeMembershipAtomicContract.pages("template-replacements",staged),
            templateOwnerReviewBinding(review,review.getJSONArray("templatePlans")),groups)
    }
    fun templateOwnerReviewFingerprint(review:JSONObject,originals:JSONObject,proofs:JSONArray,products:JSONArray,uploads:JSONArray,
        openProduct:(String)->E2eeSharedProduct):String =
        prepareTemplateOwnerReview(review,originals,proofs,products,uploads,openProduct).fingerprint
    private fun verifyTemplateScopeSignature(packet:JSONObject,directory:E2eeDirectory.Verified,current:()->Unit){
        val command=packet.getJSONObject("command")
        if(command.get("scopeId")!=directory.scopeId||command.get("ownerId")!=directory.ownerId)invalid()
        check(E2eeCommands.integer(command.get("expectedRevision"))==directory.checkpoint.revision&&
            command.get("checkpointHash")==directory.checkpoint.hash&&E2eeCommands.integer(command.get("securityEpoch"),1)==directory.securityEpoch){"E2EE_MEMBERSHIP_STALE"}
        val owner=directory.devices[command.getString("deviceId")]
        check(owner!=null&&!owner.revoked&&owner.role=="owner"&&owner.userId==directory.ownerId){"E2EE_OWNER_REQUIRED"}
        E2eeCommands.verify(packet,E2eeDirectory.signingKey(owner.signingKey));current()
    }
    fun verifyTemplateRotationApproval(input:JSONObject,intentId:String,planHash:String,reviewFingerprint:String,
        scope:JSONObject,directory:E2eeDirectory.Verified,current:()->Unit):JSONObject {
        val file=JSONObject(input.toString())
        E2eeKeys.exact(file,setOf("format","intentId","planHash","reviewFingerprint","rotationFingerprint","scopeId","packet"))
        val scopeId=scope.getString("scopeId")
        val rotationFingerprint=E2eeMembershipAtomicPreview.templateRotationReviewFingerprint(planHash,reviewFingerprint,listOf(scope))
        if(file.get("format")!="genesis-membership-template-rotation-v1"||file.get("intentId")!=intentId||file.get("planHash")!=planHash||
            file.get("reviewFingerprint")!=reviewFingerprint||file.get("rotationFingerprint")!=rotationFingerprint||file.get("scopeId")!=scopeId)invalid()
        verifyTemplateRosters(JSONArray(),mapOf(scopeId to directory),JSONArray().put(scope),current)
        val roles=JSONArray(rows(scope.getJSONArray("roles")).map{JSONObject().put("deviceId",it.get("deviceId")).put("role",it.get("role"))})
        val plan=JSONObject(scope.toString()).put("roles",roles)
        val packet=E2eeMembershipExchange.rotationShapeForHash(file.getJSONObject("packet"),
            E2eeMembershipAtomicContract.templateRotationHash(planHash,reviewFingerprint),plan)
        verifyTemplateScopeSignature(packet,directory,current)
        return file
    }
    /** A prefix of the owner's returned signatures cannot be staged. */
    fun combineTemplateScopeApprovals(review:JSONObject,verified:TemplateOwnerReview,input:JSONArray,
        directories:Map<String,E2eeDirectory.Verified>,current:()->Unit):JSONObject {
        if(verified.delegatedScopeId!=null)invalid()
        verified.requireBinding(review,review.getJSONArray("templatePlans"))
        val reviewFingerprint=verified.fingerprint
        val binding=E2eeMembershipAtomicContract.templateConsentPayload(JSONObject().put("intentId",review.get("intentId"))
            .put("planHash",review.get("planHash")).put("rosterChangesHash",review.get("rosterChangesHash"))
            .put("reviewFingerprint",reviewFingerprint))
        val required=rows(review.getJSONArray("templatePlans")).flatMap{rows(it.getJSONArray("directories"))}
            .map{it.getString("scopeId")}.toSortedSet()
        val replacements=linkedMapOf<String,JSONObject>()
        val publicationsByScope=mutableMapOf<String,MutableSet<String>>()
        for(page in rows(verified.pages))if(page.get("kind")=="template-replacements")for(replacement in rows(page.getJSONArray("items"))){
            val upload=replacement.getJSONObject("upload")
            val hash=digest(JSONObject().put("proof",replacement.get("proof")).put("upload",upload))
            val scopeId=upload.getString("scopeId")
            if(scopeId !in required||replacements.put(hash,replacement)!=null)invalid()
            publicationsByScope.getOrPut(scopeId){mutableSetOf()}.add(hash)
        }
        val accepted=mutableMapOf<String,Pair<JSONObject,JSONObject>>()
        val signed=mutableMapOf<String,JSONObject>()
        for(raw in rows(input)){
            current()
            val file=JSONObject(raw.toString())
            E2eeKeys.exact(file,setOf("format","intentId","planHash","reviewFingerprint","scopeId","consent","publications"))
            val scopeId=file.getString("scopeId")
            if(file.get("format")!="genesis-membership-template-owner-approval-v1"||file.get("intentId")!=review.get("intentId")||
                file.get("planHash")!=review.get("planHash")||file.get("reviewFingerprint")!=reviewFingerprint||scopeId !in required)invalid()
            val previous=accepted[scopeId]
            if(previous!=null){if(!same(previous.first,file))invalid();continue}
            val directory=directories[scopeId]?:invalid()
            val consent=file.getJSONObject("consent")
            E2eeKeys.exact(consent,setOf("command","signature"))
            val command=consent.getJSONObject("command")
            if(command.get("action")!="membership-template-owner-consent"||
                !same(E2eeMembershipAtomicContract.templateConsentPayload(command.getJSONObject("payload")),binding))invalid()
            verifyTemplateScopeSignature(consent,directory,current)
            val outstanding=publicationsByScope[scopeId].orEmpty().toMutableSet()
            val publications=file.getJSONArray("publications")
            if(publications.length()!=outstanding.size)invalid()
            for(publication in rows(publications)){
                E2eeKeys.exact(publication,setOf("command","signature"))
                val payload=publication.getJSONObject("command").getJSONObject("payload")
                E2eeMembershipAtomicContract.templatePublicationOperation(payload)
                val hash=payload.getString("replacementHash")
                if(payload.get("intentId")!=binding.get("intentId")||payload.get("planHash")!=binding.get("planHash")||
                    payload.get("reviewFingerprint")!=reviewFingerprint||!outstanding.remove(hash))invalid()
                val replacement=replacements[hash]?:invalid()
                E2eeMembershipAtomicContract.templateReplacement(JSONObject(replacement.toString()).put("publication",publication))
                verifyTemplateScopeSignature(publication,directory,current)
                signed[hash]=publication
            }
            accepted[scopeId]=file to consent
        }
        current()
        val pages=if(accepted.size!=required.size)JSONObject.NULL else {
            val consents=E2eeMembershipAtomicContract.pages("template-consents",JSONArray(required.map{accepted.getValue(it).second}))
            val publications=E2eeMembershipAtomicContract.pages("template-replacements",
                JSONArray(replacements.map{(hash,row)->JSONObject(row.toString()).put("publication",signed.getValue(hash))}))
            JSONArray(rows(consents)+rows(publications))
        }
        return JSONObject().put("acceptedApprovals",JSONArray(required.mapNotNull{accepted[it]?.first}))
            .put("requiredScopeCount",required.size).put("pages",pages)
    }
    /** Consent must cover all independently verified source directories. */
    fun verifyTemplateOwnerConsents(templates:JSONArray,input:JSONObject,approvals:JSONArray,peers:E2eeMembershipPeerPorts) {
        val payload=E2eeMembershipAtomicContract.templateConsentPayload(input)
        val required=rows(templates).flatMap{rows(it.getJSONArray("directories"))}.map{it.getString("scopeId")}.toMutableSet()
        check(required.size==approvals.length()){"E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE"}
        val packets=rows(JSONArray(approvals.toString()))
        val directories=verifyTemplateDirectories(templates,peers);peers.current()
        for(packet in packets){
            E2eeKeys.exact(packet,setOf("command","signature"))
            val command=packet.getJSONObject("command")
            val id=command.getString("scopeId")
            check(required.remove(id)){"E2EE_TEMPLATE_OWNER_CONSENT_INCOMPLETE"}
            val directory=directories[id]?:invalid()
            if(command.get("action")!="membership-template-owner-consent"||command.get("ownerId")!=directory.ownerId||
                !same(E2eeMembershipAtomicContract.templateConsentPayload(command.getJSONObject("payload")),payload))invalid()
            verifyTemplateScopeSignature(packet,directory,peers::current)
        }
    }
    fun recipients(anchor:JSONObject,scope:JSONObject,ports:E2eeMembershipPeerPorts,request:JSONObject,retained:Boolean=false):Boolean {
        ports.current();val id=anchor.getString("scopeId");val target=E2eeDeviceAccessContract.target(ports.target(id));ports.current()
        if(listOf("scopeId","ownerId","kind","resourceId").any{target.get(it)!=anchor.get(it)})invalid()
        val previous=ports.checkpoint(id);ports.current();val response=ports.directory(id);ports.current();val revision=E2eeCommands.integer(anchor.get("directoryRevision"),1);var frame:E2eeDirectory.Verified?=null
        val current=E2eeDirectory.verify(anchor.getString("ownerId"),id,target.getJSONObject("authority"),response.getJSONArray("events"),previous){if(it.checkpoint.revision==revision)frame=it};ports.current()
        val observed=frame?:invalid()
        if(observed.checkpoint.hash!=anchor.get("checkpointHash")||observed.generation!=E2eeCommands.integer(anchor.get("generation"),1)||observed.kind!=anchor.get("kind")||observed.resourceId!=anchor.get("resourceId")||observed.cryptoEpoch!=E2eeCommands.integer(scope.get("cryptoEpoch"),1)||observed.securityEpoch!=E2eeCommands.integer(scope.get("securityEpoch"),1))invalid()
        if(!retained&&current.checkpoint.revision!=revision)error("E2EE_MEMBERSHIP_STALE");val live=observed.devices.values.filter{!it.revoked};val roles=scope.getJSONArray("roles")
        if(live.size!=roles.length())invalid();for(role in rows(roles)){
            val device=observed.devices[role.getString("deviceId")]?:invalid()
            if(device.revoked||device.userId!=role.get("userId")||device.userId==anchor.get("ownerId")&&role.get("role")!="owner"||device.userId!=anchor.get("ownerId")&&role.get("role")=="owner")invalid()
        }
        val authorization=request.getJSONObject("authorization");val signer=observed.devices[authorization.getJSONObject("command").getString("deviceId")];var actorVerified=false
        if(signer!=null&&!signer.revoked&&signer.userId==request.getJSONObject("plan").get("actorId")&&signer.role in setOf("owner","writer")){
            E2eeCommands.verify(authorization,E2eeDirectory.signingKey(signer.signingKey));ports.current();actorVerified=true
        };ports.remember(target,response.getJSONArray("events"));ports.current();return actorVerified
    }
    class Collector(rawHeader:JSONObject,private val peers:E2eeMembershipPeerPorts,private val retained:Boolean=false){
        val header=request(rawHeader).also{if(!retained&&!it.has("createdAt"))error("E2EE_MEMBERSHIP_REVIEW_REQUIRED")};val fingerprint=fingerprint(header);private val plan=header.getJSONObject("plan")
        private var planAt=0;private var previewAt=0;private var productAt=0;private var finished=false;private var actorVerified=false
        private val anchors=mutableMapOf<String,JSONObject>();private val scopes=linkedMapOf<String,JSONObject>();private val products=mutableMapOf<String,JSONObject>();private val origins=linkedMapOf<String,JSONObject>()
        private var operation:JSONObject?=null;private val grants=mutableListOf<JSONObject>();private val unique=mutableSetOf<String>()
        @Synchronized fun consume(input:JSONObject){
            peers.current();if(finished)invalid();val part=part(input,header);val kind=part.getString("kind");val index=number(part.get("index"),9999).toInt();val page=part.getJSONObject("page")
            if(kind=="plan"){
                if(index!=planAt||previewAt!=0||productAt!=0)invalid();val pageKind=page.getString("kind")
                for(row in rows(page.getJSONArray("items"))){
                    val key=when(pageKind){
                        "operation"->{if(operation!=null)invalid();operation=JSONObject(row.toString());continue}
                        "operation-grants"->{grants.add(row);"grant:"+row.getString("projectId")}
                        "anchors"->{val scope=row.getString("scopeId");if(scope !in strings(plan.getJSONArray("scopeIds")))invalid();if(!retained&&!row.has("productIndexHash"))error("E2EE_MEMBERSHIP_REVIEW_REQUIRED");anchors[scope]=row;"anchor:"+scope}
                        "product-operations"->{val scope=row.getString("scopeId");if(scope !in strings(plan.getJSONArray("scopeIds")))invalid();val key="product:"+scope+"\u0000"+row.getString("intentId");products[key]=row
                            for(op in rows(row.getJSONArray("operations")))if(!unique.add("entity:"+scope+"\u0000"+op.getString("entityId")))invalid();key}
                        "acl"->"acl:"+row.getString("table")+"\u0000"+digest(E2eeMembershipContract.fields(row.getJSONObject("key")))
                        "clear-assignments","role-events"->pageKind+":"+row.getString("projectId")+"\u0000"+row.getString("userId")
                        "revoke-invitations"->pageKind+":"+row.getString("kind")+"\u0000"+row.getString("resourceId")+"\u0000"+row.getString("userId")
                        else->invalid()
                    };if(!unique.add(key))invalid()
                };if(pageKind=="acl")E2eeMembershipContract.changes(page.getJSONArray("items"));planAt++;return
            }
            val op=operation?:invalid();if(planAt!=plan.getJSONArray("pages").length()||anchors.keys.sorted()!=strings(plan.getJSONArray("scopeIds")))invalid()
            if(op.get("kind")=="project-grants"){if(grants.size>5000||op.getBoolean("allProjects")&&grants.isNotEmpty())invalid()}else if(grants.isNotEmpty())invalid()
            if(kind=="preview"){
                if(index!=previewAt||productAt!=0)invalid();val ref=header.getJSONArray("previewPages").getJSONObject(index)
                val checked=E2eeMembershipAtomicPreview.page(page,plan,digest(plan),number(ref.get("after"),5000).toInt(),anchors)
                for(scope in rows(checked.getJSONArray("scopePlans"))){val checkedActor=recipients(anchors[scope.getString("scopeId")]!!,scope,peers,header,retained);peers.current();actorVerified=actorVerified||checkedActor;scopes[scope.getString("scopeId")]=scope};previewAt++;return
            }
            if(previewAt!=header.getJSONArray("previewPages").length()||index!=productAt)invalid()
            for(packet in rows(page.getJSONArray("items"))){
                val command=packet.getJSONObject("command");val payload=command.getJSONObject("payload");val scope=command.getString("scopeId");val key="product:"+scope+"\u0000"+payload.getString("intentId");val expected=products[key]?:invalid();val anchor=anchors[scope]?:invalid()
                if(key in origins||!same(payload.get("operations"),expected.get("operations")))invalid();val proof=E2eeMembershipAtomicProofs.verify(plan,anchor,packet,peers);peers.current()
                origins[key]=JSONObject(proof.toString()).put("scopeId",scope).put("intentId",payload.get("intentId"))
            };productAt++
        }
        @Synchronized fun finish():JSONObject {
            peers.current();if(finished||!actorVerified||planAt!=plan.getJSONArray("pages").length()||previewAt!=header.getJSONArray("previewPages").length()||productAt!=header.getJSONArray("productPages").length()||origins.size!=products.size||scopes.keys.sorted()!=strings(plan.getJSONArray("scopeIds")))invalid();finished=true
            return JSONObject().put("fingerprint",fingerprint).put("scopes",JSONArray(scopes.values.map{JSONObject(it.toString())})).put("products",JSONArray(origins.values.map{JSONObject(it.toString())}))
        }
    }
}
