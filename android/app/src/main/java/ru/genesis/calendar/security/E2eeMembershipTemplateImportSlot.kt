package ru.genesis.calendar.security

import org.json.JSONObject

/** Device-local originals. Opening a slot does not verify or authorize an operation. */
internal class E2eeMembershipTemplateImportSlot(device:E2eeScopeDevice,binding:Binding,private val current:()->Unit){
    data class Binding(val intentId:String,val planHash:String,val preparationFingerprint:String,
        val kind:String,val slotId:String,val reviewFingerprint:String?){
        fun json()=JSONObject().put("intentId",intentId).put("planHash",planHash)
            .put("preparationFingerprint",preparationFingerprint).put("kind",kind).put("slotId",slotId)
            .put("reviewFingerprint",reviewFingerprint?:JSONObject.NULL)
    }
    companion object {
        const val PREFIX="membership-template-import:"
        private const val FORMAT="genesis-membership-template-import-local-v1"
        private fun invalid():Nothing=error("E2EE_MEMBERSHIP_REVIEW_MISMATCH")
        private fun id(ownerId:String,binding:JSONObject)=PREFIX+E2eeMembershipAtomicContract.digest(
            JSONObject().put("format",FORMAT).put("ownerId",ownerId).put("binding",binding))

        fun validateRetained(value:JSONObject,ownerId:String,id:String):JSONObject {
            E2eeKeys.exact(value,setOf("format","ownerId","binding","input"))
            if(value.get("format")!=FORMAT||value.get("ownerId")!=ownerId)invalid()
            val binding=value.getJSONObject("binding")
            E2eeKeys.exact(binding,setOf("intentId","planHash","preparationFingerprint","kind","slotId","reviewFingerprint"))
            E2eeKeys.technical(binding.getString("intentId"))
            E2eeKeys.technical(binding.getString("slotId"))
            E2eeEnvelope.decode(binding.getString("planHash"),32)
            E2eeEnvelope.decode(binding.getString("preparationFingerprint"),32)
            val artifact=value.getJSONObject("input")
            when(binding.get("kind")){
                "contribution"->{
                    if(!binding.isNull("reviewFingerprint"))invalid()
                    E2eeKeys.exact(artifact,setOf("format","request","files","products"))
                    val request=artifact.getJSONObject("request")
                    if(artifact.get("format")!="genesis-membership-library-successors-v1"||
                        request.get("intentId")!=binding.get("intentId")||request.get("planHash")!=binding.get("planHash")||
                        request.get("templateId")!=binding.get("slotId"))invalid()
                    artifact.getJSONArray("files")
                    artifact.getJSONArray("products")
                }
                "approval"->{
                    E2eeEnvelope.decode(binding.getString("reviewFingerprint"),32)
                    E2eeKeys.exact(artifact,setOf("format","intentId","planHash","reviewFingerprint","scopeId","consent","publications"))
                    if(artifact.get("format")!="genesis-membership-template-owner-approval-v1"||
                        artifact.get("intentId")!=binding.get("intentId")||artifact.get("planHash")!=binding.get("planHash")||
                        artifact.get("reviewFingerprint")!=binding.get("reviewFingerprint")||artifact.get("scopeId")!=binding.get("slotId"))invalid()
                    artifact.getJSONArray("publications")
                }
                "rotation"->{
                    E2eeEnvelope.decode(binding.getString("reviewFingerprint"),32)
                    E2eeKeys.exact(artifact,setOf("format","intentId","planHash","reviewFingerprint","rotationFingerprint","scopeId","packet"))
                    if(artifact.get("format")!="genesis-membership-template-rotation-v1"||artifact.get("intentId")!=binding.get("intentId")||
                        artifact.get("planHash")!=binding.get("planHash")||artifact.get("rotationFingerprint")!=binding.get("reviewFingerprint")||
                        artifact.get("scopeId")!=binding.get("slotId"))invalid()
                    E2eeEnvelope.decode(artifact.getString("reviewFingerprint"),32)
                    artifact.getJSONObject("packet")
                }
                else->invalid()
            }
            if(id!=id(ownerId,binding))invalid()
            return value
        }
    }

    private val coordinates=binding.json()
    private val ownerId=device.ownerId
    private val id=id(ownerId,coordinates)
    private val document=E2eeDeviceDocument(device,id,{validateRetained(it,ownerId,id)},current)

    private fun load()=document.load().also{saved->
        current()
        if(saved!=null&&saved.serial!=1L)invalid()
    }

    fun read():JSONObject?=load()?.value?.getJSONObject("input")

    fun retainVerified(input:JSONObject){
        val value=validateRetained(JSONObject().put("format",FORMAT).put("ownerId",ownerId)
            .put("binding",coordinates).put("input",input),ownerId,id)
        var saved=load()
        if(saved==null){
            try{document.save(value,null)}
            catch(error:IllegalStateException){if(error.message!="E2EE_LOCAL_CONFLICT")throw error}
            saved=load()
        }
        check(saved!=null&&E2eeProductJson.same(saved.value,value)){"E2EE_LOCAL_CONFLICT"}
    }
}
