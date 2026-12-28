package ru.genesis.calendar.security

import org.json.JSONObject
import java.security.MessageDigest

internal class E2eeRecoveryReplacementRefused : IllegalStateException("E2EE_RECOVERY_REPLACEMENT_REFUSED")

/** Durable confirmation state, shared across repeated calls and cold starts. */
internal class E2eeRecoveryReplacementOperation(private val device:E2eeScopeDevice,private val send:(JSONObject)->JSONObject,
    private val directory:(String)->JSONObject,private val current:()->Unit) {
    private fun invalid():Nothing=error("E2EE_RECOVERY_REPLACEMENT_INVALID")
    private fun checkCurrent(){current();device.requireOpen()}
    data class Status(val operationId:String,val phase:String)
    private fun store()=E2eeDeviceDocument(device,"recovery-replacement:current-v2",{value->
        E2eeKeys.exact(value,setOf("protocol","phase","submission","receipt"))
        val phase=value.getString("phase");val request=value.getJSONObject("submission");val plan=request.getJSONObject("plan")
        val hasReceipt=!value.isNull("receipt")
        if(value.getInt("protocol")!=2||phase !in setOf("prepared","submitted","confirmed","cancelled","refused")||
            (phase=="confirmed")!=hasReceipt||plan.get("ownerId")!=device.ownerId||
            request.getJSONObject("authorization").getJSONObject("command").get("deviceId")!=device.deviceId)invalid()
        E2eeKeys.technical(plan.getString("operationId"))
        value
    },::checkCurrent)
    private fun operationId(value:JSONObject)=value.getJSONObject("submission").getJSONObject("plan").getString("operationId")

    @Synchronized fun status():Status? {
        checkCurrent()
        return store().load()?.value?.let{Status(operationId(it),it.getString("phase"))}
    }

    private fun authenticate(request:JSONObject):String {
        val plan=request.getJSONObject("plan")
        val hash=E2eeRecoveryReplacementPlan.verify(plan,request.getJSONObject("proofs"),plan.getJSONObject("previousAuthority"),
            plan.getJSONObject("replacementKit").getJSONObject("authority"),::checkCurrent)
        val command=E2eeCommands.verify(request.getJSONObject("authorization"),device.keys().signing.public);checkCurrent()
        val payload=command.getJSONObject("payload");E2eeKeys.exact(payload,setOf("planHash"))
        if(command.get("action")!="commit-recovery-replacement-v2"||command.get("operationId")!=plan.get("operationId")||
            command.get("ownerId")!=device.ownerId||command.get("scopeId")!="personal:${device.ownerId}"||command.get("deviceId")!=device.deviceId||
            payload.get("planHash")!=hash||request.getJSONArray("scopes").length()!=plan.getJSONArray("scopes").length())invalid()
        return hash
    }
    @Synchronized fun prepare(source:JSONObject) {
        checkCurrent()
        val store=store()
        val saved=store.load()
        check(saved?.value?.getString("phase") !in setOf("prepared","submitted")){"E2EE_RECOVERY_REPLACEMENT_PENDING"}
        val request=JSONObject(source.toString())
        authenticate(request)
        store.save(JSONObject().put("protocol",2).put("phase","prepared").put("submission",request).put("receipt",JSONObject.NULL),saved?.serial)
    }
    @Synchronized fun cancel(operation:String) {
        val store=store();val saved=store.load()?:invalid()
        check(operationId(saved.value)==operation&&saved.value.get("phase")=="prepared"){"E2EE_RECOVERY_REPLACEMENT_PENDING"}
        store.save(saved.value.put("phase","cancelled"),saved.serial)
    }
    @Synchronized fun submit(operation:String):JSONObject {
        val store=store();var saved=store.load()?:invalid()
        if(operationId(saved.value)!=operation||saved.value.get("phase") in setOf("cancelled","refused"))invalid()
        saved.value.optJSONObject("receipt")?.let{return it}
        val request=saved.value.getJSONObject("submission");val hash=authenticate(request)
        if(saved.value.get("phase")=="prepared")saved=store.save(saved.value.put("phase","submitted"),saved.serial)
        checkCurrent()
        val receipt=try{send(JSONObject(request.toString()))}catch(error:E2eeRecoveryReplacementRefused){
            checkCurrent()
            store.save(saved.value.put("phase","refused"),saved.serial)
            throw error
        }
        checkCurrent()
        E2eeKeys.exact(receipt,setOf("protocol","operationId","planHash","scopes"))
        val plan=request.getJSONObject("plan");val anchors=plan.getJSONArray("scopes");val packets=request.getJSONArray("scopes")
        val rows=receipt.getJSONArray("scopes")
        if(receipt.getInt("protocol")!=2||receipt.get("operationId")!=operation||receipt.get("planHash")!=hash||rows.length()!=anchors.length())invalid()
        for(index in 0 until anchors.length()){
            val anchor=anchors.getJSONObject(index);val row=rows.getJSONObject(index)
            E2eeKeys.exact(row,setOf("scopeId","directoryRevision","checkpointHash"))
            val event=packets.getJSONObject(index).getJSONObject("directoryEvent").getJSONObject("command")
            val previous=anchor.getString("checkpointHash");E2eeEnvelope.decode(previous,32)
            val checkpoint=E2eeEnvelope.encode(MessageDigest.getInstance("SHA-256").digest((previous+"\u0000"+E2eeCommands.hash(event)).toByteArray(Charsets.UTF_8)))
            val revision=anchor.getLong("directoryRevision")+1;val scope=anchor.getString("scopeId")
            if(row.get("scopeId")!=scope||row.getLong("directoryRevision")!=revision||row.get("checkpointHash")!=checkpoint)invalid()
            val observed=directory(scope);checkCurrent()
            E2eeDirectory.verify(device.ownerId,scope,anchor.getJSONObject("genesisAuthority"),observed.getJSONArray("events"),E2eeDirectory.Checkpoint(revision,checkpoint))
            checkCurrent()
        }
        store.save(saved.value.put("phase","confirmed").put("receipt",receipt),saved.serial)
        return receipt
    }
}
