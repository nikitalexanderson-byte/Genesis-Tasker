package ru.genesis.calendar.security

import org.json.JSONArray
import org.json.JSONObject

internal object E2eeMembershipAtomicPreview {
    private const val LIBRARY_REQUEST_SET="genesis-membership-library-review-set-v1"
    const val MAX_LIBRARY_REQUEST_BYTES=32*1024*1024
    private fun invalid():Nothing=error("E2EE_MEMBERSHIP_REVIEW_MISMATCH")
    fun templateRotationReviewFingerprint(planHash:String,reviewFingerprint:String,scopes:List<JSONObject>):String {
        E2eeEnvelope.decode(planHash,32);E2eeEnvelope.decode(reviewFingerprint,32)
        val scopeHashes=JSONArray(scopes.map{E2eeMembershipAtomicContract.digest(it)})
        val binding=JSONObject().put("format","genesis-membership-template-rotation-review-v1").put("planHash",planHash)
            .put("reviewFingerprint",reviewFingerprint).put("scopes",scopeHashes)
        return E2eeMembershipAtomicContract.digest(binding)
    }
    private fun number(input:Any,min:Long=0,max:Long=9007199254740990L)=E2eeCommands.integer(input,min).also{if(it>max)invalid()}
    private fun scopeRow(row:JSONObject,anchor:JSONObject){
        E2eeKeys.exact(row,setOf("scopeId","ownerId","kind","resourceId","generation","directoryRevision","checkpointHash","cryptoEpoch","securityEpoch","roles","manifest"))
        if(listOf("scopeId","ownerId","kind","resourceId","checkpointHash").any{row.get(it)!=anchor.get(it)}||
            listOf("generation","directoryRevision").any{number(row.get(it),1)!=number(anchor.get(it),1)})invalid()
        number(row.get("cryptoEpoch"),1);number(row.get("securityEpoch"),1);val manifest=row.getJSONObject("manifest")
        E2eeKeys.exact(manifest,setOf("manifestHash","objectCount"));E2eeEnvelope.decode(manifest.getString("manifestHash"),32);number(manifest.get("objectCount"),0,Int.MAX_VALUE.toLong())
        val roles=row.getJSONArray("roles");if(roles.length() !in 1..E2eeDirectory.MAX_ROTATION_ROSTER)invalid();var previous=""
        for(at in 0 until roles.length()){
            val role=roles.getJSONObject(at);E2eeKeys.exact(role,setOf("deviceId","userId","role"));val device=E2eeKeys.technical(role.getString("deviceId"));E2eeKeys.technical(role.getString("userId"))
            if(device<=previous||!role.isNull("role")&&role.get("role") !in setOf("owner","writer","commenter","reader"))invalid();previous=device
        }
    }
    fun page(input:JSONObject,plan:JSONObject,hash:String,after:Int,anchors:Map<String,JSONObject>):JSONObject {
        val scopes=plan.getJSONArray("scopeIds");number(after,0,scopes.length().toLong());E2eeKeys.exact(input,setOf("intentId","planHash","changeHash","scopePlans","next"))
        if(hash!=E2eeMembershipAtomicContract.digest(E2eeMembershipAtomicContract.plan(plan))||input.get("intentId")!=plan.get("intentId")||input.get("planHash")!=hash||input.get("changeHash")!=E2eeMembershipAtomicContract.changeHash(plan))invalid()
        val rows=input.getJSONArray("scopePlans");if(rows.length()>200||after+rows.length()>scopes.length()||rows.length()==0&&after<scopes.length())invalid();val next=after+rows.length()
        if(next<scopes.length()){if(number(input.get("next"))!=next.toLong())invalid()}else if(!input.isNull("next"))invalid()
        for(index in 0 until rows.length())scopeRow(rows.getJSONObject(index),anchors[scopes.getString(after+index)]?:invalid())
        return JSONObject(input.toString())
    }
    fun templateLibrary(input:JSONObject,plan:JSONObject,template:JSONObject,rosterChangesHash:String):JSONObject {
        E2eeKeys.exact(input,setOf("intentId","planHash","changeHash","templateId","rosterChangesHash","scopePlan"))
        if(input.get("intentId")!=plan.get("intentId")||input.get("planHash")!=E2eeMembershipAtomicContract.digest(E2eeMembershipAtomicContract.plan(plan))||
            input.get("changeHash")!=E2eeMembershipAtomicContract.changeHash(plan)||input.get("templateId")!=template.get("templateId")||
            input.get("rosterChangesHash")!=rosterChangesHash)invalid()
        val directories=template.getJSONArray("directories")
        val bound=(0 until directories.length()).map{directories.getJSONObject(it)}.singleOrNull{it.get("scopeId")==template.get("libraryScopeId")}?:invalid()
        val anchor=JSONObject(bound.toString()).put("kind","project").put("resourceId",bound.get("projectId"))
        val scope=input.getJSONObject("scopePlan")
        scopeRow(scope,anchor)
        return JSONObject(scope.toString())
    }
    fun templateLibraryRequest(input:JSONObject,ownerId:String):JSONObject {
        E2eeKeys.exact(input,setOf("intentId","planHash","after","templateReview","rosterChangesHash","templateId","libraryOwner","templateHash","authorization"))
        val library=input.getJSONObject("libraryOwner")
        E2eeKeys.exact(library,setOf("ownerId","scopeId"))
        if(library.get("ownerId")!=ownerId||input.get("templateReview")!="library-scope"||number(input.get("after"))!=0L)invalid()
        val payload=JSONObject(input.toString()).apply{remove("authorization")}
        val expected=E2eeMembershipAtomicContract.stagingPayload("membership-atomic-preview",payload)
        val authorization=input.getJSONObject("authorization")
        E2eeKeys.exact(authorization,setOf("command","signature"))
        val command=authorization.getJSONObject("command")
        E2eeCommands.commandBytes(command).fill(0);E2eeEnvelope.decode(authorization.getString("signature"),64)
        if(command.get("action")!="membership-atomic-preview"||command.get("ownerId")==ownerId||
            !E2eeProductJson.same(command.get("payload"),expected))invalid()
        return JSONObject(input.toString())
    }
    fun readLibraryRequestFile(input:JSONObject,ownerId:String):List<JSONObject> {
        if(!input.has("format"))return listOf(templateLibraryRequest(input,ownerId))
        E2eeKeys.exact(input,setOf("format","requests"))
        val rows=input.getJSONArray("requests")
        if(input.get("format")!=LIBRARY_REQUEST_SET||rows.length() !in 2..10000)invalid()
        val requests=(0 until rows.length()).map{templateLibraryRequest(rows.getJSONObject(it),ownerId)}
            .sortedBy{it.getString("templateId")}
        val first=requests.first()
        for((index,row) in requests.withIndex()){
            if(row.get("templateId")==requests.getOrNull(index-1)?.get("templateId")||
                listOf("intentId","planHash","rosterChangesHash").any{row.get(it)!=first.get(it)}||
                row.getJSONObject("libraryOwner").get("scopeId")!=first.getJSONObject("libraryOwner").get("scopeId")||
                row.getJSONObject("authorization").getJSONObject("command").get("ownerId")!=
                first.getJSONObject("authorization").getJSONObject("command").get("ownerId"))invalid()
        }
        return requests
    }
    fun libraryRequestFile(requests:List<JSONObject>):JSONObject {
        val owner=requests.firstOrNull()?.getJSONObject("libraryOwner")?.getString("ownerId")?:invalid()
        if(requests.size==1)return templateLibraryRequest(requests.single(),owner)
        val packed=JSONObject().put("format",LIBRARY_REQUEST_SET).put("requests",JSONArray(requests))
        packed.put("requests",JSONArray(readLibraryRequestFile(packed,owner)))
        check(packed.toString().toByteArray(Charsets.UTF_8).size<=MAX_LIBRARY_REQUEST_BYTES){"E2EE_MEMBERSHIP_FILE_TOO_LARGE"}
        return packed
    }
    private const val GROUPED_LIBRARY_REVIEW="genesis-membership-library-grouped-review-v1"
    fun groupedLibraryRequestFile(request:JSONObject,groups:List<String>):JSONObject {
        val file=JSONObject().put("format",GROUPED_LIBRARY_REVIEW).put("request",request).put("groups",JSONArray(groups))
        check(file.toString().toByteArray(Charsets.UTF_8).size<=MAX_LIBRARY_REQUEST_BYTES){"E2EE_MEMBERSHIP_FILE_TOO_LARGE"}
        return file
    }
    fun readGroupedLibraryRequestFile(input:JSONObject,ownerId:String):Pair<List<JSONObject>,List<String>?> {
        if(input.opt("format")!=GROUPED_LIBRARY_REVIEW)return readLibraryRequestFile(input,ownerId) to null
        E2eeKeys.exact(input,setOf("format","request","groups"))
        val array=input.getJSONArray("groups")
        if(array.length() !in 2..10000)invalid()
        val groups=(0 until array.length()).map(array::getString)
        if(groups.zipWithNext().any{(a,b)->a>=b})invalid()
        groups.forEach{E2eeEnvelope.decode(it,32)}
        return readLibraryRequestFile(input.getJSONObject("request"),ownerId) to groups
    }
    fun templateLibraryHandoff(input:JSONObject,request:JSONObject):JSONObject {
        E2eeKeys.exact(input,setOf("intentId","planHash","changeHash","templateId","rosterChangesHash","scopePlan","template","recipientDeviceIds"))
        if(listOf("intentId","planHash","templateId","rosterChangesHash").any{input.get(it)!=request.get(it)})invalid()
        E2eeEnvelope.decode(input.getString("changeHash"),32)
        val template=input.getJSONObject("template")
        if(E2eeMembershipAtomicContract.digest(template)!=request.get("templateHash"))invalid()
        validateTemplateRows(JSONArray().put(template),emptyMap())
        val library=request.getJSONObject("libraryOwner")
        if(template.get("templateId")!=request.get("templateId")||template.get("libraryScopeId")!=library.get("scopeId"))invalid()
        val directories=template.getJSONArray("directories")
        val bound=(0 until directories.length()).map{directories.getJSONObject(it)}.singleOrNull{
            it.get("scopeId")==library.get("scopeId")&&it.get("ownerId")==library.get("ownerId")
        }?:invalid()
        val scope=input.getJSONObject("scopePlan")
        scopeRow(scope,JSONObject(bound.toString()).put("kind","project").put("resourceId",bound.get("projectId")))
        val roles=scope.getJSONArray("roles")
        val eligible=(0 until roles.length()).map{roles.getJSONObject(it)}.filterNot{it.isNull("role")}.map{it.getString("deviceId")}.toSet()
        val recipients=input.getJSONArray("recipientDeviceIds")
        if(recipients.length()>eligible.size)invalid()
        var previous=""
        for(index in 0 until recipients.length()){
            val id=E2eeKeys.technical(recipients.getString(index))
            if(id<=previous||id !in eligible)invalid()
            previous=id
        }
        return JSONObject().put("template",template).put("scopePlan",scope).put("recipientDeviceIds",recipients)
    }

