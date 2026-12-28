package ru.genesis.calendar.security

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID

internal object E2eeRecoveryReplacementScope {
    data class Source(val ownerId:String,val scopeId:String,val genesisAuthority:JSONObject,val checkpoint:E2eeDirectory.Checkpoint,
        val events:JSONArray,val retiredManifest:JSONObject)
    class Prepared(val rotation:JSONObject,val historyCapsules:JSONArray,val anchor:JSONObject) {
        override fun toString()="E2eeRecoveryReplacementScope.Prepared([redacted])"
    }
    private fun invalid():Nothing=error("E2EE_RECOVERY_REPLACEMENT_INVALID")
    private fun hash(value:Any):String {
        val bytes=E2eeCommands.canonical(value)
        return try{E2eeEnvelope.encode(MessageDigest.getInstance("SHA-256").digest(bytes))}finally{bytes.fill(0)}
    }

    /** Prepares the encrypted grants. The account-level operation confirms the
     * full inventory and applies every verified scope in one transaction. */
    fun prepare(input:Source,oldKit:JSONObject,oldSecret:ByteArray,nextKit:JSONObject,nextSecret:ByteArray,current:()->Unit):Prepared {
        if(oldSecret.size!=32||nextSecret.size!=32)invalid()
        val previous=oldSecret.copyOf();val replacement=nextSecret.copyOf()
        var root:ByteArray?=null
        try{
            val owner=input.ownerId;val scope=input.scopeId
            val pin=JSONObject(input.genesisAuthority.toString())
            val previousKit=JSONObject(oldKit.toString());val replacementKit=JSONObject(nextKit.toString())
            val manifest=JSONObject(input.retiredManifest.toString())
            E2eeKeys.exact(manifest,setOf("manifestHash","objectCount"))
            val manifestHash=manifest.getString("manifestHash");E2eeEnvelope.decode(manifestHash,32)
            val count=E2eeCommands.integer(manifest.get("objectCount"))
            val previousAuthority=previousKit.getJSONObject("authority");val newAuthority=replacementKit.getJSONObject("authority")
            if(previousKit.get("ownerId")!=owner||replacementKit.get("ownerId")!=owner||count>Int.MAX_VALUE||
                previousAuthority.get("signingKey")==newAuthority.get("signingKey")||previousAuthority.get("receivingKey")==newAuthority.get("receivingKey")||
                MessageDigest.isEqual(previous,replacement))invalid()
            val frames=linkedMapOf<Long,E2eeDirectory.Verified>()
            current();val directory=E2eeDirectory.verify(owner,scope,pin,input.events,input.checkpoint){frames[it.cryptoEpoch]=it};current()
            val currentAuthority=directory.recoveryKit.getJSONObject("authority")
            if(directory.state!="active"||directory.checkpoint!=input.checkpoint||directory.checkpoint.revision>=E2eeDirectory.MAX_EVENTS||
                currentAuthority.get("signingKey")!=previousAuthority.get("signingKey")||currentAuthority.get("receivingKey")!=previousAuthority.get("receivingKey"))invalid()
            val recipients=directory.devices.values.filter{!it.revoked}.sortedBy{it.deviceId}
            if(recipients.size !in 1..E2eeDirectory.MAX_ROTATION_RECIPIENTS||frames.size.toLong()!=directory.cryptoEpoch)invalid()
            val priorKeys=E2eeKeys.recoverAuthority(owner,previous,previousKit);current()
            val newKeys=E2eeKeys.recoverAuthority(owner,replacement,replacementKit);current()
            val receiving=newAuthority.getString("receivingKey")
            val history=JSONArray()
            val activeHistory=directory.recoveryHistory.associate{it.cryptoEpoch to it.capsule}
            for(frame in frames.values){
                val context=E2eeKeys.RootRecipient(owner,scope,frame.cryptoEpoch,frame.keyId,"recovery")
                val capsule=E2eeKeys.forwardRoot(activeHistory[frame.cryptoEpoch]?:frame.recoveryCapsule,priorKeys.receiving,context,receiving,context);current()
                E2eeKeys.openRoot(capsule,newKeys.receiving,context);current()
                history.put(JSONObject().put("cryptoEpoch",frame.cryptoEpoch).put("keyId",frame.keyId).put("capsule",capsule))
            }
            val fresh=E2eeKeys.freshSecret();root=fresh
            val keyId=UUID.randomUUID().toString();val epoch=directory.cryptoEpoch+1
            val capsules=JSONArray()
            for(recipient in recipients){
                val capsule=E2eeKeys.sealRoot(fresh,recipient.receivingKey,E2eeKeys.RootRecipient(owner,scope,epoch,keyId,recipient.deviceId));current()
                capsules.put(JSONObject().put("deviceId",recipient.deviceId).put("capsule",capsule))
            }
            val context=E2eeKeys.RootRecipient(owner,scope,epoch,keyId,"recovery")
            val recovery=E2eeKeys.sealRoot(fresh,receiving,context);current()
            E2eeKeys.openRoot(recovery,newKeys.receiving,context);current()
            val rotation=JSONObject().put("cryptoEpoch",epoch).put("securityEpoch",directory.securityEpoch+1).put("keyId",keyId)
                .put("capsules",capsules).put("recoveryCapsule",recovery).put("retiredManifestHash",manifestHash).put("retiredObjectCount",count)
            val anchor=JSONObject().put("scopeId",scope).put("generation",directory.generation).put("cryptoEpoch",directory.cryptoEpoch)
                .put("securityEpoch",directory.securityEpoch).put("directoryRevision",directory.checkpoint.revision).put("checkpointHash",directory.checkpoint.hash)
                .put("genesisAuthority",pin).put("rotationHash",hash(rotation)).put("historyCapsulesHash",hash(history))
            current();return Prepared(rotation,history,anchor)
        }finally{previous.fill(0);replacement.fill(0);root?.fill(0)}
    }
}
