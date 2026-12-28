package ru.genesis.calendar.security

import org.json.JSONObject
import org.json.JSONArray
import java.security.PrivateKey
import java.security.MessageDigest

/** Proofs for a proposed recovery transition, before any scope or archive is updated. */
internal object E2eeRecoveryReplacementPlan {
    private fun invalid():Nothing=error("E2EE_RECOVERY_REPLACEMENT_INVALID")
    private fun pin(input:JSONObject):JSONObject {
        E2eeKeys.exact(input,setOf("signingKey","receivingKey"))
        E2eeEnvelope.decode(input.getString("signingKey"),91)
        E2eeEnvelope.decode(input.getString("receivingKey"),65)
        return input
    }
    private fun samePin(a:JSONObject,b:JSONObject)=a.get("signingKey")==b.get("signingKey")&&a.get("receivingKey")==b.get("receivingKey")

    private fun command(source:JSONObject):JSONObject {
        val plan=JSONObject(source.toString())
        E2eeKeys.exact(plan,setOf("protocol","ownerId","operationId","personalScopeId","previousAuthority","replacementKit","scopes","originalArchives"))
        val owner=E2eeKeys.technical(plan.getString("ownerId"))
        val operation=E2eeKeys.technical(plan.getString("operationId"))
        val personalScopeId=E2eeKeys.technical(plan.getString("personalScopeId"))
        val previous=pin(plan.getJSONObject("previousAuthority"))
        val kit=plan.getJSONObject("replacementKit")
        E2eeKeys.exact(kit,setOf("protocol","ownerId","authority","protectedKeys"))
        val replacement=pin(kit.getJSONObject("authority"))
        val bundle=kit.getJSONObject("protectedKeys")
        E2eeKeys.exact(bundle,setOf("protocol","ownerId","purpose","salt","nonce","ciphertext"))
        if(E2eeCommands.integer(plan.get("protocol"))!=2L||E2eeCommands.integer(kit.get("protocol"))!=1L||kit.get("ownerId")!=owner||
            E2eeCommands.integer(bundle.get("protocol"))!=1L||bundle.get("ownerId")!=owner||bundle.get("purpose")!="recovery-authority"||
            previous.get("signingKey")==replacement.get("signingKey")||previous.get("receivingKey")==replacement.get("receivingKey"))invalid()
        E2eeEnvelope.decode(bundle.getString("salt"),32)
        E2eeEnvelope.decode(bundle.getString("nonce"),12)
        E2eeEnvelope.decode(bundle.getString("ciphertext"),16,65552)
        val scopes=plan.getJSONArray("scopes")
        val archives=plan.getJSONArray("originalArchives")
        if(scopes.length() !in 1..4096||archives.length()>4096)invalid()
        var priorScope=""
        var personal:JSONObject?=null
        for(index in 0 until scopes.length()){
            val scope=scopes.getJSONObject(index)
            E2eeKeys.exact(scope,setOf("scopeId","generation","directoryRevision","checkpointHash","cryptoEpoch","securityEpoch","genesisAuthority","rotationHash","historyCapsulesHash"))
            val id=E2eeKeys.technical(scope.getString("scopeId"))
            if(id<=priorScope||E2eeCommands.integer(scope.get("directoryRevision"),1)>=E2eeDirectory.MAX_EVENTS)invalid()
            priorScope=id
            for(field in listOf("generation","cryptoEpoch","securityEpoch"))E2eeCommands.integer(scope.get(field),1)
            for(field in listOf("checkpointHash","rotationHash","historyCapsulesHash"))E2eeEnvelope.decode(scope.getString(field),32)
            pin(scope.getJSONObject("genesisAuthority"))
            if(id==personalScopeId)personal=scope
        }
        val anchor=personal?:invalid()
        var previousArchive=""
        val replacements=mutableSetOf<String>()
        for(index in 0 until archives.length()){
            val archive=archives.getJSONObject(index)
            E2eeKeys.exact(archive,setOf("sourceId","sourceHash","replacementId","replacementHash","contentManifestHash"))
            val id=E2eeKeys.technical(archive.getString("sourceId"))
            val nextId=E2eeKeys.technical(archive.getString("replacementId"))
            if(id<=previousArchive||id==nextId||!replacements.add(nextId))invalid()
            previousArchive=id
            for(field in listOf("sourceHash","replacementHash","contentManifestHash"))E2eeEnvelope.decode(archive.getString(field),32)
        }
        return JSONObject().put("protocol",1).put("ownerId",owner).put("scopeId",anchor.getString("scopeId")).put("deviceId","recovery")
            .put("action","approve-recovery-replacement-v2").put("expectedRevision",anchor.getLong("directoryRevision"))
            .put("checkpointHash",anchor.getString("checkpointHash")).put("securityEpoch",anchor.getLong("securityEpoch"))
            .put("operationId",operation).put("payload",JSONObject().put("plan",plan))
    }