    /** Catalogue coordinates still require independent directory and record verification. */
    fun templatePage(input:JSONObject,plan:JSONObject,hash:String,after:Int,anchors:Map<String,JSONObject>,
        expectedRosterChangesHash:String?=null):JSONObject {
        number(after,0,10000)
        E2eeKeys.exact(input,setOf("intentId","planHash","changeHash","rosterChangesHash","templatePlans","next"))
        if(hash!=E2eeMembershipAtomicContract.digest(E2eeMembershipAtomicContract.plan(plan))||
            input.get("intentId")!=plan.get("intentId")||input.get("planHash")!=hash||
            input.get("changeHash")!=E2eeMembershipAtomicContract.changeHash(plan))invalid()
        val rosterChangesHash=input.getString("rosterChangesHash")
        E2eeEnvelope.decode(rosterChangesHash,32)
        if(expectedRosterChangesHash!=null&&expectedRosterChangesHash!=rosterChangesHash)invalid()
        val rows=input.getJSONArray("templatePlans")
        val end=after+rows.length()
        if(rows.length()>50||end>10000)invalid()
        if(!input.isNull("next")&&(rows.length()==0||end>=10000||number(input.get("next"))!=end.toLong()))invalid()
        validateTemplateRows(rows,anchors)
        return JSONObject(input.toString())
    }

