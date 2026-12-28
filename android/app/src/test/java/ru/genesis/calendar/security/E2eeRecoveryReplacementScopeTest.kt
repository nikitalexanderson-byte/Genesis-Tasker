package ru.genesis.calendar.security

import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class E2eeRecoveryReplacementScopeTest {
    private class Records:E2eeRecordStorage {
        private val rows=mutableMapOf<String,E2eeLocalRecord>()
        override fun get(key:String)=rows[key]
        override fun list(prefix:String)=rows.keys.filter{it.startsWith(prefix)}
        override fun commit(changes:List<E2eeStorageChange>,requireOpen:()->Unit){
            requireOpen();for(change in changes)assertEquals(rows[change.key]?.serial,change.expected)
            for(change in changes){val value=change.value;if(value==null)rows.remove(change.key)else rows[change.key]=value}
        }
    }
    @Test fun replacementGrantsCoverEveryHistoricalEpochAndPreserveOnlyTheLiveRoster(){
        val source=generateSequence(File(requireNotNull(System.getProperty("user.dir")))){it.parentFile}
            .map{File(it,"tests/fixtures/e2ee/v1-runtime.json")}.first{it.isFile}
        val fixture=JSONObject(source.readText())
        val identity=fixture.getJSONObject("rootContext")
        val owner=identity.getString("ownerId");val scope=identity.getString("scopeId")
        val previousKit=fixture.getJSONObject("recoveryKit")
        val previousSecret=E2eeEnvelope.decode(fixture.getString("secret"),32)
        val next=E2eeKeys.createRecoveryKit(owner)
        try{
            val directory=fixture.getJSONObject("directory")
            val events=directory.getJSONArray("events")
            val checkpoint=directory.getJSONObject("checkpoint")
            val retired=events.getJSONObject(events.length()-1).getJSONObject("command").getJSONObject("payload")
            val input=E2eeRecoveryReplacementScope.Source(owner,scope,previousKit.getJSONObject("authority"),
                E2eeDirectory.Checkpoint(checkpoint.getLong("revision"),checkpoint.getString("hash")),events,
                JSONObject().put("manifestHash",retired.getString("retiredManifestHash")).put("objectCount",retired.getInt("retiredObjectCount")))
            val prepared=E2eeRecoveryReplacementScope.prepare(input,previousKit,previousSecret,next.kit,next.secret,{})
            assertEquals(2,prepared.historyCapsules.length())
            for(index in 0 until prepared.historyCapsules.length()){
                val grant=prepared.historyCapsules.getJSONObject(index)
                assertEquals(index+1L,grant.getLong("cryptoEpoch"))
                val root=E2eeKeys.openRoot(grant.getJSONObject("capsule"),next.keys.receiving,
                    E2eeKeys.RootRecipient(owner,scope,grant.getLong("cryptoEpoch"),grant.getString("keyId"),"recovery"))
                val actual=root.encoded
                val expected=E2eeEnvelope.decode(fixture.getString(if(index==0)"root" else "newRoot"),32)
                try{assertArrayEquals(expected,actual)}finally{actual.fill(0);expected.fill(0)}
            }
            assertEquals(checkpoint.getString("hash"),prepared.anchor.getString("checkpointHash"))
            val rotation=prepared.rotation
            val capsules=rotation.getJSONArray("capsules")
            assertEquals(1,capsules.length())
            assertEquals("fixture-second",capsules.getJSONObject(0).getString("deviceId"))
            val context=E2eeKeys.RootRecipient(owner,scope,rotation.getLong("cryptoEpoch"),rotation.getString("keyId"),"recovery")
            val previous=E2eeKeys.recoverAuthority(owner,previousSecret,previousKit)
            assertThrows(Exception::class.java){E2eeKeys.openRoot(rotation.getJSONObject("recoveryCapsule"),previous.receiving,context)}
            E2eeKeys.openRoot(rotation.getJSONObject("recoveryCapsule"),next.keys.receiving,context)
            val plan=JSONObject().put("protocol",2).put("ownerId",owner).put("operationId","native-replace-kit")
                .put("personalScopeId",scope).put("previousAuthority",previousKit.getJSONObject("authority")).put("replacementKit",next.kit)
                .put("scopes",JSONArray().put(prepared.anchor)).put("originalArchives",JSONArray())
            val survivor=E2eeKeys.importDeviceKeys(fixture.getJSONObject("secondDevice"))
            val request=E2eeRecoveryReplacementPlan.submission(plan,listOf(prepared),previousKit,previousSecret,next.secret,
                "fixture-second",survivor.signing.private,{})
            val accepted=JSONArray(events.toString()).put(request.getJSONArray("scopes").getJSONObject(0).getJSONObject("directoryEvent"))
            val recovered=E2eeDirectory.verifyRecovery(owner,scope,next.kit.getJSONObject("authority"),accepted)
            assertEquals(listOf(1L,2L),recovered.recoveryHistory.map{it.cryptoEpoch})
            assertTrue(E2eeProductJson.same(recovered.recoveryOrigin,previousKit.getJSONObject("authority")))
            assertThrows(IllegalStateException::class.java){E2eeDirectory.verifyRecovery(owner,scope,previousKit.getJSONObject("authority"),accepted)}

            val records=Records();val root=E2eeEnvelope.importRoot(E2eeKeys.freshSecret())
            fun device()=object:E2eeScopeDevice{
                override val ownerId=owner
                override val deviceId="fixture-second"
                override val vault=UnlockedE2eeVault(records,UnlockedE2eeVault.Scope(owner,"device:$deviceId",deviceId,1,1,1,
                    "test-local-key",survivor.signing.private,mapOf("test-local-key" to root)){survivor.signing.public})
                override fun requireOpen(){vault.requireOpen()}
                override fun ensureDurableKeys(){requireOpen()}
                override fun keys()=survivor
                override fun rememberDirectory(scopeId:String,pin:JSONObject,events:JSONArray,scopeOwner:String,onVerified:((E2eeDirectory.Verified)->Unit)?)=
                    E2eeDirectory.verify(scopeOwner,scopeId,pin,events,onVerified=onVerified)
                override fun savedDirectory(scopeId:String,onVerified:((E2eeDirectory.Verified)->Unit)?):E2eeDirectory.Verified?=null
            }
            var attempts=0;var commits=0
            fun operation()=E2eeRecoveryReplacementOperation(device(),{sent->
                assertTrue(E2eeProductJson.same(request,sent));attempts++
                if(attempts==1)error("test-request-interrupted")
                if(attempts==2){commits++;error("test-lost-response")}
                JSONObject().put("protocol",2).put("operationId",plan.getString("operationId"))
                    .put("planHash",request.getJSONObject("authorization").getJSONObject("command").getJSONObject("payload").getString("planHash"))
                    .put("scopes",JSONArray().put(JSONObject().put("scopeId",scope).put("directoryRevision",recovered.checkpoint.revision).put("checkpointHash",recovered.checkpoint.hash)))
            },{JSONObject().put("events",accepted)},{})
            val id=plan.getString("operationId")
            assertEquals(null,operation().status())
            operation().prepare(request)
            assertEquals(E2eeRecoveryReplacementOperation.Status(id,"prepared"),operation().status())
            assertEquals("E2EE_RECOVERY_REPLACEMENT_PENDING",assertThrows(IllegalStateException::class.java){operation().prepare(request)}.message)
            operation().cancel(id)
            assertEquals(E2eeRecoveryReplacementOperation.Status(id,"cancelled"),operation().status())
            assertEquals("E2EE_RECOVERY_REPLACEMENT_INVALID",assertThrows(IllegalStateException::class.java){operation().submit(id)}.message)
            operation().prepare(request)
            assertEquals("test-request-interrupted",assertThrows(IllegalStateException::class.java){operation().submit(id)}.message)
            assertEquals(E2eeRecoveryReplacementOperation.Status(id,"submitted"),operation().status())
            assertEquals("E2EE_RECOVERY_REPLACEMENT_PENDING",assertThrows(IllegalStateException::class.java){operation().cancel(id)}.message)
            assertEquals("test-lost-response",assertThrows(IllegalStateException::class.java){operation().submit(id)}.message)
            assertEquals(id,operation().submit(id).getString("operationId"))
            assertEquals(id,operation().submit(id).getString("operationId"))
            assertEquals(3,attempts);assertEquals(1,commits)
            assertEquals(E2eeRecoveryReplacementOperation.Status(id,"confirmed"),operation().status())
            val refused=E2eeRecoveryReplacementOperation(device(),{throw E2eeRecoveryReplacementRefused()},{JSONObject().put("events",accepted)},{})
            refused.prepare(request)
            assertThrows(E2eeRecoveryReplacementRefused::class.java){refused.submit(id)}
            assertEquals(E2eeRecoveryReplacementOperation.Status(id,"refused"),operation().status())
        }finally{previousSecret.fill(0);next.secret.fill(0)}
    }
}