    fun prove(source:JSONObject,previousKit:JSONObject,previousSecret:ByteArray,replacementSecret:ByteArray,current:()->Unit):JSONObject {
        if(previousSecret.size!=32||replacementSecret.size!=32)invalid()
        val prior=previousSecret.copyOf()
        val next=replacementSecret.copyOf()
        try{
            val packet=command(source)
            val plan=packet.getJSONObject("payload").getJSONObject("plan")
            val previous=JSONObject(previousKit.toString())
            if(!samePin(pin(previous.getJSONObject("authority")),plan.getJSONObject("previousAuthority"))||MessageDigest.isEqual(prior,next))invalid()
            val owner=plan.getString("ownerId")
            current();val previousKeys=E2eeKeys.recoverAuthority(owner,prior,previous);current()
            val replacementKeys=E2eeKeys.recoverAuthority(owner,next,plan.getJSONObject("replacementKit"));current()
            return JSONObject().put("previous",E2eeCommands.sign(packet,previousKeys.signing.private).getString("signature"))
                .put("replacement",E2eeCommands.sign(packet,replacementKeys.signing.private).getString("signature")).also{current()}
        }finally{prior.fill(0);next.fill(0)}
    }

    fun verify(source:JSONObject,proofSource:JSONObject,previous:JSONObject,replacement:JSONObject,current:()->Unit):String {
        val packet=command(source)
        val plan=packet.getJSONObject("payload").getJSONObject("plan")
        val proofs=JSONObject(proofSource.toString())
        E2eeKeys.exact(proofs,setOf("previous","replacement"))
        val prior=plan.getJSONObject("previousAuthority")
        val next=plan.getJSONObject("replacementKit").getJSONObject("authority")
        if(!samePin(pin(previous),prior)||!samePin(pin(replacement),next))invalid()
        current()
        for((role,authority) in listOf("previous" to prior,"replacement" to next)){
            E2eeCommands.verify(JSONObject().put("command",packet).put("signature",proofs.getString(role)),
                E2eeDirectory.signingKey(authority.getString("signingKey")))
            current()
        }
        return E2eeCommands.hash(packet).also{current()}
    }

    private fun digest(value:Any):String {
        val bytes=E2eeCommands.canonical(value)
        return try{E2eeEnvelope.encode(MessageDigest.getInstance("SHA-256").digest(bytes))}finally{bytes.fill(0)}
    }

    fun submission(source:JSONObject,prepared:List<E2eeRecoveryReplacementScope.Prepared>,previousKit:JSONObject,
        previousSecret:ByteArray,replacementSecret:ByteArray,deviceId:String,deviceSigningKey:PrivateKey,current:()->Unit):JSONObject {
        if(previousSecret.size!=32||replacementSecret.size!=32)invalid()
        val prior=previousSecret.copyOf();val next=replacementSecret.copyOf()
        try{
            val base=command(source);val plan=base.getJSONObject("payload").getJSONObject("plan")
            val entries=plan.getJSONArray("scopes");val owner=plan.getString("ownerId")
            val oldKit=JSONObject(previousKit.toString());val nextKit=plan.getJSONObject("replacementKit")
            val scopes=prepared.map{E2eeRecoveryReplacementScope.Prepared(JSONObject(it.rotation.toString()),JSONArray(it.historyCapsules.toString()),JSONObject(it.anchor.toString()))}
            E2eeKeys.technical(deviceId)
            if(deviceId=="recovery"||scopes.size!=entries.length()||!samePin(pin(oldKit.getJSONObject("authority")),plan.getJSONObject("previousAuthority"))||
                MessageDigest.isEqual(prior,next))invalid()
            current();val previousKeys=E2eeKeys.recoverAuthority(owner,prior,oldKit);current()
            val nextKeys=E2eeKeys.recoverAuthority(owner,next,nextKit);current()
            val planHash=E2eeCommands.hash(base)
            val proofs=JSONObject().put("previous",E2eeCommands.sign(base,previousKeys.signing.private).getString("signature"))
                .put("replacement",E2eeCommands.sign(base,nextKeys.signing.private).getString("signature"));current()
            val packets=JSONArray()
            for((index,scope) in scopes.withIndex()){
                val anchor=entries.getJSONObject(index)
                if(digest(scope.anchor)!=digest(anchor)||digest(scope.rotation)!=anchor.getString("rotationHash")||
                    digest(scope.historyCapsules)!=anchor.getString("historyCapsulesHash"))invalid()
                val event=JSONObject(base.toString()).put("scopeId",anchor.getString("scopeId")).put("action","replace-recovery")
                    .put("expectedRevision",anchor.getLong("directoryRevision")).put("checkpointHash",anchor.getString("checkpointHash"))
                    .put("securityEpoch",anchor.getLong("securityEpoch"))
                val payload=JSONObject().put("protocol",2).put("planHash",planHash).put("kit",nextKit)
                    .put("rotation",scope.rotation).put("historyCapsules",scope.historyCapsules)
                    .put("originalArchives",if(anchor.get("scopeId")==base.get("scopeId"))plan.getJSONArray("originalArchives")else JSONArray())
                event.put("payload",payload)
                payload.put("selfProof",E2eeCommands.sign(event,nextKeys.signing.private).getString("signature"));current()
                val signed=E2eeCommands.sign(event,previousKeys.signing.private);current()
                packets.put(JSONObject().put("rotation",scope.rotation).put("historyCapsules",scope.historyCapsules).put("directoryEvent",signed))
            }
            val confirmation=JSONObject(base.toString()).put("deviceId",deviceId).put("action","commit-recovery-replacement-v2")
                .put("payload",JSONObject().put("planHash",planHash))
            val authorization=E2eeCommands.sign(confirmation,deviceSigningKey);current()
            return JSONObject().put("plan",plan).put("proofs",proofs).put("scopes",packets).put("authorization",authorization)
        }finally{prior.fill(0);next.fill(0)}
    }
}