    private fun validateTemplateRows(rows:JSONArray,anchors:Map<String,JSONObject>){
        val projectAnchors=anchors.values.filter{it.get("kind")=="project"}.associateBy{it.getString("resourceId")}
        var previous=""
        for(index in 0 until rows.length()){
            val row=rows.getJSONObject(index)
            E2eeKeys.exact(row,setOf("templateId","libraryScopeId","revision","payloadHash","priorRosterHash","nextRosterHash","directories","auditEventIds"))
            val id=E2eeKeys.technical(row.getString("templateId"))
            val library=E2eeKeys.technical(row.getString("libraryScopeId"))
            number(row.get("revision"),1)
            for(key in listOf("payloadHash","priorRosterHash","nextRosterHash"))E2eeEnvelope.decode(row.getString(key),32)
            val directories=row.getJSONArray("directories")
            if(id<=previous||row.get("priorRosterHash")==row.get("nextRosterHash")||directories.length() !in 2..51)invalid()
            previous=id
            val events=row.getJSONArray("auditEventIds")
            if(events.length()>10000)invalid()
            var previousEvent=""
            for(at in 0 until events.length()){
                val event=E2eeKeys.technical(events.getString(at))
                if(event<=previousEvent)invalid()
                previousEvent=event
            }
            val scopes=mutableSetOf<String>()
            var previousProject=""
            for(at in 0 until directories.length()){
                val directory=directories.getJSONObject(at)
                E2eeKeys.exact(directory,setOf("projectId","scopeId","ownerId","generation","directoryRevision","checkpointHash"))
                val project=E2eeKeys.technical(directory.getString("projectId"))
                val scope=E2eeKeys.technical(directory.getString("scopeId"))
                E2eeKeys.technical(directory.getString("ownerId"))
                for(key in listOf("generation","directoryRevision"))number(directory.get(key),1)
                E2eeEnvelope.decode(directory.getString("checkpointHash"),32)
                if(project<=previousProject||!scopes.add(scope))invalid()
                previousProject=project
                val anchor=anchors[scope]?:projectAnchors[project]
                if(anchor!=null&&(anchor.get("kind")!="project"||anchor.get("resourceId")!=project||
                    listOf("scopeId","ownerId","checkpointHash").any{directory.get(it)!=anchor.get(it)}||
                    listOf("generation","directoryRevision").any{number(directory.get(it),1)!=number(anchor.get(it),1)}))invalid()
            }
            if(library !in scopes)invalid()
        }
    }

