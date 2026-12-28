package ru.genesis.calendar.security

import org.json.JSONArray
import org.json.JSONObject
import ru.genesis.calendar.data.GenesisBackupContainer
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID

internal object E2eeRecoveryReplacementArchive {
    private const val PART_SIZE=32*1024*1024
    class Sealed(val sourceId:String,val sourceHash:String,val replacementId:String,val encrypted:String) {
        override fun toString()="E2eeRecoveryReplacementArchive.Sealed([ciphertext])"
    }
    private fun hash(bytes:ByteArray)=E2eeEnvelope.encode(MessageDigest.getInstance("SHA-256").digest(bytes))
    private fun invalid():Nothing=error("E2EE_ORIGINAL_CUSTODY_UNAVAILABLE")

    fun seal(input:JSONObject,secretBytes:ByteArray,current:()->Unit):Sealed {
        if(secretBytes.size!=32)invalid()
        val secret=secretBytes.copyOf()
        try{
            val payload=E2eeContentArchive.validate(input);current()
            val recovery=Base64.getEncoder().encodeToString(secret)
            var sourceHash=""
            val encrypted=GenesisBackupContainer.seal(payload,recovery){sourceHash=it};current()
            E2eeContentArchive.validate(GenesisBackupContainer.open(encrypted,recovery,sourceHash));current()
            return Sealed("history:${payload.getString("backupId")}",sourceHash,"recovery-archive:${UUID.randomUUID()}",encrypted)
        }finally{secret.fill(0)}
    }

    fun store(client:E2eeScopeClient,input:Sealed,current:()->Unit):JSONObject {
        val encoded=input.encrypted.toByteArray(Charsets.UTF_8)
        val sha=hash(encoded)
        if(encoded.size !in 1..GenesisBackupContainer.MAX_FILE)invalid()
        val parts=JSONArray()
        fun write(id:String,bytes:ByteArray):String {
            current();val job=client.localJob("attachment",id);current()
            if(job==null){client.prepare("attachment",id,bytes,0,originId=input.replacementId);current()}
            else{
                if(job.originId!=input.replacementId||job.expectedRevision!=0L)invalid()
                val draft=client.readDraft("attachment",id)?:invalid()
                try{current();if(!draft.contentEquals(bytes))invalid()}finally{draft.fill(0)}
            }
            if(job?.complete!=true){client.flush("attachment",id,input.replacementId);current()}
            val saved=client.read("attachment",id)?:invalid()
            try{current();if(saved.revision!=1L||!saved.bytes.contentEquals(bytes))invalid()}finally{saved.bytes.fill(0)}
            return client.verifiedPayloadHash("attachment",id,1)
        }
        for(offset in encoded.indices step PART_SIZE){
            val id="${input.replacementId}:${parts.length()}"
            val chunk=encoded.copyOfRange(offset,minOf(offset+PART_SIZE,encoded.size))
            val payloadHash=write(id,chunk)
            parts.put(JSONObject().put("id",id).put("size",chunk.size).put("sha256",hash(chunk)).put("payloadHash",payloadHash))
        }
        val manifest=JSONObject().put("protocol",1).put("size",encoded.size).put("sha256",sha).put("parts",parts).toString().toByteArray(Charsets.UTF_8)
        val manifestHash=write(input.replacementId,manifest);current()
        return JSONObject().put("sourceId",input.sourceId).put("sourceHash",input.sourceHash).put("replacementId",input.replacementId)
            .put("replacementHash",sha).put("contentManifestHash",manifestHash)
    }

    fun open(client:E2eeScopeClient,evidence:JSONObject,secretBytes:ByteArray,current:()->Unit):JSONObject {
        if(secretBytes.size!=32)invalid()
        val secret=secretBytes.copyOf()
        try{
            val reference=JSONObject(evidence.toString())
            val id=E2eeKeys.technical(reference.getString("replacementId"));val expected=reference.getString("replacementHash")
            E2eeEnvelope.decode(expected,32);E2eeEnvelope.decode(reference.getString("contentManifestHash"),32)
            current();val row=client.read("attachment",id,JSONObject().put("revision",1).put("payloadHash",reference.getString("contentManifestHash")))?:invalid()
            val manifest=try{current();if(row.bytes.size>8192)invalid();JSONObject(row.bytes.toString(Charsets.UTF_8))}finally{row.bytes.fill(0)}
            E2eeKeys.exact(manifest,setOf("protocol","size","sha256","parts"))
            val size=E2eeCommands.integer(manifest.get("size"),1);val parts=manifest.getJSONArray("parts")
            if(manifest.getInt("protocol")!=1||size>GenesisBackupContainer.MAX_FILE||manifest.get("sha256")!=expected||
                parts.length().toLong()!=(size+PART_SIZE-1)/PART_SIZE)invalid()
            val file=ByteArray(size.toInt())
            try{
                var offset=0
                for(index in 0 until parts.length()){
                    val part=parts.getJSONObject(index);E2eeKeys.exact(part,setOf("id","size","sha256","payloadHash"))
                    val partId="$id:$index";val expectedSize=minOf(PART_SIZE,file.size-offset)
                    if(part.get("id")!=partId||E2eeCommands.integer(part.get("size"),1)!=expectedSize.toLong())invalid()
                    val chunk=client.read("attachment",partId,JSONObject().put("revision",1).put("payloadHash",part.getString("payloadHash")))?:invalid()
                    try{current();if(chunk.bytes.size!=expectedSize||hash(chunk.bytes)!=part.get("sha256"))invalid();chunk.bytes.copyInto(file,offset);offset+=chunk.bytes.size}
                    finally{chunk.bytes.fill(0)}
                }
                if(offset!=file.size||hash(file)!=expected)invalid()
                return E2eeContentArchive.validate(GenesisBackupContainer.open(file.toString(Charsets.UTF_8),Base64.getEncoder().encodeToString(secret),
                    reference.getString("sourceHash"))).also{current()}
            }finally{file.fill(0)}
        }finally{secret.fill(0)}
    }
}
