package ru.genesis.calendar.security

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

internal object E2eeMembershipAtomicProofs {
    private fun invalid():Nothing=error("E2EE_INVALID_RECEIPT")
    private fun number(value:Any,min:Long=0)=E2eeCommands.integer(value,min)
    private fun rows(value:JSONArray)=(0 until value.length()).map{value.getJSONObject(it)}
    private fun strings(value:JSONArray)=(0 until value.length()).map{value.getString(it)}
    private fun same(a:Any,b:Any)=E2eeProductJson.same(a,b)
    fun verify(plan:JSONObject,rawAnchor:JSONObject,raw:JSONObject,ports:E2eeMembershipPeerPorts,confirmed:Boolean=false):JSONObject=
        verify(plan,rawAnchor,raw,ports,confirmed,null)
    fun verify(plan:JSONObject,rawAnchor:JSONObject?,raw:JSONObject,ports:E2eeMembershipPeerPorts,confirmed:Boolean,
        context:E2eeMembershipAtomicContract.PacketContext?):JSONObject {
        ports.current();val anchor=rawAnchor?.let(E2eeMembershipAtomicContract::checkedAnchor)
        // The caller obtains this anchor from a hash-checked plan page.
        val kind=if(raw.getJSONObject("command").get("action")=="rotate-membership")"rotation-packets"else"product-packets"
        val packet=E2eeMembershipAtomicContract.page(JSONObject().put("kind",kind).put("items",JSONArray().put(raw))).getJSONArray("items").getJSONObject(0);val command=packet.getJSONObject("command")
        val scope=command.getString("scopeId");val owner=command.getString("ownerId");val revision=number(command.get("expectedRevision"))
        val originalScopes=strings(plan.getJSONArray("scopeIds"))
        if(scope !in (context?.scopeIds?:originalScopes)||command.getJSONObject("payload").get("membershipHash")!=(context?.changeHash?:E2eeMembershipAtomicContract.changeHash(plan)))invalid()
        if(anchor!=null){
            if(scope !in originalScopes||scope!=anchor.get("scopeId")||owner!=anchor.get("ownerId")||
                revision!=number(anchor.get("directoryRevision"),1)||command.get("checkpointHash")!=anchor.get("checkpointHash"))invalid()
        }else if(context?.hasTemplatePublications!=true||kind!="rotation-packets"||scope in originalScopes)invalid()
        val target=E2eeDeviceAccessContract.target(ports.target(scope));ports.current()
        if(target.get("scopeId")!=scope||target.get("ownerId")!=owner||
            (if(anchor==null)target.get("kind")!="project" else listOf("kind","resourceId").any{target.get(it)!=anchor.get(it)}))invalid()
        val previous=ports.checkpoint(scope);ports.current();val response=ports.directory(scope);ports.current();val events=response.getJSONArray("events");val frames=mutableMapOf<Long,E2eeDirectory.Verified>()
        val directory=E2eeDirectory.verify(owner,scope,target.getJSONObject("authority"),events,previous){if(it.checkpoint.revision==revision)frames[revision]=it};ports.current();val frame=frames[revision]?:invalid()
        if(frame.checkpoint.hash!=command.get("checkpointHash")||frame.ownerId!=owner||frame.kind!=target.get("kind")||frame.resourceId!=target.get("resourceId")||
            anchor!=null&&frame.generation!=number(anchor.get("generation"),1)||frame.securityEpoch!=number(command.get("securityEpoch"),1))invalid()
        val signer=frame.devices[command.getString("deviceId")]?:invalid();if(signer.revoked||signer.role !in setOf("owner","writer")||kind=="rotation-packets"&&(signer.role!="owner"||signer.userId!=owner))invalid()
        E2eeCommands.verify(packet,E2eeDirectory.signingKey(signer.signingKey));ports.current();val hash=E2eeCommands.hash(command);val next=if(revision<events.length())events.getJSONObject(revision.toInt())else null
        if(kind=="rotation-packets"){
            if(next!=null){if(E2eeCommands.hash(next.getJSONObject("command"))!=hash)error("E2EE_MEMBERSHIP_STALE")}
            else{if(confirmed||directory.checkpoint.revision!=revision)error("E2EE_MEMBERSHIP_STALE");E2eeDirectory.verify(owner,scope,target.getJSONObject("authority"),JSONArray(events.toString()).put(packet),directory.checkpoint);ports.current()}
        }else{
            val payload=command.getJSONObject("payload");E2eeKeys.exact(payload,setOf("intentId","membershipHash","operations"));val operations=rows(payload.getJSONArray("operations"));if(operations.size !in 1..100)invalid()
            for(operation in operations)if(E2eeProductContract.operation(operation).get("action")=="propose-complete")invalid()
            if(confirmed&&(next==null||next.getJSONObject("command").get("action")!="rotate-membership"||next.getJSONObject("command").getJSONObject("payload").get("membershipHash")!=payload.get("membershipHash")))invalid()
        }
        ports.remember(target,events);ports.current();return JSONObject().put("actorId",signer.userId).put("deviceId",signer.deviceId).put("commandHash",hash)
    }
    class TemplateAuthorizationVerifier(private val peers:E2eeMembershipPeerPorts){
        private val frames=mutableMapOf<String,E2eeDirectory.Verified>()
        fun verify(packet:JSONObject){
            val c=packet.getJSONObject("command");peers.current()
            if(c.get("action") !in setOf("membership-template-owner-consent","membership-template-publication"))invalid()
            val scope=c.getString("scopeId");val owner=c.getString("ownerId");val hash=c.getString("checkpointHash");val revision=number(c.get("expectedRevision"))
            val frame=frames.getOrPut("$scope\u0000$hash"){
                val target=E2eeDeviceAccessContract.target(peers.target(scope));peers.current()
                if(target.get("scopeId")!=scope||target.get("ownerId")!=owner||target.get("kind")!="project")invalid()
                val previous=peers.checkpoint(scope);peers.current()
                val response=peers.directory(scope);peers.current();var found:E2eeDirectory.Verified?=null
                E2eeDirectory.verify(owner,scope,target.getJSONObject("authority"),response.getJSONArray("events"),previous){
                    if(it.checkpoint.revision==revision)found=it
                }
                peers.current()
                (found?:invalid()).also{if(it.kind!="project"||it.resourceId!=target.get("resourceId")||it.checkpoint.hash!=hash)invalid()}
            }
            val signer=frame.devices[c.getString("deviceId")]?:invalid()
            if(frame.ownerId!=owner||frame.checkpoint.revision!=revision||frame.securityEpoch!=number(c.get("securityEpoch"),1)||
                signer.revoked||signer.role!="owner"||signer.userId!=owner)invalid()
            E2eeCommands.verify(packet,E2eeDirectory.signingKey(signer.signingKey));peers.current()
        }
    }
    interface ReadbackPorts {
        val peers:E2eeMembershipPeerPorts
        fun current()
        /** Implementations must read verified normal repositories. */
        fun scope(packet:JSONObject,receipt:JSONObject)
        fun product(packet:JSONObject,receipt:JSONObject)
        val supportsTemplateReadback:Boolean get()=false
        fun template(replacement:JSONObject):Unit=error("E2EE_TEMPLATE_REKEY_REQUIRED")
    }
    /** Complete signed proof + all ordinary repository readbacks. No signer,
     * network mutation, key forwarding or optimistic acknowledgement exists. */
    class ReceiptVerifier(rawPlan:JSONObject,rawPacketRefs:JSONArray,rawHeader:JSONObject,private val ports:ReadbackPorts,
        private val context:E2eeMembershipAtomicContract.PacketContext?=null){
        private val plan=E2eeMembershipAtomicContract.plan(rawPlan);private val packetRefs=E2eeMembershipAtomicContract.refs(rawPacketRefs,true)
        private val header=E2eeMembershipAtomicReceipts.header(rawHeader,plan,packetRefs,context);private val binding=E2eeMembershipAtomicContract.PacketBindings(plan)
        private val templatePackets=mutableListOf<JSONObject>();private val templateVerifier=TemplateAuthorizationVerifier(ports.peers)
        private val anchors=mutableMapOf<String,JSONObject>();private val planPages=mutableSetOf<Int>();private val packetPages=mutableSetOf<Int>();private val pages=mutableMapOf<Int,String>()
        private class Rotation(val packet:JSONObject,val hash:String)
        private class Product(val packet:JSONObject,val actor:String)
        private val rotations=mutableMapOf<String,Rotation>();private val products=mutableMapOf<String,Product>();private val scopes=mutableSetOf<String>();private val readProducts=mutableSetOf<String>();private var ready=false
        @Synchronized fun planPage(index:Int,input:JSONObject){
            ports.current();if(ready||packetPages.isNotEmpty()||index in planPages)invalid();val page=E2eeMembershipAtomicContract.page(input);val refs=plan.getJSONArray("pages")
            if(index !in 0 until refs.length()||!same(E2eeMembershipAtomicContract.pageRef(index,page),refs.getJSONObject(index)))invalid();binding.planPage(page)
            if(page.get("kind")=="anchors")for(anchor in rows(page.getJSONArray("items")))if(anchors.put(anchor.getString("scopeId"),anchor)!=null)invalid();planPages.add(index)
        }
        @Synchronized fun packetPage(index:Int,input:JSONObject){
            ports.current();val page=E2eeMembershipAtomicContract.page(input)
            if(ready||planPages.size!=plan.getJSONArray("pages").length()||index in packetPages||index !in 0 until packetRefs.length()||!same(E2eeMembershipAtomicContract.pageRef(index,page),packetRefs.getJSONObject(index)))invalid()
            val kind=page.getString("kind");val packets=rows(page.getJSONArray("items"))
            if(kind=="template-consents"||kind=="template-replacements"){
                if(context?.hasTemplatePublications!=true||!ports.supportsTemplateReadback)invalid()
                if(kind=="template-consents")for(packet in packets)templateVerifier.verify(packet)
                else for(row in packets){templateVerifier.verify(row.getJSONObject("publication"));templatePackets.add(row)}
                binding.packetPage(page);packetPages.add(index);return
            }
            if(kind !in setOf("rotation-packets","product-packets"))invalid()
            val verified=packets.map{packet->val anchor=anchors[packet.getJSONObject("command").getString("scopeId")];verify(plan,anchor,packet,ports.peers,true,context).also{ports.current()}}
            binding.packetPage(page)
            for((at,packet)in packets.withIndex()){
                val command=packet.getJSONObject("command");val scope=command.getString("scopeId")
                if(page.get("kind")=="rotation-packets")rotations[scope]=Rotation(packet,verified[at].getString("commandHash"))
                else products[scope+"\u0000"+command.getJSONObject("payload").getString("intentId")]=Product(packet,verified[at].getString("actorId"))
            };packetPages.add(index)
        }
        @Synchronized fun seal(){
            ports.current();if(planPages.size!=plan.getJSONArray("pages").length()||packetPages.size!=packetRefs.length())invalid()
            val bound=binding.complete()
            if(if(context==null)bound.hasTemplatePublications else bound!=context)invalid()
            ready=true
        }
        @Synchronized fun consume(index:Int,input:JSONObject){
            ports.current();if(!ready)invalid();val page=E2eeMembershipAtomicReceipts.page(input);val ref=E2eeMembershipAtomicReceipts.ref(index,page);val refs=header.getJSONArray("pages")
            if(index !in 0 until refs.length()||!same(ref,refs.getJSONObject(index)))invalid();pages[index]?.let{if(it!=ref.get("pageHash"))invalid();return};val items=rows(page.getJSONArray("items"))
            if(page.get("kind")=="scopes"){
                for(row in items){val scope=row.getString("scopeId");val stored=rotations[scope]?:invalid();if(scope in scopes)invalid();val command=stored.packet.getJSONObject("command");val payload=command.getJSONObject("payload");val result=row.getJSONObject("result")
                    val bytes=(command.getString("checkpointHash")+"\u0000"+stored.hash).toByteArray(Charsets.UTF_8);val checkpoint=try{E2eeEnvelope.encode(MessageDigest.getInstance("SHA-256").digest(bytes))}finally{bytes.fill(0)}
                    if(row.get("ownerId")!=command.get("ownerId")||number(result.get("directoryRevision"),1)!=number(command.get("expectedRevision"))+1||result.get("checkpointHash")!=checkpoint
                        ||number(result.get("cryptoEpoch"),1)!=number(payload.get("cryptoEpoch"),1)||number(result.get("securityEpoch"),1)!=number(payload.get("securityEpoch"),1)||result.get("signInRequired")!=(payload.getJSONArray("revokedDeviceIds").length()>0))invalid()
                }
                for(row in items){ports.scope(JSONObject(rotations[row.getString("scopeId")]!!.packet.toString()),JSONObject(row.toString()));ports.current()};for(row in items)scopes.add(row.getString("scopeId"))
            }else{
                for(row in items){val key=row.getString("scopeId")+"\u0000"+row.getString("intentId");val stored=products[key]?:invalid();if(stored.actor!=row.get("actorId")||key in readProducts)invalid()
                    val operations=rows(stored.packet.getJSONObject("command").getJSONObject("payload").getJSONArray("operations"));val results=rows(row.getJSONObject("result").getJSONArray("results"));if(results.size!=operations.size)invalid()
                    for(operation in operations){val result=results.singleOrNull{it.get("entityId")==operation.get("entityId")}?:invalid();if(number(result.get("revision"),1)!=number(operation.get("expectedRevision"))+1||result.get("payloadHash")!=operation.get("payloadHash"))invalid()}
                }
                for(row in items){ports.product(JSONObject(products[row.getString("scopeId")+"\u0000"+row.getString("intentId")]!!.packet.toString()),JSONObject(row.toString()));ports.current()};for(row in items)readProducts.add(row.getString("scopeId")+"\u0000"+row.getString("intentId"))
            };pages[index]=ref.getString("pageHash")
        }
        @Synchronized fun finish():JSONObject {
            ports.current();if(!ready||pages.size!=header.getJSONArray("pages").length()||
                scopes.sorted()!=(context?.scopeIds?:strings(plan.getJSONArray("scopeIds")))||readProducts.size!=products.size)invalid()
            for(row in templatePackets){ports.template(JSONObject(row.toString()));ports.current()}
            return JSONObject(header.toString())
        }
        override fun toString()="E2eeMembershipAtomicReceiptVerifier([redacted])"
    }
}