    fun templateRosterChangesDigest(rows:JSONArray):String {
        val changes=JSONArray()
        val byScope=mutableMapOf<String,JSONObject>()
        val byProject=mutableMapOf<String,String>()
        var previous=""
        for(index in 0 until rows.length()){
            val row=rows.getJSONObject(index)
            val id=row.getString("templateId")
            if(id<=previous)invalid()
            previous=id
            val directories=row.getJSONArray("directories")
            for(at in 0 until directories.length()){
                val directory=directories.getJSONObject(at)
                val project=directory.getString("projectId")
                val scope=directory.getString("scopeId")
                val priorScope=byProject.put(project,scope)
                val priorDirectory=byScope.put(scope,directory)
                if(priorScope!=null&&priorScope!=scope||priorDirectory!=null&&!E2eeProductJson.same(priorDirectory,directory))invalid()
            }
            changes.put(JSONObject().put("templateId",id)
                .put("priorRosterHash",row.getString("priorRosterHash")).put("nextRosterHash",row.getString("nextRosterHash")))
        }
        return E2eeMembershipAtomicContract.digest(JSONObject()
            .put("format","genesis-membership-template-roster-changes-v1").put("changes",changes))
    }

    fun requireCompleteTemplateRosterChanges(rows:JSONArray,expected:String) {
        if(templateRosterChangesDigest(rows)!=expected)invalid()
    }
}
