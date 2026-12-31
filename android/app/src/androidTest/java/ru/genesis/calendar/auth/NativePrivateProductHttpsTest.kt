package ru.genesis.calendar.auth

import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import ru.genesis.calendar.BuildConfig
import ru.genesis.calendar.GenesisApplication
import ru.genesis.calendar.PagerTestActivity
import ru.genesis.calendar.data.GenesisBackupContainer
import ru.genesis.calendar.data.GenesisProject
import ru.genesis.calendar.data.LocalCipher
import ru.genesis.calendar.data.LocalTask
import ru.genesis.calendar.data.MindmapDocument
import ru.genesis.calendar.data.MindmapRepository
import ru.genesis.calendar.data.PrivateSharedMapBinding
import ru.genesis.calendar.data.SharedMindmapTransport
import ru.genesis.calendar.data.TaskOccurrences
import ru.genesis.calendar.data.WorkspaceStructureRepository
import ru.genesis.calendar.domain.RecurrenceConfig
import ru.genesis.calendar.security.*
import ru.genesis.calendar.ui.LocalGenesisLanguage
import ru.genesis.calendar.ui.PersonalTrustedDevicesSettings
import ru.genesis.calendar.ui.PrivateBackupDialog
import ru.genesis.calendar.ui.PrivateBackupHandoffHost
import ru.genesis.calendar.ui.RecoveryCredentialActivity
import java.io.ByteArrayInputStream
import java.io.File
import java.net.URL
import java.security.KeyStore
import java.security.Signature
import java.security.cert.CertificateFactory
import java.util.Base64
import java.util.UUID
import java.util.regex.Pattern
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory

/** Real native owner controller, actual feature adapters, Keystore/Room and
 * loopback PHP/SQLite. Only identity delivery and the localhost CA are fixtures.
 * Credential presence is verified by the owned platform runner before this
 * case. Optional archive acceptance uses the system picker and the production
 * handoff port. Google provider delivery is outside this fixture. */
class NativePrivateProductHttpsTest {
    @get:Rule val compose = createAndroidComposeRule<PagerTestActivity>()
    private val host get() = compose.activityRule
    @Before fun keepTheControllerFixtureVisible(){
        // Keep actual WebView/application visibility during the long source
        // transfer. The trial owner flag alone cannot resume renderer timers.
        host.scenario.onActivity{it.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)}
    }
    private val app get()=InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as GenesisApplication
    private var cookie=""
    private var cookieExpiresAt = 0L
    private var csrf=""
    private val recoveryFixturePackage = "ru.genesis.calendar.qa338recovery.debug"
    private val cleanReplacementPackage = "ru.genesis.calendar.security351.recovery.cleanqa.debug"
    private fun request(path:String,method:String="GET",body:JSONObject?=null,expected:Int=200):JSONObject {
        check(path.startsWith("/api/")&&!path.contains(".."))
        val connection=URL("$AUTH_ORIGIN$path").openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects=false;connection.connectTimeout=15000;connection.readTimeout=120000;connection.requestMethod=method
            connection.setRequestProperty("Origin",AUTH_ORIGIN)
            if(cookie.isNotEmpty())connection.setRequestProperty("Cookie","$SESSION_COOKIE=$cookie")
            if(body!=null){connection.setRequestProperty("X-CSRF-Token",csrf);connection.setRequestProperty("Content-Type","application/json; charset=utf-8")
                connection.doOutput=true;connection.outputStream.use{it.write(body.toString().toByteArray(Charsets.UTF_8))}}
            assertEquals("Owned fixture HTTP $path",expected,connection.responseCode)
            val cookieHeaders = connection.headerFields.filterKeys { it?.equals("Set-Cookie", true) == true }.values.flatten()
            val update = AuthProtocol.cookie(cookieHeaders, System.currentTimeMillis())
            if (update.present) {
                cookie = update.value
                cookieExpiresAt = update.expiresAt
            }
            return JSONObject((if(expected in 200..299)connection.inputStream else connection.errorStream).bufferedReader().use{it.readText()})
        }finally{connection.disconnect()}
    }
    private fun installFixtureTrust(args: Bundle): javax.net.ssl.SSLSocketFactory {
        val certificate = CertificateFactory.getInstance("X.509").generateCertificate(
            ByteArrayInputStream(Base64.getDecoder().decode(requireNotNull(args.getString("genesisFixtureCa"))))
        )
        val trust = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null)
            setCertificateEntry("owned-loopback", certificate)
        }
        val managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(trust) }
        val previous = HttpsURLConnection.getDefaultSSLSocketFactory()
        HttpsURLConnection.setDefaultSSLSocketFactory(
            SSLContext.getInstance("TLS").apply { init(null, managers.trustManagers, null) }.socketFactory
        )
        return previous
    }

    private fun signInFixtureAccount(tier: String = "business"): String {
        require(tier in setOf("business", "premium4life"))
        assertTrue(request("/api/qa/login?tier=$tier").getBoolean("synthetic"))
        val session = request("/api/session")
        val user = session.getJSONObject("user")
        assertTrue(user.getString("email").endsWith("@example.invalid"))
        assertFalse(user.optBoolean("isAdmin"))
        csrf = AuthProtocol.csrf(session.getString("csrf"))
        check(cookie.isNotBlank() && cookieExpiresAt > System.currentTimeMillis())
        val saved = JSONObject().put("cookie", cookie).put("csrf", csrf).put("expiresAt", cookieExpiresAt)
        check(app.getSharedPreferences("genesis.native.auth.v1", Context.MODE_PRIVATE).edit()
            .putString("session", LocalCipher().encrypt(saved.toString(), "genesis.native.auth.v2")).commit())
        return user.getString("uid")
    }

    private suspend fun <T> withSyntheticProvider(operation: suspend () -> T): T {
        return try { operation() } catch (reason: AuthApiError) {
            val intent = reason.enrollmentIntent ?: throw reason
            check(reason.code == "E2EE_REAUTH_REQUIRED")
            val result = request("/api/qa/identity-confirmation", "POST", JSONObject().put("confirmed",true).put("intent",intent))
            check(result.getBoolean("synthetic"))
            operation()
        }
    }

    @Test fun migrationConsentUsesAllNativeLocalesInLightAndDark()=runBlocking {
        val args=InstrumentationRegistry.getArguments()
        val previous=installFixtureTrust(args)
        var hostAuth:AuthController?=null
        try {
            assertRecoveryFixture(args)
            val owner=signInFixtureAccount()
            val controller=AuthController.get(app)
            hostAuth=controller
            controller.onTrialForeground();controller.checkSession()
            val account=withTimeout(120000){controller.state.first{it.user?.uid==owner && it.ready && !it.busy && !it.requiresSignIn && it.accountSettings!=null}}
            val available=request("/api/e2ee/v1/status")
            assertTrue(available.getBoolean("pilotAllowed"));assertEquals(0,available.getJSONArray("scopes").length())
            val copy=app.assets.open("migration-copy-v1.json").bufferedReader().use{JSONObject(it.readText())}
            val shared=app.assets.open("shared-migration-copy-v1.json").bufferedReader().use{JSONObject(it.readText())}
            val cancellation=app.assets.open("migration-cancel-copy-v1.json").bufferedReader().use{JSONObject(it.readText())}
            val locales=copy.keys().asSequence().toList().sorted();assertEquals(18,locales.size)
            val language=androidx.compose.runtime.mutableStateOf("en")
            val theme=androidx.compose.runtime.mutableStateOf("standart")
            host.scenario.onActivity{activity->activity.setContent{
                val settings=requireNotNull(account.accountSettings).copy(language=language.value,theme=theme.value)
                val rtl=android.text.TextUtils.getLayoutDirectionFromLocale(java.util.Locale.forLanguageTag(language.value))==android.view.View.LAYOUT_DIRECTION_RTL
                CompositionLocalProvider(LocalGenesisLanguage provides language.value,
                    androidx.compose.ui.platform.LocalLayoutDirection provides if(rtl)androidx.compose.ui.unit.LayoutDirection.Rtl else androidx.compose.ui.unit.LayoutDirection.Ltr){
                    MaterialTheme(colorScheme=if(theme.value=="standart-dark")ru.genesis.calendar.ui.eveningPalette("green")else ru.genesis.calendar.ui.daylightPalette("green")){
                        androidx.compose.material3.Surface(Modifier.fillMaxSize()) {
                            Box(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp)){
                                ru.genesis.calendar.ui.PrivateMigrationEntry()
                            }
                            ru.genesis.calendar.ui.PrivateMigrationHost(controller,account.copy(accountSettings=settings))
                        }
                    }
                }
            }}
            fun visible(text:String){
                compose.waitUntil(20000){compose.onAllNodesWithText(text,useUnmergedTree=true).fetchSemanticsNodes().isNotEmpty()}
                val node=compose.onNodeWithText(text,useUnmergedTree=true)
                node.performScrollTo().assertIsDisplayed()
                node.performSemanticsAction(SemanticsActions.GetTextLayoutResult){get->
                    val layouts=mutableListOf<TextLayoutResult>();assertTrue(get(layouts));assertTrue(layouts.isNotEmpty())
                    assertTrue("Text clipped for ${language.value}",layouts.none{it.hasVisualOverflow})
                }
            }
            fun secure(){
                val protected=compose.runOnIdle{android.view.inspector.WindowInspector.getGlobalWindowViews().any{root->
                    val flags=(root.layoutParams as? android.view.WindowManager.LayoutParams)?.flags?:0
                    root.isShown && flags and android.view.WindowManager.LayoutParams.FLAG_SECURE!=0
                }}
                assertTrue("Expected a visible secure migration dialog",protected)
            }
            val instrumentation=InstrumentationRegistry.getInstrumentation()
            val shots=File(app.filesDir,"migration-locale-entry").apply{mkdirs()}
            for(lang in locales)for(scheme in listOf("standart","standart-dark")){
                val labels=copy.getJSONObject(lang);val common=shared.getJSONObject(lang)
                compose.runOnIdle{language.value=lang;theme.value=scheme}
                val entry=labels.getString("entry")
                compose.waitUntil(20000){compose.onAllNodesWithText(entry).fetchSemanticsNodes().isNotEmpty()}
                compose.onNodeWithText(entry).assertIsDisplayed()
                if(lang in setOf("en","ru","he","ar","nl")){
                    assertEquals(app.packageName,UiDevice.getInstance(instrumentation).currentPackageName)
                    ru.genesis.calendar.captureNativeWindow(File(shots,"${lang}-${scheme}.png"))
                }
                compose.onNodeWithText(entry).performClick()
                visible(labels.getString("title"));secure();visible(labels.getString("intro"))
                compose.onNodeWithText(labels.getString("generate")).performScrollTo().performClick()
                visible(labels.getString("secretNote"));visible(labels.getString("saveFile"));visible(labels.getString("saveSecret"))
                compose.onNodeWithText(labels.getString("saved")).performScrollTo().assertIsNotEnabled()
                compose.onNodeWithText(labels.getString("close")).performScrollTo().performClick()
                compose.waitUntil(10000){NativeMigrationUiState.state.value==null}
                val target=E2eeProductMigration.Target(owner,"project:qa-locale","project","qa-locale")
                compose.runOnIdle{NativeMigrationUiState.show(owner,lang,true,target)}
                visible(common.getString("title"));secure();visible(common.getString("intro"));visible(labels.getString("confirm"))
                val cancel=cancellation.getJSONObject(lang)
                visible(cancel.getString("confirm"));visible(cancel.getString("action"))
                compose.onNodeWithText(cancel.getString("action")).performScrollTo().assertIsNotEnabled()
                compose.runOnIdle{NativeMigrationUiState.state.value?.let{NativeMigrationUiState.close(it.id)}}
                instrumentation.sendStatus(2,Bundle().apply{putString("stream","GENESIS_LOCALE_PASS $lang $scheme intro generated shared-confirm secure cancel-confirm cancel-disabled\n")})
            }
            assertEquals(0,request("/api/e2ee/v1/status").getJSONArray("scopes").length())
        } finally {
            NativeMigrationUiState.state.value?.let{NativeMigrationUiState.close(it.id)}
            hostAuth?.onTrialBackground();HttpsURLConnection.setDefaultSSLSocketFactory(previous)
        }
    }

    private fun assertRecoveryFixture(args: Bundle, expectedPackage:String=recoveryFixturePackage) {
        val runId = requireNotNull(args.getString("genesisRecoveryRunId"))
        check(BuildConfig.DEBUG && app.packageName == expectedPackage && AUTH_ORIGIN == "https://localhost:4443")
        check(runId.matches(Regex("release338-recovery-[a-z0-9-]+")))
        val fixture = request("/api/qa/identity")
        check(fixture.getBoolean("synthetic") && fixture.getString("runId") == runId)
    }
    private suspend fun fixtureColdUnlock(auth:AuthController,owner:String,attempt:Int,secret:String="",kit:JSONObject?=null,
        manual:Boolean=false,readyTimeoutMillis:Long=120_000L){
        val outcome=CompletableDeferred<Exception?>()
        val credential=NativeMigrationCredential.captureVault(owner,"controller-cold-$attempt",attempt.toLong(),secret,kit,
            false,false,SystemClock.elapsedRealtime(),auth.privateUiOwnerGuard(owner))
        try {
            host.scenario.onActivity{activity->activity.setContent{
                CompositionLocalProvider(LocalGenesisLanguage provides if (manual) "ru" else "en"){
                    RecoveryCredentialActivity(credential,if (manual) "Проверка GENESIS" else "GENESIS cold unlock QA",if (manual) "Откройте защищённую тестовую задачу" else "Unlock the retained private account",
                        operation={_,held,admit->admit();auth.unlockPrivateVault(held.secret.takeIf{it.isNotEmpty()}?.let(E2eeEnvelope::encode),held.kit);admit()},
                        finished={_,error->outcome.complete(error)})
                }
            }}
            if (manual) {
                withTimeout(readyTimeoutMillis) { outcome.await() }?.let { throw it }
                return
            }
            compose.waitForIdle()
            val ui=UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
            val pin=By.text(Pattern.compile(Pattern.quote("Use device screen lock"),Pattern.CASE_INSENSITIVE or Pattern.UNICODE_CASE))
            val credentialField=By.pkg(Pattern.compile("com\\.android\\.(settings|systemui)"))
                .clazz(Pattern.compile(".*(EditText|PasswordTextView)"))
            val credentialChoice=By.res("com.android.systemui:id/button_use_credential")
            compose.waitUntil(20_000) {
                ui.hasObject(credentialField) || ui.hasObject(pin) || ui.hasObject(credentialChoice)
            }
            if(!ui.hasObject(credentialField)){
                ui.wait(Until.findObject(pin),10000)?.click()
                ui.wait(Until.findObject(credentialChoice),5000)?.click()
            }
            assertTrue("Observed system PIN field",ui.wait(Until.hasObject(credentialField),20000))
            ui.dumpWindowHierarchy(File(app.getExternalFilesDir(null),"genesis-owned-unlock-prompt.xml"))
            val args=InstrumentationRegistry.getArguments()
            val fingerprint=java.security.MessageDigest.getInstance("SHA-256")
                .digest(Base64.getDecoder().decode(requireNotNull(args.getString("genesisFixtureCa"))))
                .joinToString(""){"%02X".format(it)}
            File(app.getExternalFilesDir(null),"genesis-controller-pin-ready.json")
                .writeText(JSONObject().put("fixture",fingerprint).put("request",attempt).toString())
            withTimeout(readyTimeoutMillis){outcome.await()}?.let{throw it}
        } finally {
            credential.close()
            host.scenario.onActivity{it.setContent{}}
        }
    }

    private suspend fun verifyServerArchiveCount(
        auth:AuthController,
        accountScope:String,
        owner:String,
        coldUnlock:suspend()->Unit,
    ) {
        val account = NativePrivateProducts.account(accountScope,owner)
        val archive = E2eeContentArchive(account)
        val prefix = "content-archive-safety:"
        val earlier = withContext(Dispatchers.IO) { archive.capture() }
        val before = account.device.vault.listLocal("draft",prefix).toSet()
        assertTrue("Earlier snapshot must be retained",prefix+earlier.getString("backupId") in before)
        val first = withContext(Dispatchers.IO) { archive.captureRemote() }
        assertEquals("server_snapshot",first.getString("source"))
        val afterFirst = before+(prefix+first.getString("backupId"))
        assertEquals(afterFirst,account.device.vault.listLocal("draft",prefix).toSet())
        val second = withContext(Dispatchers.IO) { archive.captureRemote() }
        val afterSecond = afterFirst+(prefix+second.getString("backupId"))
        assertEquals(before.size+2,afterSecond.size)
        assertEquals(afterSecond,account.device.vault.listLocal("draft",prefix).toSet())
        auth.onTrialBackground()
        assertTrue(withContext(Dispatchers.IO) { runCatching { archive.captureRemote() }.isFailure })
        auth.onTrialForeground()
        coldUnlock()
        val reopened = NativePrivateProducts.account(accountScope,owner)
        assertEquals(afterSecond,reopened.device.vault.listLocal("draft",prefix).toSet())
    }

    private suspend fun verifyRecoveryReplacement(
        auth:AuthController,
        accountScope:String,
        owner:String,
        previous:E2eeKeys.RecoveryState,
        queued:LocalTask,
        shared:JSONObject?,
        unlockTrustedDevice:suspend()->Unit,
    ) {
        check(request("/api/qa/identity").getBoolean("synthetic"))
        val account = NativePrivateProducts.account(accountScope,owner)
        val personalScope = account.directory.scopeId
        val expectedScopes = setOf(personalScope) + replacementSharedScopeIds(shared)
        assertNotEquals("personal:$owner",personalScope)
        val labels=app.assets.open("recovery-replacement-copy-v2.json").bufferedReader().use{JSONObject(it.readText()).getJSONObject("en")}
        val accountState=auth.state.value
        host.scenario.onActivity{activity->activity.setContent{
            CompositionLocalProvider(LocalGenesisLanguage provides "en"){
                MaterialTheme{
                    ru.genesis.calendar.ui.PrivateRecoveryReplacementEntry()
                    ru.genesis.calendar.ui.PrivateRecoveryReplacementHost(auth,accountState)
                }
            }
        }}
        compose.waitUntil(20000){compose.onAllNodesWithText(labels.getString("open")).fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText(labels.getString("open")).performClick()
        compose.onNodeWithText(labels.getString("compatibility")).assertIsDisplayed()
        compose.onNodeWithText(labels.getString("load")).performScrollTo().performClick()
        compose.waitUntil(20000){compose.onAllNodesWithText("Create recovery kit").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Back",useUnmergedTree=true).performClick()
        host.scenario.onActivity{it.setContent{}}
        val previousSnapshot=withContext(Dispatchers.IO){ E2eeContentArchive(account).capture() }
        val previousSnapshotId=previousSnapshot.getString("backupId")
        val originalDevice=account.device.deviceId
        val replacement=withContext(Dispatchers.IO){E2eeKeys.createRecoveryKit(owner)}
        try{
            val review=auth.privateRecoveryReplacement(owner,{}){it.review(previous.kit,previous.secret,replacement.kit,replacement.secret)}
            assertEquals(expectedScopes,review.areas.map{it.id}.toSet())
            assertEquals(expectedScopes.size,review.areas.size)
            val history=review.archives.single{it.sourceId=="history:$previousSnapshotId"}
            val prepared=auth.privateRecoveryReplacement(owner,{}){
                it.prepareConfirmed(review,previous.kit,previous.secret,replacement.kit,replacement.secret)
                it.operation.status()
            }
            assertEquals(review.operationId,prepared?.operationId)
            assertEquals("prepared",prepared?.phase)
            val receipt=withSyntheticProvider{
                auth.privateRecoveryReplacement(owner,{}){it.operation.submit(review.operationId)}
            }
            assertEquals(review.operationId,receipt.getString("operationId"))
            val rotatedScopes=receipt.getJSONArray("scopes")
            assertEquals(expectedScopes.size,rotatedScopes.length())
            assertEquals(expectedScopes,(0 until rotatedScopes.length()).map{
                rotatedScopes.getJSONObject(it).getString("scopeId")
            }.toSet())
            auth.onTrialBackground()
            auth.onTrialForeground()
            unlockTrustedDevice()
            val matching=auth.privateRecoveryReplacement(owner,{}){it.operation.submit(review.operationId)}
            assertTrue(E2eeProductJson.same(receipt,matching))
            val restored=auth.privateRecoveryReplacement(owner,{}){
                assertTrue(history.replacementId in it.history())
                it.restoreHistory(history.replacementId,replacement.secret)
                E2eeContentArchive(NativePrivateProducts.account(accountScope,owner)).openRetained(previousSnapshotId)
            }
            assertTrue(E2eeProductJson.same(previousSnapshot,restored))
            assertEquals(queued.description,readServerPersonalTask(accountScope,queued.id).getString("description"))
            if (shared != null) verifyReplacementSharedReadback(auth,shared)
            InstrumentationRegistry.getArguments().getString("genesisCleanReplacementRunId")?.let{runId->
                assertCleanReplacementFixture(runId)
                val transfer=JSONObject().put("runId",runId).put("owner",owner).put("originalDevice",originalDevice)
                    .put("oldKit",previous.kit).put("oldSecret",E2eeEnvelope.encode(previous.secret))
                    .put("newKit",replacement.kit).put("newSecret",E2eeEnvelope.encode(replacement.secret))
                    .put("archive",history.replacementId).put("snapshot",previousSnapshotId)
                    .put("snapshotDigest",replacementSnapshotDigest(previousSnapshot))
                    .put("taskId",queued.id).put("description",queued.description)
                if (shared != null) transfer.put("shared",shared)
                File(app.filesDir,"qa-replacement-clean.json").writeText(transfer.toString())
            }
        }finally{replacement.secret.fill(0)}
    }

    private fun replacementSharedScopeIds(shared:JSONObject?):Set<String>{
        val scopes=shared?.getJSONArray("scopeIds") ?: return emptySet()
        return (0 until scopes.length()).map(scopes::getString).toSet()
    }

    private suspend fun verifyReplacementSharedReadback(auth:AuthController,shared:JSONObject){
        withContext(Dispatchers.IO){
            val spaces=auth.sharedSpaces().getJSONArray("spaces")
            assertTrue((0 until spaces.length()).any{
                spaces.getJSONObject(it).getString("id")==shared.getString("spaceId")
            })
            val tasks=auth.sharedProject(shared.getString("projectId")).getJSONArray("tasks")
            val task=(0 until tasks.length()).map(tasks::getJSONObject).single{
                it.getString("id")==shared.getString("taskId")
            }
            assertEquals(shared.getString("taskTitle"),task.getString("title"))
        }
    }

    private fun assertCleanReplacementFixture(runId:String){
        check(BuildConfig.DEBUG && app.packageName==cleanReplacementPackage && AUTH_ORIGIN=="https://localhost:4443")
        check(runId.matches(Regex("security351-replacement-native-[a-z0-9-]+")))
        val fixture=request("/api/qa/identity")
        check(fixture.getBoolean("synthetic") && fixture.getString("runId")==runId)
    }

    private fun replacementSnapshotDigest(payload:JSONObject):String = E2eeEnvelope.encode(
        java.security.MessageDigest.getInstance("SHA-256").digest(payload.toString().toByteArray(Charsets.UTF_8)),
    )

    @Test fun replacementKitRecoversSnapshotOnCleanAndroidDevice()=runBlocking {
        val args=InstrumentationRegistry.getArguments()
        val previousTrust=installFixtureTrust(args)
        val transferFile=File(app.filesDir,"qa-replacement-clean.json")
        var auth:AuthController?=null
        try{
            val runId=requireNotNull(args.getString("genesisCleanReplacementRunId"))
            assertCleanReplacementFixture(runId)
            val transfer=JSONObject(transferFile.readText())
            check(transfer.getString("runId")==runId)
            val owner=signInFixtureAccount()
            assertEquals(transfer.getString("owner"),owner)
            val vault=E2eeDeviceVault(app,owner)
            assertFalse(vault.exists())
            val controller=AuthController.get(app)
            auth=controller
            controller.onTrialForeground()
            controller.checkSession()
            withTimeout(120000){controller.state.first{it.user?.uid==owner && it.user?.privateVault==true && !it.busy}}
            val oldSecret=E2eeEnvelope.decode(transfer.getString("oldSecret"),32)
            try{
                val refused=runCatching{
                    controller.unlockPrivateVaultMaterial(oldSecret,transfer.getJSONObject("oldKit"),false,false,controller.privateUiOwnerGuard(owner))
                }.exceptionOrNull()
                assertEquals("E2EE_AUTHORITY_CHANGED",refused?.message)
                assertFalse(vault.exists())
            }finally{oldSecret.fill(0)}
            fixtureColdUnlock(controller,owner,1,transfer.getString("newSecret"),transfer.getJSONObject("newKit"))
            val accountScope=CloudAccountSnapshot.scopeFor(owner)
            val device=NativePrivateProducts.account(accountScope,owner).device.deviceId
            assertNotEquals(transfer.getString("originalDevice"),device)
            val shared=transfer.optJSONObject("shared")
            val secret=E2eeEnvelope.decode(transfer.getString("newSecret"),32)
            try{
                controller.privateRecoveryReplacement(owner,{}){
                    it.restoreHistory(transfer.getString("archive"),secret)
                    if (shared != null) assertEquals(
                        replacementSharedScopeIds(shared).size,
                        it.restoreOwnedAreas(transfer.getJSONObject("newKit"),secret),
                    )
                }
            }finally{secret.fill(0)}
            controller.onTrialBackground()
            controller.onTrialForeground()
            fixtureColdUnlock(controller,owner,2)
            val recovered=NativePrivateProducts.account(accountScope,owner)
            assertEquals(device,recovered.device.deviceId)
            val snapshot=E2eeContentArchive(recovered).openRetained(transfer.getString("snapshot"))
            assertEquals(transfer.getString("snapshotDigest"),replacementSnapshotDigest(snapshot))
            assertEquals(transfer.getString("description"),readServerPersonalTask(accountScope,transfer.getString("taskId")).getString("description"))
            if (shared != null) verifyReplacementSharedReadback(controller,shared)
        }finally{
            auth?.onTrialBackground()
            if(transferFile.exists())check(transferFile.delete())
            HttpsURLConnection.setDefaultSSLSocketFactory(previousTrust)
        }
    }

    private suspend fun readServerPersonalTask(scope:String,taskId:String):JSONObject=withContext(Dispatchers.IO){
        val account=NativePrivateProducts.currentAccount(scope)
        val remote=requireNotNull(account.client.read("workspace","personal-product-live-v1"))
        try {
            val tasks=JSONObject(remote.bytes.toString(Charsets.UTF_8)).getJSONObject("tasks").getJSONArray("tasks")
            (0 until tasks.length()).map(tasks::getJSONObject).single{it.getString("id")==taskId}.getJSONObject("value")
        } finally { remote.bytes.fill(0) }
    }
    @Test fun explicitCancellationRetainsNativeDataAfterInterruptedCommitDelivery()=runBlocking {
        val args=InstrumentationRegistry.getArguments()
        val accepted=args.getString("genesisCancelAfterCommit")=="true"
        check(accepted xor (args.getString("genesisCancelBeforeCommit")=="true"))
        val runId=requireNotNull(args.getString("genesisRecoveryRunId"))
        val previous=installFixtureTrust(args)
        var hostAuth:AuthController?=null
        var recovery:E2eeKeys.RecoveryState?=null
        try{
            assertRecoveryFixture(args)
            fun delivery()=request("/api/qa/migration-delivery").also{assertTrue(it.getBoolean("synthetic"));assertEquals(runId,it.getString("runId"))}
            assertEquals(0,delivery().getInt("commitAttempts"))
            val owner=signInFixtureAccount()
            val auth=AuthController.get(app);hostAuth=auth;auth.onTrialForeground();auth.checkSession()
            withTimeout(120000){auth.state.first{it.user?.uid==owner&&it.ready&&!it.busy&&!it.requiresSignIn}}
            host.scenario.onActivity{NativeActivityVisit.onResume()}
            val repository=WorkspaceStructureRepository(app)
            val localProject=GenesisProject(UUID.randomUUID().toString(),null,"personal","Synthetic retained project","Offline input",emptyList(),"active",0)
            repository.saveProject(localProject)
            val material=E2eeKeys.createRecoveryKit(owner);recovery=material
            NativeMigrationUiState.show(owner,"en",false)
            val view=requireNotNull(NativeMigrationUiState.state.value)
            val ownerGuard=auth.privateUiOwnerGuard(owner)
            val guard={check(NativeMigrationUiState.state.value?.id==view.id){"E2EE_SOURCE_CAPTURE_CHANGED"};ownerGuard()}
            val migration=withSyntheticProvider{auth.preparePrivateMigration(material.secret,material.kit,guard)}
            try{
                val error=runCatching{withTimeout(1200000){withSyntheticProvider{migration.run(material.secret,material.kit){}}}}.exceptionOrNull()
                assertNotNull("Expected interrupted delivery",error)
            }finally{auth.closePrivateMigration(migration)}
            val before=delivery();assertTrue(before.getInt("commitAttempts")>0);assertEquals(0,before.getInt("cancelRequests"))
            val scopes=request("/api/e2ee/v1/status").getJSONArray("scopes")
            val personal=(0 until scopes.length()).map(scopes::getJSONObject).single{it.getString("kind")=="personal"&&it.getString("resourceId")==owner}
            val scope=JSONObject().put("scopeId",personal.getString("scopeId"))
            val prior=request("/api/e2ee/v1/directory","POST",scope);assertEquals(if(accepted)"active"else"verified",prior.getString("state"))
            if(accepted){
                val receipt=before.getJSONObject("acceptedReceipt")
                assertEquals(prior.get("directoryRevision"),receipt.get("directoryRevision"))
                assertEquals(prior.getString("checkpointHash"),receipt.getString("checkpointHash"))
            }
            val credential=NativeMigrationCredential.capture(owner,view.id,1L,E2eeEnvelope.encode(material.secret),material.kit,SystemClock.elapsedRealtime(),guard)
            val finished=CompletableDeferred<Exception?>()
            var outcome:Any?=null
            try{
                host.scenario.onActivity{activity->activity.setContent{
                    CompositionLocalProvider(LocalGenesisLanguage provides "ru"){
                        RecoveryCredentialActivity(credential,"Проверка GENESIS","Подтвердите отмену тестового переноса",
                            operation={_,held,admit->
                                val saved=requireNotNull(held.kit)
                                val reopened=auth.preparePrivateMigration(held.secret,saved){admit();guard()}
                                try{outcome=reopened.cancel(held.secret,saved)}finally{auth.closePrivateMigration(reopened)}
                            },finished={_,error->finished.complete(error)})
                    }
                }}
                withTimeout(600000){finished.await()}?.let{throw it}
            }finally{credential.close();host.scenario.onActivity{it.setContent{}}}
            if(accepted)assertEquals("active",outcome)
            else if(args.getString("genesisRequireNativeOutcome")=="true")assertEquals("cancelled",outcome)
            else assertEquals(Unit,outcome)
            val after=delivery();assertEquals(before.getInt("commitAttempts"),after.getInt("commitAttempts"));assertEquals(1,after.getInt("cancelRequests"))
            val cancelled=request("/api/e2ee/v1/directory","POST",scope)
            assertEquals(if(accepted)"active"else"preparing",cancelled.getString("state"));assertEquals(prior.get("directoryRevision"),cancelled.get("directoryRevision"))
            assertEquals(prior.getString("checkpointHash"),cancelled.getString("checkpointHash"))
            if(accepted){
                assertEquals("E2EE_UPGRADE_REQUIRED",request("/api/bootstrap",expected=409).getString("error"))
                auth.checkSession()
                withTimeout(120000){auth.state.first{it.user?.uid==owner&&it.user?.privateVault==true&&!it.busy&&!it.requiresSignIn}}
                confirmPhoneUnlock(auth,owner,material.secret,material.kit)
            }
            assertTrue(repository.workspace.first().projects.any{it.id==localProject.id&&it.title==localProject.title})
            val summary=if(accepted)"AFTER active active"else"BEFORE verified preparing"
            InstrumentationRegistry.getInstrumentation().sendStatus(2,Bundle().apply{putString("stream","GENESIS_CANCEL_$summary checkpoint-preserved local-project-retained no-commit-retry\n")})
        }finally{
            NativeMigrationUiState.state.value?.let{NativeMigrationUiState.close(it.id)}
            NativeActivityVisit.onPause();hostAuth?.onTrialBackground();recovery?.secret?.fill(0)
            HttpsURLConnection.setDefaultSSLSocketFactory(previous)
        }
    }

    @Test fun explicitEnrollmentRefusalPreservesOrdinaryTaskOnTheSelectedApi()=runBlocking {
        val args=InstrumentationRegistry.getArguments();val api=args.getString("genesisEnrollmentApi");check(api in setOf("candidate","previous","previous-client"))
        val previous=installFixtureTrust(args);var hostAuth:AuthController?=null;var recovery:E2eeKeys.RecoveryState?=null
        try {
            val olderClient=api=="previous-client"
            if(olderClient){
                check(requireNotNull(args.getString("genesisRecoveryRunId")).matches(Regex("release338-recovery-343-realme-enroll-previous-client-r[0-9]+")))
                assertRecoveryFixture(args,"ru.genesis.calendar.qa1103.debug")
            }else assertRecoveryFixture(args)
            val owner=signInFixtureAccount();val auth=AuthController.get(app);hostAuth=auth;auth.onTrialForeground();auth.checkSession()
            withTimeout(120000){auth.state.first{it.user?.uid==owner&&it.ready&&!it.busy&&!it.requiresSignIn}}
            host.scenario.onActivity{NativeActivityVisit.onResume()}
            fun scopes()=request("/api/e2ee/v1/status").getJSONArray("scopes")
            assertEquals(0,scopes().length())
            val task=app.repository.save(LocalTask(title="Synthetic retained ordinary task"))
            val material=E2eeKeys.createRecoveryKit(owner);recovery=material
            NativeMigrationUiState.show(owner,"en",false);val view=requireNotNull(NativeMigrationUiState.state.value)
            val ownerGuard=auth.privateUiOwnerGuard(owner)
            val guard={check(NativeMigrationUiState.state.value?.id==view.id){"E2EE_SOURCE_CAPTURE_CHANGED"};ownerGuard()}
            val refusal=try{
                val unexpected=auth.preparePrivateMigration(material.secret,material.kit,guard)
                auth.closePrivateMigration(unexpected);error("Expected explicit enrollment gate")
            }catch(reason:AuthApiError){reason}
            assertEquals(if(api=="previous")"E2EE_ENROLLMENT_SERVER_UPDATE"else"E2EE_REAUTH_REQUIRED",refusal.code)
            assertEquals(0,scopes().length())
            assertEquals(task.title,app.repository.get(task.id)?.title)
            if(api=="candidate"){
                val intent=requireNotNull(refusal.enrollmentIntent)
                val confirmed=request("/api/qa/identity-confirmation","POST",JSONObject().put("confirmed",true).put("intent",intent))
                assertTrue(confirmed.getBoolean("synthetic"));assertEquals(0,scopes().length())
                val opened=auth.preparePrivateMigration(material.secret,material.kit,guard)
                try{val result=scopes();assertEquals(1,result.length());assertEquals("preparing",result.getJSONObject(0).getString("state"))}
                finally{auth.closePrivateMigration(opened)}
            }else if(!olderClient)assertNull(refusal.enrollmentIntent)
            InstrumentationRegistry.getInstrumentation().sendStatus(2,Bundle().apply{putString("stream","GENESIS_NATIVE_ENROLLMENT $api ${refusal.code} task-retained no-automatic-scope\n")})
        }finally{
            NativeMigrationUiState.state.value?.let{NativeMigrationUiState.close(it.id)}
            NativeActivityVisit.onPause();hostAuth?.onTrialBackground();recovery?.secret?.fill(0)
            HttpsURLConnection.setDefaultSSLSocketFactory(previous)
        }
    }

    private suspend fun confirmPhoneUnlock(auth: AuthController, owner: String, secret: ByteArray? = null, kit: JSONObject? = null) {
        try {
            auth.unlockPrivateVaultMaterial(secret, kit, false, false, auth.privateUiOwnerGuard(owner))
        } catch (reason: IllegalStateException) {
            if (reason.message != "E2EE_UNLOCK_REQUIRED") throw reason
            fixtureColdUnlock(auth, owner, 1, secret?.let(E2eeEnvelope::encode).orEmpty(), kit, manual = true)
        }
    }

    private suspend fun verifyPhonePrivatePreview(auth: AuthController, owner: String, task: LocalTask) {
        val href = "https://example.invalid/a%23b?q=%23part#reader-section"
        assertEquals(href, app.repository.get(task.id)?.description)
        host.scenario.onActivity { NativeActivityVisit.onResume() }
        assertEquals(1, request("/api/qa/preview-count").getInt("count"))
        assertNull(auth.taskLinkPreview(owner, href, false))
        assertEquals(1, request("/api/qa/preview-count").getInt("count"))
        assertEquals("Fixture private-v1", auth.taskLinkPreview(owner, href, true)?.getString("title"))
        assertEquals(2, request("/api/qa/preview-count").getInt("count"))
        auth.onTrialBackground()
        assertFalse(NativePrivateProducts.isOpen(CloudAccountSnapshot.scopeFor(owner)))
        InstrumentationRegistry.getInstrumentation().sendStatus(2, Bundle().apply {
            putString("genesisPhoneRetainedTask", task.id)
            putString("genesisPhonePreviousPid", android.os.Process.myPid().toString())
        })
    }

    private fun queueContinuation()=File(app.noBackupFilesDir,"genesis-synthetic-queue-continuation.json")
    private fun requireQueueFixture(args:Bundle,phase:String){
        check(BuildConfig.DEBUG&&AUTH_ORIGIN=="https://localhost:4443"&&app.packageName=="ru.genesis.calendar.qa1103.debug")
        check(args.getString("genesisFullQaHttps")=="true"&&args.getString("genesisQueueProcessDeath")==phase)
    }

    private suspend fun verifyLargeMigratedMapHistory(auth:AuthController,accountScope:String,owner:String) {
        val maps = MindmapRepository(app.database,accountScope,owner,auth.mindmapTransport(owner))
        val samples = listOf(
            Triple("qa-initial-map-0",1L,"c47dd9465c00e9a0c8b85e9ea58d3034a0d23b9cf926113602f3460752a4eb96"),
            Triple("qa-initial-map-99",20L,"49f9735ad5f7e52bfcb7408755d5435c2675a3da991aa0074715adf7e9855cef")
        )
        for ((mapId,revision,expected) in samples) {
            val history = maps.history(mapId)
            assertEquals((1L..20L).toSet(),history.map { it.revision }.toSet())
            val doc = history.single { it.revision == revision }.document
            assertEquals(mapId,doc.id)
            val image = doc.nodes.single { it.parentId == null }.json().getJSONObject("presentation").getJSONObject("image")
            val url = image.getString("data")
            assertTrue(url.startsWith("data:image/png;base64,"))
            val bytes = Base64.getDecoder().decode(url.substringAfter(','))
            try {
                assertEquals(expected,java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) })
            } finally { bytes.fill(0) }
        }
    }

    @Test fun cleanAndroidReadsLargeMigratedMapHistory() = runBlocking {
        val args = InstrumentationRegistry.getArguments()
        org.junit.Assume.assumeTrue(args.getString("genesisColdLargeMaps") == "true")
        val previous = installFixtureTrust(args)
        val input = File(app.filesDir, "qa-large-web-material.json")
        var auth: AuthController? = null
        try {
            assertRecoveryFixture(args)
            val saved = JSONObject(input.readText())
            val owner = signInFixtureAccount()
            assertEquals(saved.getString("ownerId"), owner)
            val scope = CloudAccountSnapshot.scopeFor(owner)
            val controller = AuthController.get(app)
            auth = controller
            controller.onTrialForeground()
            controller.checkSession()
            val timeout = 12 * 60_000L
            withTimeout(timeout) {
                controller.state.first { it.user?.uid == owner && it.user?.privateVault == true && !it.busy && !it.requiresSignIn }
            }
            assertEquals(scope, app.workspaceScope)
            assertFalse(NativePrivateProducts.isOpen(scope))
            fixtureColdUnlock(controller, owner, 1, saved.getString("secret"), saved.getJSONObject("kit"),
                readyTimeoutMillis = timeout)
            verifyLargeMigratedMapHistory(controller, scope, owner)
            InstrumentationRegistry.getInstrumentation().sendStatus(2,
                Bundle().apply { putString("stream", "GENESIS_LARGE_HISTORY_COLD_PASS\n") })
        } finally {
            auth?.onTrialBackground()
            if (input.isFile) check(input.delete())
            HttpsURLConnection.setDefaultSSLSocketFactory(previous)
        }
    }

    @Test fun personalAndSharedControllerMigrationRetainsNormalEditsThroughLockAndColdUnlock()=runBlocking {
        val args=InstrumentationRegistry.getArguments()
        val seedRecovery = args.getString("genesisRecoveryRunId") != null
        val archiveCount = args.getString("genesisArchiveCount") == "true"
        val recoveryReplacement = args.getString("genesisRecoveryReplacement") == "true"
        val largeInitial = args.getString("genesisLargeInitialPlan") == "true"
        val readyTimeoutMillis = if (largeInitial) 12 * 60_000L else 120_000L
        check(args.getString("genesisFullQaHttps") == "true" && BuildConfig.DEBUG && AUTH_ORIGIN == "https://localhost:4443")
        val expectedPackage = when {
            seedRecovery -> recoveryFixturePackage
            recoveryReplacement && args.getString("genesisCleanReplacementRunId") != null -> cleanReplacementPackage
            recoveryReplacement -> "ru.genesis.calendar.security351.recovery.debug"
            archiveCount -> "ru.genesis.calendar.security350.backup.debug"
            else -> "ru.genesis.calendar.qa1103.debug"
        }
        check(app.packageName == expectedPackage ||
            archiveCount && app.packageName == recoveryFixturePackage)
        val previous = installFixtureTrust(args)
        var recovery:E2eeKeys.RecoveryState?=null
        var controller:AuthController?=null
        try {
            if (seedRecovery) assertRecoveryFixture(args)
            val owner = signInFixtureAccount()
            val retainedTask = args.getString("genesisPhoneRetainedTask")
            if (retainedTask != null || args.getString("genesisPhoneResume") == "true") {
                check(args.getString("genesisPhonePreviews") == "true")
                val auth = AuthController.get(app)
                controller = auth
                auth.onTrialForeground()
                auth.checkSession()
                withTimeout(120000) { auth.state.first { it.user?.uid == owner && it.user?.privateVault == true && !it.busy && !it.requiresSignIn } }
                assertFalse(NativePrivateProducts.isOpen(CloudAccountSnapshot.scopeFor(owner)))
                confirmPhoneUnlock(auth, owner)
                if (retainedTask == null) {
                    val task = app.repository.tasks.first().single { it.title == "Phone preview" }
                    verifyPhonePrivatePreview(auth, owner, task)
                } else {
                    UUID.fromString(retainedTask)
                    assertNotEquals(args.getString("genesisPhonePreviousPid")!!.toInt(), android.os.Process.myPid())
                    assertEquals("https://example.invalid/a%23b?q=%23part#reader-section", app.repository.get(retainedTask)?.description)
                    assertEquals(2, request("/api/qa/preview-count").getInt("count"))
                }
                return@runBlocking
            }
            val canary="NATIVE PRIVATE ${UUID.randomUUID()}"
            val verifySharedRecords = args.getString("genesisVerifyRetainedSharedRecords") == "true"
            val verifyProtectedTemplate = args.getString("genesisVerifyProtectedTemplate") == "true"
            val verifyAutomation = args.getString("genesisVerifyRetainedAutomation") == "true"
            val fixtureFile = if (verifySharedRecords) ByteArray(1300 * 1024) { (32 + it % 90).toByte() } else null
            val fixtureImage = if (verifySharedRecords) Base64.getDecoder().decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lWQAAAAASUVORK5CYII="
            ) else null
            val space=request("/api/shared/spaces","POST",JSONObject().put("title","SPACE $canary"),expected=201).getJSONObject("space")
            val project=request("/api/shared/spaces/${space.getString("id")}/projects","POST",JSONObject().put("title","PROJECT $canary").put("layout","board"),expected=201).getJSONObject("project")
            val detail=request("/api/shared/projects/${project.getString("id")}")
            val statuses=detail.getJSONArray("statuses");val status=(0 until statuses.length()).map{statuses.getJSONObject(it)}.first{it.getInt("isDone")==0}
            val taskInput = JSONObject().put("title", "TASK $canary").put("description", "Private shared body $canary")
                .put("statusId", status.getString("id")).put("requestId", UUID.randomUUID().toString())
            if (fixtureFile != null && fixtureImage != null) {
                taskInput.put("attachments", JSONArray().put(JSONObject().put("name", "retained-private-file.txt")
                    .put("data", "data:text/plain;base64," + Base64.getEncoder().encodeToString(fixtureFile))))
                taskInput.put("imageData", "data:image/png;base64," + Base64.getEncoder().encodeToString(fixtureImage))
            }
            val sharedTask = request("/api/shared/projects/${project.getString("id")}/tasks", "POST", taskInput,
                expected = 201).getJSONObject("task")
            val neighbor = if(args.getString("genesisVerifyMixedProjects")=="true"){
                val otherSpace=request("/api/shared/spaces","POST",JSONObject().put("title","Ordinary neighbor workspace"),expected=201).getJSONObject("space").getString("id")
                val category=request("/api/shared/spaces/$otherSpace/project-categories","POST",JSONObject().put("title","Ordinary B category"),expected=201).getJSONObject("category").getString("id")
                val other=request("/api/shared/spaces/$otherSpace/projects","POST",JSONObject().put("title","Ordinary neighbor project").put("layout","board").put("categoryId",category),expected=201).getJSONObject("project").getString("id")
                request("/api/shared/projects/$other/comments","POST",JSONObject().put("body","Ordinary B discussion").put("mentionIds",JSONArray()),expected=201)
                val otherStatus=request("/api/shared/projects/$other").getJSONArray("statuses").getJSONObject(0).getString("id")
                val otherTask=request("/api/shared/projects/$other/tasks","POST",JSONObject().put("title","Ordinary board task").put("statusId",otherStatus),expected=201).getJSONObject("task")
                Triple(otherSpace,category,otherTask)
            }else null
            val spaceId=space.getString("id")
            val projectId=project.getString("id")
            val automation = if (verifyAutomation) seedSharedAutomationRun(projectId, status.getString("id"), canary) else null
            val templateTitle="TEMPLATE $canary"
            val library=if(verifyProtectedTemplate)request("/api/shared/spaces/$spaceId/projects","POST",
                JSONObject().put("title","LIBRARY $canary").put("layout","board"),expected=201).getJSONObject("project")else null
            val templateId=library?.let { libraryProject ->
                val capture=JSONObject().put("calendarMode","profane").put("anchorDate","2026-01-15")
                    .put("calendarContext",JSONObject().put("version",2).put("timeZone","Europe/Moscow").put("gregorianYearStart","january"))
                val created=request("/api/shared/spaces/$spaceId/templates","POST",JSONObject()
                    .put("operationId",UUID.randomUUID().toString()).put("title",templateTitle)
                    .put("projectId",libraryProject.getString("id")).put("sourceProjectId",projectId)
                    .put("sourceTaskId",sharedTask.getString("id")).put("capture",capture),expected=201)
                created.getString("id").also { id ->
                    val original=request("/api/shared/templates/$id?language=en").getJSONObject("template")
                    assertEquals(libraryProject.getString("id"),original.getString("projectId"))
                    assertEquals(templateTitle,original.getString("title"))
                    assertEquals(sharedTask.getString("title"),original.getJSONObject("manifest").getJSONArray("tasks").getJSONObject(0).getString("title"))
                }
            }
            val fixtureMaps = if (verifySharedRecords) seedSharedMaps(space.getString("id"), project.getString("id"), canary)
                else emptyList()
            val auth=AuthController.get(app);controller=auth;auth.onTrialForeground();auth.checkSession()
            withTimeout(120000){auth.state.first{it.user?.uid==owner&&it.ready&&!it.busy&&!it.requiresSignIn}}
            val accountScope=CloudAccountSnapshot.scopeFor(owner);assertEquals(accountScope,app.workspaceScope)
            val phonePreviewTask = if (args.getString("genesisPhonePreviews") == "true") {
                val directory = request("/api/e2ee/v1/status")
                assertTrue(directory.getBoolean("pilotAllowed"))
                assertEquals(0, directory.getJSONArray("scopes").length())
                // PagerTestActivity hosts this controller test in the foreground.
                host.scenario.onActivity { NativeActivityVisit.onResume() }
                val href = "https://example.invalid/a%23b?q=%23part#reader-section"
                val task = app.repository.save(LocalTask(title = "Phone preview", description = href))
                assertEquals(href, app.repository.get(task.id)?.description)
                assertEquals(0, request("/api/qa/preview-count").getInt("count"))
                assertEquals("Fixture public", auth.taskLinkPreview(owner, href, false)?.getString("title"))
                assertEquals(1, request("/api/qa/preview-count").getInt("count"))
                task
            } else null
            val savedDrafts = if (args.getString("genesisVerifySharedDraftArchive") == "true") {
                val workflow = WorkflowLifecycle.newEdit(auth.sharedWorkflow(projectId))
                workflow.getJSONObject("draft").getJSONArray("statuses").getJSONObject(0).put("wipLimit", 7)
                val access = ProjectAccessProtocol.newEdit(auth.sharedProjectAccess(spaceId, owner))
                access.getJSONObject("draft").put("allProjects", false).put("grants", JSONArray().put(
                    JSONObject().put("projectId", projectId).put("role", "viewer").put("includeDescendants", false)
                ))
                val savedWorkflow = auth.saveSharedWorkflowDraft(projectId, null, workflow)
                val savedAccess = auth.saveSharedProjectAccessDraft(spaceId, owner, null, access)
                assertTrue(E2eeProductJson.same(savedWorkflow, auth.sharedWorkflowDraft(projectId)))
                assertTrue(E2eeProductJson.same(savedAccess, auth.sharedProjectAccessDraft(spaceId, owner)))
                mapOf("project.local-work" to savedWorkflow, "space.local-work" to savedAccess)
            } else emptyMap()
            val repository=WorkspaceStructureRepository(app)
            val localProject=GenesisProject(UUID.randomUUID().toString(),null,"personal","LOCAL $canary","Retained offline input",emptyList(),"active",0)
            repository.saveProject(localProject)
            assertTrue(repository.workspace.first().projects.any{it.id==localProject.id})
            val material=E2eeKeys.createRecoveryKit(owner);recovery=material
            var coldAttempt=0
            suspend fun coldUnlock(){
                fixtureColdUnlock(auth,owner,++coldAttempt,E2eeEnvelope.encode(material.secret),material.kit,readyTimeoutMillis=readyTimeoutMillis)
            }
            NativeMigrationUiState.show(owner,"en",false)
            val intent=requireNotNull(NativeMigrationUiState.state.value)
            assertFalse("A periodic worker must defer before changing the migration's authentication generation",auth.synchronizeInBackground())
            // Read-only diagnostics distinguish the refusing predicate without
            // printing account IDs, session material or any private content.
            val diagnosticClient=AuthController::class.java.getDeclaredField("client").apply{isAccessible=true}.get(auth) as AuthSessionClient
            val diagnosticLifecycle=AuthController::class.java.getDeclaredField("privateVaultLifecycle").apply{isAccessible=true}.get(auth) as java.util.concurrent.atomic.AtomicLong
            val diagnosticGeneration=diagnosticClient.currentGeneration()
            val diagnosticEpoch=app.workspaceEpoch
            val diagnosticBackup=NativeBackupEpoch.current()
            val diagnosticLife=diagnosticLifecycle.get()
            fun diagnose(phase:String){
                val value=JSONObject().put("phase",phase)
                    .put("sameGeneration",diagnosticClient.currentGeneration()==diagnosticGeneration)
                    .put("currentTransport",diagnosticClient.isCurrent(diagnosticGeneration))
                    .put("sameBackupEpoch",NativeBackupEpoch.current()==diagnosticBackup)
                    .put("sameWorkspaceEpoch",app.workspaceEpoch==diagnosticEpoch)
                    .put("sameLifecycle",diagnosticLifecycle.get()==diagnosticLife)
                    .put("foreground",diagnosticClient.isTrialForeground())
                    .put("sameOwner",auth.state.value.user?.uid==owner)
                    .put("requiresSignIn",auth.state.value.requiresSignIn)
                    .put("sameScope",app.workspaceScope==accountScope)
                InstrumentationRegistry.getInstrumentation().sendStatus(2,Bundle().apply{putString("stream","GENESIS_MIGRATION_GUARD:$value\n")})
                android.util.Log.i("Genesis336QaGuard",value.toString())
            }
            val diagnosticPhase=java.util.concurrent.atomic.AtomicReference("setup")
            fun progress(phase:String){
                check(phase in setOf("snapshot","sources","reconciliation","uploading","active","cutover-confirmed","history-bytes-confirmed","server-snapshot-count-confirmed","recovery-replacement-confirmed"))
                diagnosticPhase.set(phase)
                android.util.Log.i("Genesis336QaPhase",phase)
                InstrumentationRegistry.getInstrumentation().sendStatus(2,Bundle().apply{putString("stream","GENESIS_MIGRATION_PHASE:$phase\n")})
            }
            val ownerGuard=auth.privateUiOwnerGuard(owner)
            val guard={check(NativeMigrationUiState.state.value?.id==intent.id){"E2EE_SOURCE_CAPTURE_CHANGED"};ownerGuard()}
            diagnose("before-personal")
            val migration=withSyntheticProvider { auth.preparePrivateMigration(material.secret,material.kit,guard) }
            val sourceDiagnostic=launch(Dispatchers.IO){
                // Bounded read-only stacks, with method names only. No heap,
                // account state, URLs, arguments, keys or row values are logged.
                val sampled=mutableMapOf<String,Int>()
                repeat(40){
                    delay(30000)
                    val phase=diagnosticPhase.get();val count=sampled[phase]?:0
                    if(count>=3)return@repeat
                    sampled[phase]=count+1
                    val stacks=Thread.getAllStackTraces().entries.filter{(thread,frames)->thread.name=="main"||frames.any{it.className.startsWith("ru.genesis.calendar.")}}
                        .map{(thread,frames)->JSONObject().put("main",thread.name=="main").put("state",thread.state.name).put("phase",phase)
                            .put("methods",org.json.JSONArray(frames.take(18).map{it.className+"."+it.methodName}))}
                    android.util.Log.i("Genesis336QaThreads",org.json.JSONArray(stacks).toString())
                }
            }
            val personalTimeout = if (largeInitial) 6 * 60 * 60_000L else 1_200_000L
            try{withTimeout(personalTimeout){withSyntheticProvider { migration.run(material.secret,material.kit,::progress) }}}catch(error:Throwable){diagnose("personal-refusal");throw error}finally{sourceDiagnostic.cancel();auth.closePrivateMigration(migration)}
            assertEquals("E2EE_UPGRADE_REQUIRED",request("/api/bootstrap",expected=409).getString("error"))
            val privateSession=request("/api/session")
            assertTrue("The actual identity endpoint declares private routing",requireNotNull(AuthProtocol.identity(privateSession)).privateVault)
            assertNotNull("The actual locked public profile is independently parseable",AccountSettings.fromResponse(privateSession))
            if (largeInitial) progress("cutover-confirmed")
            NativeMigrationUiState.close(intent.id);auth.checkSession()
            // Identity is adopted before unlocking. A locked private account is
            // deliberately not ready; waiting for ready here prevents the actual
            // production credential UI below from ever being reached.
            try{withTimeout(readyTimeoutMillis){auth.state.first{it.user?.uid==owner&&it.user?.privateVault==true&&!it.busy&&!it.requiresSignIn}}}
            catch(error:kotlinx.coroutines.TimeoutCancellationException){
                val panel=auth.state.value
                throw AssertionError("Private identity checkpoint: sameOwner=${panel.user?.uid==owner}, privateVault=${panel.user?.privateVault==true}, ready=${panel.ready}, busy=${panel.busy}, requiresSignIn=${panel.requiresSignIn}",error)
            }
            assertFalse("The migrated account still requires a cold credential unlock",NativePrivateProducts.isOpen(accountScope))
            assertFalse("The locked private identity must not expose ready content",auth.state.value.ready)
            if (phonePreviewTask != null) {
                confirmPhoneUnlock(auth, owner, material.secret, material.kit)
                verifyPhonePrivatePreview(auth, owner, phonePreviewTask)
                return@runBlocking
            }
            val sharedScopes=buildList {
                add("project" to project)
                if(library!=null)add("project" to library)
                add("space" to space)
            }
            suspend fun transferSharedScopes() {
                for((kind,resource)in sharedScopes){
                    // Refresh only synthetic provider confirmation. The server verifies the
                    // signed bootstrap, current owner and source snapshot on both paths.
                    assertTrue(request("/api/qa/identity-confirmation","POST",JSONObject().put("confirmed",true)).getBoolean("synthetic"))
                    val resourceId=resource.getString("id")
                    val target=E2eeProductMigration.Target(owner,"$kind:$resourceId",kind,resourceId)
                    NativeMigrationUiState.show(owner,"en",true,target)
                    val transfer=requireNotNull(NativeMigrationUiState.state.value)
                    val sharedOwnerGuard=auth.privateUiOwnerGuard(owner)
                    val bound={check(NativeMigrationUiState.state.value?.id==transfer.id){"E2EE_SOURCE_CAPTURE_CHANGED"};sharedOwnerGuard()}
                    val shared=withSyntheticProvider { auth.prepareSharedPrivateMigration(target,material.secret,material.kit,bound) }
                    val sharedTimeout = if (verifySharedRecords || verifyProtectedTemplate || verifyAutomation) 45 * 60_000L else 20 * 60_000L
                    try{withTimeout(sharedTimeout){withSyntheticProvider { shared.run(material.secret,material.kit,::progress) }}}
                    catch(error:AuthFailure){throw AssertionError("Shared controller HTTP refusal: kind=${error.kind}, status=${error.httpStatus}, retryAfterSeconds=${error.retryAfterSeconds}",error)}
                    finally{auth.closePrivateMigration(shared)}
                    auth.finishSharedPrivateMigration(target)
                    NativeMigrationUiState.close(transfer.id)
                }
                if(neighbor!=null){
                    val (ordinarySpace,category,original)=neighbor
                    val ordinaryProjects=auth.sharedProjects(ordinarySpace).getJSONArray("projects")
                    val categorized=(0 until ordinaryProjects.length()).map(ordinaryProjects::getJSONObject).single{it.optString("categoryId")==category}
                    val other=categorized.getString("id")
                    assertEquals(original.getString("projectId"),other)
                    assertEquals("Ordinary neighbor project",categorized.getString("title"))
                    // The native project list exposes categoryId. This APK has no
                    // project discussion screen; exercise the same restricted session
                    // transport on the selected project, retaining its normal guards.
                    val read=AuthSessionClient::class.java.declaredMethods.single{it.name=="request"&&it.parameterTypes.size==12}
                    read.isAccessible=true
                    val discussion=try {
                        read.invoke(diagnosticClient,diagnosticClient.currentGeneration(),"/shared/projects/$other/comments",
                            null,null,true,"GET",null,null,null,null,null,owner) as JSONObject
                    } catch(error:java.lang.reflect.InvocationTargetException){throw error.targetException}
                    val comments=discussion.getJSONArray("comments")
                    assertEquals(1,comments.length())
                    assertEquals("Ordinary B discussion",comments.getJSONObject(0).getString("body"))
                    InstrumentationRegistry.getInstrumentation().sendStatus(2,Bundle().apply{
                        putString("stream","GENESIS_MIXED_CATEGORY_DISCUSSION_PASS\n")
                    })
                    val id=original.getString("id")
                    val filter=JSONObject().put("projectIds",JSONArray().put(other)).put("q","Ordinary board task")
                    val listed=auth.querySharedTasks(filter,null).getJSONArray("tasks")
                    assertEquals(1,listed.length());assertEquals(id,listed.getJSONObject(0).getString("id"))
                    val before=auth.sharedProject(other).getJSONArray("tasks").getJSONObject(0)
                    assertEquals(id,before.getString("id"))
                    val next=auth.updateSharedTask(other,id,JSONObject().put("expectedRevision",before.getInt("revision")).put("title","Confirmed neighbor edit")).getJSONObject("task")
                    assertEquals("Confirmed neighbor edit",next.getString("title"))
                    assertEquals(next.getInt("revision"),next.getJSONObject("writeReceipt").getInt("acceptedRevision"))
                    assertEquals(next.getString("title"),request("/api/shared/projects/$other/tasks/$id").getJSONObject("task").getString("title"))
                }
            }
            if (seedRecovery) {
                seedRecoveryFixture(args, auth, accountScope, owner, material, projectId, sharedTask) {
                    transferSharedScopes()
                }
                return@runBlocking
            }
            coldUnlock()
            withTimeout(readyTimeoutMillis){repository.workspace.first{row->row.projects.any{it.id==localProject.id&&it.title==localProject.title}}}
            val privateTask = verifyPrivateTaskEdits(accountScope)
            verifyPrivateTaskSync(auth, accountScope, privateTask,readyTimeoutMillis)
            val uiPreferences=ru.genesis.calendar.data.LocalPreferences(app,accountScope)
            val retainedUiOriginal=uiPreferences.backupRaw().toString()
            uiPreferences.set("weatherTemperatureUnit","fahrenheit")
            assertEquals("fahrenheit",uiPreferences.values.first().weatherTemperatureUnit)
            uiPreferences.setPending("time","12h")
            uiPreferences.setRemote("time","24h")
            assertFalse("A delayed public projection cannot overwrite a pending preference",uiPreferences.values.first().use24)
            uiPreferences.setPending("time","24h")
            uiPreferences.acknowledge(mapOf("time" to "12h"))
            assertEquals("24h",uiPreferences.pending.first()["time"])
            uiPreferences.acknowledge(mapOf("time" to "24h"))
            assertTrue(uiPreferences.pending.first().isEmpty())
            auth.updateSharedPreference("time","12h")
            withTimeout(readyTimeoutMillis){auth.state.first{!it.busy&&it.ready&&it.user?.uid==owner&&it.accountSettings?.timeFormat=="12h"}}
            assertTrue("The real public profile write acknowledged its encrypted pending entry",uiPreferences.pending.first().isEmpty())
            assertFalse(uiPreferences.values.first().use24)
            assertEquals("Private UI writes retain the exact legacy DataStore source",retainedUiOriginal,uiPreferences.backupRaw().toString())
            repository.saveProject(localProject.copy(title="EDITED $canary"));NativePrivateProducts.flush(accountScope)
            val remoteBefore=readServerPersonalTask(accountScope,privateTask.id)
            val queued=app.repository.save(requireNotNull(app.repository.get(privateTask.id)).copy(description="Queued before cold unlock"))
            assertNotEquals(queued.description,remoteBefore.getString("description"))
            assertTrue("The normal task writer must leave an unsent local change",NativePrivateProducts.hasPendingPersonalChanges(accountScope))
            if(args.getString("genesisQueueProcessDeath")=="seed"){
                requireQueueFixture(args,"seed")
                val marker=queueContinuation()
                check(!marker.exists())
                marker.writeText(JSONObject().put("pid",android.os.Process.myPid()).put("owner",owner)
                    .put("deviceId",NativePrivateProducts.currentAccount(accountScope).device.deviceId)
                    .put("taskId",queued.id).put("description",queued.description).put("revision",queued.revision)
                    .put("remoteBefore",remoteBefore.getString("description")).toString())
                return@runBlocking
            }
            auth.onTrialBackground();assertFalse(NativePrivateProducts.isOpen(accountScope));auth.onTrialForeground()
            coldUnlock()
            assertEquals(privateTask.title, app.repository.get(privateTask.id)?.title)
            val restored=requireNotNull(app.repository.get(queued.id))
            assertEquals(queued.description,restored.description)
            assertEquals(queued.revision,restored.revision)
            NativePrivateProducts.flush(accountScope)
            assertFalse(NativePrivateProducts.hasPendingPersonalChanges(accountScope))
            val remoteAfter=readServerPersonalTask(accountScope,queued.id)
            assertEquals(queued.id,remoteAfter.getString("id"))
            assertEquals(queued.description,remoteAfter.getString("description"))
            assertEquals("fahrenheit",uiPreferences.values.first().weatherTemperatureUnit)
            assertFalse("The acknowledged public preference survives a real cold PIN entry",uiPreferences.values.first().use24)
            assertTrue(uiPreferences.pending.first().isEmpty())
            assertEquals(retainedUiOriginal,uiPreferences.backupRaw().toString())
            withTimeout(readyTimeoutMillis){repository.workspace.first{row->row.projects.any{it.id==localProject.id&&it.title=="EDITED $canary"}}}
            if (archiveCount) {
                verifyServerArchiveCount(auth,accountScope,owner,::coldUnlock)
                progress("server-snapshot-count-confirmed")
            }
            if (largeInitial) {
                verifyLargeMigratedMapHistory(auth,accountScope,owner)
                progress("history-bytes-confirmed")
            }
            val personalOnly=args.getString("genesisPersonalTasksOnly")=="true"
            if (recoveryReplacement) {
                val shared=if (personalOnly) null else {
                    transferSharedScopes()
                    JSONObject().put("scopeIds",JSONArray(sharedScopes.map{(kind,resource)->
                        "$kind:${resource.getString("id")}"
                    })).put("spaceId",spaceId).put("projectId",projectId)
                        .put("taskId",sharedTask.getString("id")).put("taskTitle",sharedTask.getString("title"))
                }
                verifyRecoveryReplacement(auth,accountScope,owner,requireNotNull(recovery),queued,shared) {
                    fixtureColdUnlock(auth,owner,++coldAttempt,readyTimeoutMillis=readyTimeoutMillis)
                }
                progress("recovery-replacement-confirmed")
                return@runBlocking
            }
            if (personalOnly) return@runBlocking
            transferSharedScopes()
            val statusResponse=auth.privateMigrationStatus().getJSONArray("scopes")
            assertEquals(1+sharedScopes.size,(0 until statusResponse.length()).count{statusResponse.getJSONObject(it).getString("state")=="active"})
            assertEquals("E2EE_UPGRADE_REQUIRED",request("/api/shared/projects/${project.getString("id")}",expected=409).getString("error"))
            val opened=withContext(Dispatchers.IO){auth.sharedProject(project.getString("id"))}.getJSONArray("tasks")
            assertTrue((0 until opened.length()).any{opened.getJSONObject(it).getString("id")==sharedTask.getString("id")&&opened.getJSONObject(it).getString("title")==sharedTask.getString("title")})
            if (savedDrafts.isNotEmpty() || verifySharedRecords || verifyProtectedTemplate || automation != null) {
                auth.onTrialBackground()
                assertFalse(NativePrivateProducts.isOpen(accountScope))
                auth.onTrialForeground()
                coldUnlock()
                withContext(Dispatchers.IO) {
                    val spaces = auth.sharedSpaces().getJSONArray("spaces")
                    assertTrue((0 until spaces.length()).any { spaces.getJSONObject(it).getString("id") == spaceId })
                    val snapshot = auth.sharedProject(projectId)
                    assertEquals(projectId, snapshot.getJSONObject("project").getString("id"))
                    if(templateId!=null&&library!=null){
                        assertEquals("E2EE_UPGRADE_REQUIRED",request("/api/shared/templates/$templateId?language=en",expected=409).getString("error"))
                        val template=auth.sharedTemplate(spaceId,templateId,"en",false)
                        assertEquals(templateTitle,template.getString("title"))
                        assertEquals(sharedTask.getString("title"),template.getJSONObject("manifest").getJSONArray("tasks").getJSONObject(0).getString("title"))
                        val libraryId=library.getString("id")
                        val events=NativePrivateProducts.sharedRequest(accountScope,"GET","/shared/projects/$libraryId/activity",null).getJSONArray("events")
                        val created=(0 until events.length()).map(events::getJSONObject).single{event->
                            event.getString("action")=="template.created"&&event.getString("objectId")==templateId
                        }
                        assertEquals(templateTitle,created.getJSONObject("details").getString("objectTitle"))
                    }
                    if (savedDrafts.isNotEmpty()) {
                        val archive = E2eeContentArchive(NativePrivateProducts.account(accountScope, owner)).capture()
                        val recoveryKey = GenesisBackupContainer.newRecoveryKey()
                        val reopened = GenesisBackupContainer.open(GenesisBackupContainer.seal(archive, recoveryKey), recoveryKey)
                        assertRetainedDrafts(
                            reopened, owner, mapOf("project" to projectId, "space" to spaceId), savedDrafts,
                            library?.getString("id"),
                        )
                    }
                    if (fixtureFile != null && fixtureImage != null) {
                        val tasks = snapshot.getJSONArray("tasks")
                        val retained = (0 until tasks.length()).map(tasks::getJSONObject)
                            .single { it.getString("id") == sharedTask.getString("id") }
                        val attachment = retained.getJSONArray("attachments").getJSONObject(0)
                        assertEquals("retained-private-file.txt", attachment.getString("name"))
                        assertArrayEquals(fixtureFile, auth.sharedTaskFile(retained.getString("id"), attachment.getString("id")))
                        val image = NativePrivateProducts.sharedRequest(accountScope, "GET", "/shared/tasks/${retained.getString("id")}/image", null)
                        assertArrayEquals(fixtureImage, E2eeEnvelope.decode(image.getString("data"), image.getInt("size")))
                        verifySharedMaps(auth, accountScope, owner, spaceId, fixtureMaps)
                        val created = auth.createSharedTask(projectId, JSONObject().put("title", "NEW $canary").put("statusId", ""))
                        assertEquals("chaos-open:$projectId", created.getJSONObject("task").getString("statusId"))
                    }
                    if (automation != null) {
                        verifySharedAutomationRun(auth, accountScope, projectId, automation, canary)
                    }
                }
            }
        } finally {
            NativeMigrationUiState.state.value?.let{NativeMigrationUiState.close(it.id)}
            if (args.getString("genesisPhonePreviews") == "true") NativeActivityVisit.onPause()
            controller?.onTrialBackground();recovery?.secret?.fill(0);HttpsURLConnection.setDefaultSSLSocketFactory(previous)
        }
    }

    // Only the two local test packages use these phases. Transfers contain
    // synthetic fixtures and public protocol packets and never reach production.
    private suspend fun withSharedDeviceFixture(
        fresh: Boolean,
        renewSession: Boolean = false,
        operation: suspend (AuthController, String, JSONObject) -> Unit,
    ) {
        val args = InstrumentationRegistry.getArguments()
        val previous = installFixtureTrust(args)
        var controller: AuthController? = null
        var secret: ByteArray? = null
        try {
            assertRecoveryFixture(args)
            val reference = JSONObject(File(app.filesDir, "qa-recovery-kit.json").readText())
            val owner = if (fresh || renewSession) signInFixtureAccount() else reference.getJSONObject("kit").getString("ownerId")
            val scope = CloudAccountSnapshot.scopeFor(owner)
            val auth = AuthController.get(app)
            controller = auth
            val vault = E2eeDeviceVault(app, owner)
            if (fresh) assertFalse(vault.exists()) else assertTrue(vault.exists())
            auth.onTrialForeground()
            auth.checkSession()
            withTimeout(120_000) {
                auth.state.first { it.user?.uid == owner && it.user?.privateVault == true && !it.busy }
            }
            if (fresh) secret = E2eeEnvelope.decode(File(app.filesDir, "qa-recovery-secret").readText(), 32)
            auth.unlockPrivateVaultMaterial(secret, if (fresh) reference.getJSONObject("kit") else null,
                false, false, auth.privateUiOwnerGuard(owner))
            assertTrue(auth.state.value.ready)
            assertTrue(NativePrivateProducts.isOpen(scope))
            operation(auth, scope, reference)
        } finally {
            controller?.onTrialBackground()
            secret?.fill(0)
            HttpsURLConnection.setDefaultSSLSocketFactory(previous)
        }
    }

    private suspend fun seedRecoveryFixture(
        args: Bundle,
        auth: AuthController,
        accountScope: String,
        owner: String,
        material: E2eeKeys.RecoveryState,
        projectId: String,
        sharedTask: JSONObject,
        transferSharedScopes: suspend () -> Unit,
    ) {
        // The fixture runner has just verified the owned emulator's
        // screen credential. The existing UI entry is exercised by the
        // regular end-to-end test below.
        auth.unlockPrivateVaultMaterial(material.secret, material.kit, false, false, auth.privateUiOwnerGuard(owner))
        val task = verifyPrivateTaskEdits(accountScope)
        verifyPrivateTaskSync(auth, accountScope, task)
        if (args.getString("genesisVerifyPersonalRevocation") == "true") {
            verifyPersonalRevocation(auth, accountScope, task, material.kit)
            return
        }
        val reference = JSONObject().put("kit", material.kit)
            .put("originalDevice", NativePrivateProducts.currentAccount(accountScope).device.deviceId)
            .put("taskId", task.id).put("title", task.title)
            .put("description", requireNotNull(app.repository.get(task.id)).description)
        if (args.getString("genesisRecoverSharedTask") == "true") {
            transferSharedScopes()
            val sharedTaskId = sharedTask.getString("id")
            val sharedTasks = auth.sharedProject(projectId).getJSONArray("tasks")
            val verifiedTask = (0 until sharedTasks.length()).map(sharedTasks::getJSONObject)
                .single { it.getString("id") == sharedTaskId }
            assertEquals(sharedTask.getString("title"), verifiedTask.getString("title"))
            reference.put("projectId", projectId).put("sharedTaskId", sharedTaskId)
                .put("sharedTaskTitle", verifiedTask.getString("title"))
        }
        val attachmentId = UUID.randomUUID().toString()
        val client = NativePrivateProducts.currentAccount(accountScope).client
        withContext(Dispatchers.IO) {
            client.prepare("attachment", attachmentId, recoveryAttachmentBytes(), 0, "sample.bin", "application/octet-stream")
            assertEquals(1L, client.flush("attachment", attachmentId))
        }
        if (args.getString("genesisObservePrivateReminder") == "true") {
            verifyGenericPrivateReminder(accountScope, task.id)
        }
        reference.put("attachmentId", attachmentId)
        File(app.filesDir, "qa-recovery-secret").writeText(E2eeEnvelope.encode(material.secret))
        File(app.filesDir, "qa-recovery-kit.json").writeText(reference.toString())
        if (args.getString("genesisArchiveRestore") == "true") {
            withContext(Dispatchers.IO) { exportPendingPersonalTask(accountScope, owner, task.id) }
        }
    }

    private suspend fun verifyPersonalRevocation(
        auth: AuthController,
        scope: String,
        task: LocalTask,
        kit: JSONObject,
    ) {
        val account = NativePrivateProducts.currentAccount(scope)
        val owner = account.ownerId
        val ownId = account.device.deviceId
        val roster = auth.reviewPersonalDevices(account) {}
        assertEquals(listOf(ownId), roster.devices)
        assertEquals("E2EE_DEVICE_REVOKE_TARGET",
            runCatching { auth.revokePersonalDevice(account, roster, ownId) {} }.exceptionOrNull()?.message)

        val peerId = UUID.randomUUID().toString()
        val peerKeys = E2eeKeys.generateDeviceKeys()
        val challenge = request("/api/e2ee/v1/challenge", "POST", JSONObject()
            .put("scopeId", roster.scopeId).put("deviceId", peerId).put("keys", E2eeKeys.publicKeys(peerKeys)))
        val challengeBytes = E2eeDeviceAccessContract.proof(challenge)
        val selfProof = try {
            Signature.getInstance("SHA256withECDSA").run {
                initSign(peerKeys.signing.private)
                update(challengeBytes)
                E2eeEnvelope.encode(E2eeEnvelope.derToP1363(sign()))
            }
        } finally { challengeBytes.fill(0) }
        val pin = kit.getJSONObject("authority")
        val join = JSONObject().put("format", "genesis-device-access-request-v1")
            .put("target", JSONObject().put("ownerId", owner).put("scopeId", roster.scopeId)
                .put("kind", "personal").put("resourceId", owner).put("authority", pin))
            .put("challenge", challenge).put("selfProof", selfProof)
        val enrollment = withContext(Dispatchers.IO) {
            account.client.prepareDeviceAccess(join, E2eeDeviceAccessContract.fingerprint(join))
        }
        request("/api/e2ee/v1/command", "POST", enrollment)
        assertEquals("E2EE_DEVICE_REVIEW_STALE",
            runCatching { auth.revokePersonalDevice(account, roster, peerId) {} }.exceptionOrNull()?.message)
        val latest = auth.reviewPersonalDevices(account) {}
        val queued = app.repository.save(requireNotNull(app.repository.get(task.id))
            .copy(description = "Queued before personal-device revocation"))
        assertTrue(NativePrivateProducts.hasPendingPersonalChanges(scope))
        assertEquals("E2EE_PENDING_SAVE_REQUIRED",
            runCatching { auth.revokePersonalDevice(account, latest, peerId) {} }.exceptionOrNull()?.message)
        NativePrivateProducts.flush(scope)
        assertEquals(queued.description, readServerPersonalTask(scope, queued.id).getString("description"))

        fun directory(): E2eeDirectory.Verified = E2eeDirectory.verify(owner, roster.scopeId, pin,
            request("/api/e2ee/v1/directory", "POST", JSONObject().put("scopeId", roster.scopeId)).getJSONArray("events"))
        fun peerRead(frame: E2eeDirectory.Verified, expected: Int): JSONObject {
            val packet = E2eeCommands.sign(JSONObject().put("protocol", 1).put("ownerId", owner)
                .put("scopeId", frame.scopeId).put("deviceId", peerId).put("action", "get")
                .put("expectedRevision", frame.checkpoint.revision).put("checkpointHash", frame.checkpoint.hash)
                .put("securityEpoch", frame.securityEpoch).put("operationId", UUID.randomUUID().toString())
                .put("payload", JSONObject().put("domain", "workspace").put("objectId", "personal-product-live-v1")),
                peerKeys.signing.private)
            return request("/api/e2ee/v1/read", "POST", packet, expected)
        }
        val before = directory()
        assertEquals(1, peerRead(before, 200).getJSONArray("envelopes").length())
        host.scenario.onActivity { activity ->
            activity.setContent {
                MaterialTheme {
                    androidx.compose.foundation.layout.Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                        PersonalTrustedDevicesSettings("en")
                    }
                }
            }
        }
        val load = "personal-devices-load"
        val target = "personal-device-revoke-$peerId"
        val confirm = "personal-device-confirm-revoke"
        compose.onNodeWithTag(load).performScrollTo().performClick()
        compose.waitUntil(30_000) { compose.onAllNodesWithTag(target).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("personal-device-revoke-$ownId").assertDoesNotExist()
        compose.onNodeWithTag(target).performScrollTo().performClick()
        compose.onNodeWithText("Cancel").performClick()
        assertEquals(before.checkpoint, directory().checkpoint)
        compose.onNodeWithTag(target).performScrollTo().performClick()
        compose.onNodeWithTag(confirm).assertIsEnabled().performClick()
        withTimeout(120_000) { auth.state.first { it.requiresSignIn && !it.ready } }
        assertFalse(NativePrivateProducts.isOpen(scope))
        request("/api/e2ee/v1/status", expected = 401)

        assertEquals(owner, signInFixtureAccount())
        val after = directory()
        assertEquals(before.cryptoEpoch + 1, after.cryptoEpoch)
        assertEquals(before.securityEpoch + 1, after.securityEpoch)
        assertTrue(requireNotNull(after.devices[peerId]).revoked)
        assertFalse(requireNotNull(after.devices[ownId]).revoked)
        assertEquals("E2EE_REVOKED_DEVICE", peerRead(after, 409).getString("error"))
        File(app.filesDir, "qa-recovery-kit.json").writeText(JSONObject().put("kit", kit)
            .put("originalDevice", ownId).put("taskId", task.id).put("title", task.title)
            .put("revokedDevice", peerId).put("rotatedEpoch", after.cryptoEpoch).toString())
    }

    @Test fun survivingPersonalDeviceReadsAndWritesAfterRevocation() = runBlocking {
        withSharedDeviceFixture(fresh = false, renewSession = true) { _, scope, reference ->
            val account = NativePrivateProducts.currentAccount(scope)
            assertEquals(reference.getString("originalDevice"), account.device.deviceId)
            assertEquals(reference.getLong("rotatedEpoch"), account.directory.cryptoEpoch)
            assertTrue(account.directory.devices.getValue(reference.getString("revokedDevice")).revoked)
            val task = requireNotNull(app.repository.get(reference.getString("taskId")))
            assertEquals(reference.getString("title"), task.title)
            assertTrue(task.done)
            val changed = app.repository.save(task.copy(description = "Saved by the remaining trusted device"))
            NativePrivateProducts.flush(scope)
            assertEquals(changed.description, readServerPersonalTask(scope, task.id).getString("description"))
        }
    }

    @Test fun requestSharedAccessOnRecoveredClient() = runBlocking {
        withSharedDeviceFixture(fresh = true) { controller, scope, reference ->
            val account = NativePrivateProducts.currentAccount(scope)
            val task = requireNotNull(app.repository.get(reference.getString("taskId")))
            assertEquals(reference.getString("title"), task.title)
            assertNotEquals(reference.getString("originalDevice"), account.device.deviceId)
            val project = reference.getString("projectId")
            val refusal = runCatching { controller.sharedProject(project) }.exceptionOrNull()
            assertEquals("E2EE_REVOKED_DEVICE", refusal?.message)
            val view = controller.createPrivateDeviceAccess("project:$project")
            File(app.filesDir, "qa-device-request.json").writeText(view.toString())
        }
    }

    @Test fun approveSharedAccessOnTrustedClient() = runBlocking {
        withSharedDeviceFixture(fresh = false) { controller, scope, reference ->
            val account = NativePrivateProducts.currentAccount(scope)
            assertEquals(reference.getString("originalDevice"), account.device.deviceId)
            val candidate = JSONObject(File(app.filesDir, "qa-device-request.json").readText())
            val payload = candidate.getJSONObject("state").getJSONObject("request").toString()
            val fingerprint = candidate.getString("fingerprint")
            val review = controller.reviewPrivateDeviceAccess(payload) {}
            val checkpoint = requireNotNull(review.checkpoint)
            assertEquals(fingerprint, review.fingerprint)
            val wrong = (if (fingerprint.startsWith("A")) "B" else "A") + fingerprint.drop(1)
            val rejected = runCatching { controller.approvePrivateDeviceAccess(payload, wrong, checkpoint) {} }.exceptionOrNull()
            assertEquals("E2EE_DEVICE_FINGERPRINT_REQUIRED", rejected?.message)
            val stale = checkpoint.copy(revision = checkpoint.revision - 1)
            val changedPlan = runCatching { controller.approvePrivateDeviceAccess(payload, fingerprint, stale) {} }.exceptionOrNull()
            assertEquals("E2EE_DEVICE_ACCESS_PLAN_CHANGED", changedPlan?.message)
            val approval = controller.approvePrivateDeviceAccess(payload, fingerprint, checkpoint) {}
            assertEquals(fingerprint, approval.getString("fingerprint"))
            File(app.filesDir, "qa-device-approval.json").writeText(
                approval.getJSONObject("state").getJSONObject("approval").toString())
        }
    }

    @Test fun readSharedAccessOnRecoveredClient() = runBlocking {
        withSharedDeviceFixture(fresh = false) { controller, scope, reference ->
            val id = JSONObject(File(app.filesDir, "qa-device-request.json").readText())
                .getJSONObject("state").getString("id")
            assertNotEquals(reference.getString("originalDevice"), NativePrivateProducts.currentAccount(scope).device.deviceId)
            val input = File(app.filesDir, "qa-device-approval.json").readText()
            assertTrue(controller.submitPrivateDeviceAccess(id, input).getJSONObject("state").getBoolean("complete"))
            val tasks = controller.sharedProject(reference.getString("projectId")).getJSONArray("tasks")
            val shared = (0 until tasks.length()).map(tasks::getJSONObject)
                .single { it.getString("id") == reference.getString("sharedTaskId") }
            assertEquals(reference.getString("sharedTaskTitle"), shared.getString("title"))
        }
    }

    @Test fun revokeSharedScopeDeviceWithSignedRotation() = runBlocking {
        withSharedDeviceFixture(fresh = false, renewSession = true) { _, scope, reference ->
            val account = NativePrivateProducts.currentAccount(scope)
            val device = account.device
            assertEquals(reference.getString("originalDevice"), device.deviceId)
            val projectScope = "project:${reference.getString("projectId")}"
            val opened = withContext(Dispatchers.IO) { E2eeSharedTrust(account).open(projectScope) }
            val frame = opened.directory
            val candidate = JSONObject(File(app.filesDir, "qa-device-request.json").readText())
                .getJSONObject("state").getJSONObject("request").getJSONObject("challenge").getString("deviceId")
            assertTrue(frame.devices[candidate]?.revoked == false)
            val remaining = frame.devices.values.filter { !it.revoked && it.deviceId != candidate }
            assertEquals(listOf(device.deviceId), remaining.map { it.deviceId })
            fun packet(action: String, payload: JSONObject) = E2eeCommands.sign(
                JSONObject().put("protocol", 1).put("ownerId", frame.ownerId).put("scopeId", projectScope)
                    .put("deviceId", device.deviceId).put("action", action)
                    .put("expectedRevision", frame.checkpoint.revision).put("checkpointHash", frame.checkpoint.hash)
                    .put("securityEpoch", frame.securityEpoch).put("operationId", UUID.randomUUID().toString())
                    .put("payload", payload), device.keys().signing.private)
            val manifest = request("/api/e2ee/v1/read", "POST",
                packet("active-heads", JSONObject().put("offset", 0).put("manifestHash", JSONObject.NULL)))
            assertEquals(frame.checkpoint.hash, manifest.getString("checkpointHash"))
            assertEquals(frame.checkpoint.revision, manifest.getLong("directoryRevision"))
            val epoch = frame.cryptoEpoch + 1
            val keyId = UUID.randomUUID().toString()
            val root = E2eeKeys.freshSecret()
            val rotation = try {
                fun capsule(recipient: String, receivingKey: String) = E2eeKeys.sealRoot(
                    root, receivingKey, E2eeKeys.RootRecipient(frame.ownerId, projectScope, epoch, keyId, recipient))
                val capsules = JSONArray().put(JSONObject().put("deviceId", device.deviceId)
                    .put("capsule", capsule(device.deviceId, remaining.single().receivingKey)))
                packet("rotate", JSONObject().put("revokedDeviceIds", JSONArray().put(candidate))
                    .put("cryptoEpoch", epoch).put("securityEpoch", frame.securityEpoch + 1).put("keyId", keyId)
                    .put("capsules", capsules)
                    .put("recoveryCapsule", capsule("recovery", frame.recoveryKit.getJSONObject("authority").getString("receivingKey")))
                    .put("retiredManifestHash", manifest.getString("manifestHash"))
                    .put("retiredObjectCount", manifest.getLong("objectCount")))
            } finally {
                root.fill(0)
            }
            val receipt = request("/api/e2ee/v1/command", "POST", rotation)
            assertEquals(epoch, receipt.getLong("cryptoEpoch"))
            assertEquals(frame.securityEpoch + 1, receipt.getLong("securityEpoch"))
            assertTrue(receipt.getBoolean("signInRequired"))
        }
    }

    @Test fun ownerPublishesNewTaskAfterRotation() = runBlocking {
        withSharedDeviceFixture(fresh = false, renewSession = true) { controller, scope, reference ->
            val project = reference.getString("projectId")
            val account = NativePrivateProducts.currentAccount(scope)
            val frame = withContext(Dispatchers.IO) { E2eeSharedTrust(account).open("project:$project").directory }
            assertEquals(reference.getString("originalDevice"), account.device.deviceId)
            assertTrue(frame.cryptoEpoch > 1)
            val title = "Post-rotation QA " + UUID.randomUUID()
            val task = controller.createSharedTask(project, JSONObject().put("title", title).put("statusId", "")).getJSONObject("task")
            val evidence = JSONObject().put("project", project).put("epoch", frame.cryptoEpoch).put("task", task.getString("id"))
            File(app.filesDir, "qa-owner-post-rotation-title").writeText(title)
            File(app.filesDir, "qa-post-rotation.json").writeText(evidence.toString())
        }
    }

    @Test fun trustedDeviceReadsAfterRotation() = runBlocking {
        withSharedDeviceFixture(fresh = false, renewSession = true) { controller, scope, reference ->
            val project = reference.getString("projectId")
            val opened = withContext(Dispatchers.IO) { E2eeSharedTrust(NativePrivateProducts.currentAccount(scope)).open("project:$project") }
            assertTrue(opened.directory.cryptoEpoch > 1)
            val tasks = controller.sharedProject(project).getJSONArray("tasks")
            val shared = (0 until tasks.length()).map(tasks::getJSONObject)
                .single { it.getString("id") == reference.getString("sharedTaskId") }
            assertEquals(reference.getString("sharedTaskTitle"), shared.getString("title"))
            if (InstrumentationRegistry.getArguments().getString("genesisVerifyPostRotation") == "true") {
                val published = JSONObject(File(app.filesDir, "qa-post-rotation.json").readText())
                assertEquals(project, published.getString("project"))
                assertEquals(published.getLong("epoch"), opened.directory.cryptoEpoch)
                val restored = (0 until tasks.length()).map(tasks::getJSONObject).single { it.getString("id") == published.getString("task") }
                assertEquals(File(app.filesDir, "qa-owner-post-rotation-title").readText(), restored.getString("title"))
            }
        }
    }

    @Test fun revokedDeviceCannotReadAfterSignIn() = runBlocking {
        withSharedDeviceFixture(fresh = false, renewSession = true) { controller, scope, reference ->
            assertNotEquals(reference.getString("originalDevice"), NativePrivateProducts.currentAccount(scope).device.deviceId)
            val project = reference.getString("projectId")
            val refusal = runCatching { controller.sharedProject(project) }.exceptionOrNull()
            assertEquals("E2EE_REVOKED_DEVICE", refusal?.message)
            if (InstrumentationRegistry.getArguments().getString("genesisVerifyPostRotation") == "true") {
                val published = JSONObject(File(app.filesDir, "qa-post-rotation.json").readText())
                assertEquals(project, published.getString("project"))
                val newTask = runCatching { controller.sharedTask(project, published.getString("task")) }.exceptionOrNull()
                assertEquals("E2EE_REVOKED_DEVICE", newTask?.message)
            }
            val task = requireNotNull(app.repository.get(reference.getString("taskId")))
            assertEquals(reference.getString("title"), task.title)
        }
    }

    @Test fun revokedDeviceEditsOrdinaryNeighbor() = runBlocking {
        withSharedDeviceFixture(fresh = false, renewSession = true) { controller, scope, reference ->
            val rotated = JSONObject(File(app.filesDir, "qa-post-rotation.json").readText())
            val protectedProject = reference.getString("projectId")
            assertEquals(protectedProject, rotated.getString("project"))
            assertNotEquals(reference.getString("originalDevice"), NativePrivateProducts.currentAccount(scope).device.deviceId)
            val refusal = runCatching { controller.sharedTask(protectedProject, rotated.getString("task")) }.exceptionOrNull()
            assertEquals("E2EE_REVOKED_DEVICE", refusal?.message)

            val spaces = controller.sharedSpaces().getJSONArray("spaces")
            val ordinarySpace = (0 until spaces.length()).map(spaces::getJSONObject)
                .single { it.optString("title") == "Ordinary neighbor workspace" }.getString("id")
            val projects = controller.sharedProjects(ordinarySpace).getJSONArray("projects")
            val ordinaryProject = (0 until projects.length()).map(projects::getJSONObject)
                .single { it.optString("title") == "Ordinary neighbor project" }.getString("id")
            assertNotEquals(protectedProject, ordinaryProject)
            val tasks = controller.sharedProject(ordinaryProject).getJSONArray("tasks")
            val before = (0 until tasks.length()).map(tasks::getJSONObject)
                .single { it.getString("title") == "Confirmed neighbor edit" }
            val task = before.getString("id")
            val title = "Ordinary edit from the revoked device"
            val changed = controller.updateSharedTask(ordinaryProject, task, JSONObject()
                .put("expectedRevision", before.getInt("revision")).put("title", title)).getJSONObject("task")
            assertEquals(title, changed.getString("title"))
            val revision = changed.getInt("revision")
            assertEquals(before.getInt("revision") + 1, revision)
            assertEquals(revision, changed.getJSONObject("writeReceipt").getInt("acceptedRevision"))
            File(app.filesDir, "qa-ordinary-neighbor.json").writeText(JSONObject()
                .put("space", ordinarySpace).put("project", ordinaryProject).put("task", task)
                .put("protectedProject", protectedProject).put("revision", revision).toString())
        }
    }

    @Test fun independentOrdinaryMemberConfirmsRevokedDeviceEdit() = runBlocking {
        val args = InstrumentationRegistry.getArguments()
        val previous = installFixtureTrust(args)
        var auth: AuthController? = null
        try {
            assertRecoveryFixture(args)
            val uid = signInFixtureAccount("premium4life")
            assertEquals("qa-${args.getString("genesisRecoveryRunId")}-premium4life", uid)
            val controller = AuthController.get(app)
            auth = controller
            controller.onTrialForeground()
            controller.checkSession()
            withTimeout(120_000) { controller.state.first { it.user?.uid == uid && it.ready && !it.busy } }
            assertFalse(controller.state.value.user?.privateVault == true)
            val ordinary = UUID.fromString(args.getString("genesisOrdinaryProject")).toString()
            val taskId = UUID.fromString(args.getString("genesisOrdinaryTask")).toString()
            val protectedProject = UUID.fromString(args.getString("genesisProtectedProject")).toString()
            val revision = requireNotNull(args.getString("genesisOrdinaryRevision")).toInt()
            val snapshot = controller.sharedProject(ordinary)
            assertEquals("member", snapshot.getJSONObject("project").getString("role"))
            val before = controller.sharedTask(ordinary, taskId).getJSONObject("task")
            assertEquals("Ordinary edit from the revoked device", before.getString("title"))
            assertEquals(revision, before.getInt("revision"))
            assertTrue(runCatching { controller.sharedProject(protectedProject) }.isFailure)
            assertTrue(request("/api/shared/projects/$protectedProject", expected = 404).has("error"))
            val title = "Ordinary edit from an independent member"
            val requestId = UUID.randomUUID().toString()
            val changed = request("/api/shared/projects/$ordinary/tasks/$taskId", "POST", JSONObject()
                .put("requestId", requestId).put("expectedRevision", revision).put("title", title)).getJSONObject("task")
            assertEquals(title, changed.getString("title"))
            assertEquals(revision + 1, changed.getInt("revision"))
            // An ordinary account still accepts the legacy update response.
            // Verify its durable acknowledgement using the same operation ID.
            val receipt = request("/api/shared/projects/$ordinary/task-write-receipts/$requestId").getJSONObject("receipt")
            assertEquals("committed", receipt.getString("state"))
            assertEquals(requestId, receipt.getString("requestId"))
            assertEquals(ordinary, receipt.getString("projectId"))
            assertEquals(taskId, receipt.getString("taskId"))
            assertEquals(revision + 1, receipt.getInt("acceptedRevision"))
        } finally {
            auth?.onTrialBackground()
            HttpsURLConnection.setDefaultSSLSocketFactory(previous)
        }
    }

    @Test fun trustedOwnerReadsIndependentOrdinaryMemberEdit() = runBlocking {
        withSharedDeviceFixture(fresh = false, renewSession = true) { controller, scope, reference ->
            assertEquals(reference.getString("originalDevice"), NativePrivateProducts.currentAccount(scope).device.deviceId)
            val args = InstrumentationRegistry.getArguments()
            val project = UUID.fromString(args.getString("genesisOrdinaryProject")).toString()
            val taskId = UUID.fromString(args.getString("genesisOrdinaryTask")).toString()
            val revision = requireNotNull(args.getString("genesisOrdinaryRevision")).toInt()
            val restored = controller.sharedTask(project, taskId).getJSONObject("task")
            assertEquals("Ordinary edit from an independent member", restored.getString("title"))
            assertEquals(revision + 1, restored.getInt("revision"))
        }
    }

    @Test fun queuedTaskResumesInAnotherAndroidProcess() = runBlocking {
        val args=InstrumentationRegistry.getArguments()
        org.junit.Assume.assumeTrue(args.getString("genesisQueueProcessDeath")=="resume")
        requireQueueFixture(args,"resume")
        val previous=installFixtureTrust(args)
        val marker=queueContinuation()
        var auth:AuthController?=null
        try {
            val snapshot=JSONObject(marker.readText())
            assertNotEquals("A new Android process must open the original queue",snapshot.getInt("pid"),android.os.Process.myPid())
            val owner=signInFixtureAccount()
            assertEquals(snapshot.getString("owner"),owner)
            val scope=CloudAccountSnapshot.scopeFor(owner)
            val controller=AuthController.get(app)
            auth=controller
            controller.onTrialForeground()
            controller.checkSession()
            withTimeout(120000){controller.state.first{it.user?.uid==owner&&it.user?.privateVault==true&&!it.busy&&!it.requiresSignIn}}
            assertEquals(scope,app.workspaceScope)
            assertFalse(NativePrivateProducts.isOpen(scope))
            fixtureColdUnlock(controller,owner,2)
            assertEquals(snapshot.getString("deviceId"),NativePrivateProducts.currentAccount(scope).device.deviceId)
            val taskId=snapshot.getString("taskId")
            val task=requireNotNull(app.repository.get(taskId))
            assertEquals(snapshot.getString("description"),task.description)
            assertEquals(snapshot.getLong("revision"),task.revision.toLong())
            assertEquals(snapshot.getString("remoteBefore"),readServerPersonalTask(scope,taskId).getString("description"))
            NativePrivateProducts.flush(scope)
            assertFalse(NativePrivateProducts.hasPendingPersonalChanges(scope))
            val remote=readServerPersonalTask(scope,taskId)
            assertEquals(taskId,remote.getString("id"))
            assertEquals(task.description,remote.getString("description"))
        } finally {
            auth?.onTrialBackground()
            if(marker.isFile)check(marker.delete())
            HttpsURLConnection.setDefaultSSLSocketFactory(previous)
        }
    }

    /** Deliver the equivalent of an already scheduled alarm through the manifest
     * receiver. Leave the verified notification posted for the isolated OS scan. */
    private suspend fun verifyGenericPrivateReminder(scope: String, taskId: String) {
        val manager = app.getSystemService(NotificationManager::class.java)
        assertTrue(manager.areNotificationsEnabled())
        manager.cancel("private-unlock", 7319)
        val deliveredAfter = System.currentTimeMillis()
        val alarm = Intent(app, ru.genesis.calendar.reminders.ReminderReceiver::class.java)
            .putExtra("scope", scope)
            .putExtra("id", taskId)
            .putExtra("revision", 1L)
        app.sendBroadcast(alarm)
        val posted = withTimeout(15_000) {
            var current = manager.activeNotifications.firstOrNull { it.tag == "private-unlock" && it.postTime >= deliveredAfter }
            while (current == null) {
                delay(100)
                current = manager.activeNotifications.firstOrNull { it.tag == "private-unlock" && it.postTime >= deliveredAfter }
            }
            requireNotNull(current).notification
        }
        assertEquals("GENESIS", posted.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString())
        assertNull(posted.extras.getCharSequence(Notification.EXTRA_TEXT))
        assertEquals(Notification.VISIBILITY_PRIVATE, posted.visibility)
        assertNotNull(posted.contentIntent)
    }

    private fun recoveryAttachmentBytes() = ByteArray(E2eeFiles.CHUNK_BYTES + 31) { (it * 17 + 3).toByte() }

    @Test fun cleanClientRecoversPrivateTaskWithSeparateSecret(): Unit = runBlocking {
        val args = InstrumentationRegistry.getArguments()
        val previous = installFixtureTrust(args)
        var auth: AuthController? = null
        var secret: ByteArray? = null
        try {
            assertRecoveryFixture(args)
            val owner = signInFixtureAccount()
            val scope = CloudAccountSnapshot.scopeFor(owner)
            val vault = E2eeDeviceVault(app, owner)
            assertFalse("No previously enrolled device vault", vault.exists())
            val keystore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            assertFalse(keystore.aliases().toList().any { it.startsWith("genesis.e2ee.device.v1.") })
            val reference = JSONObject(File(app.filesDir, "qa-recovery-kit.json").readText())
            val secretFile = File(app.filesDir, "qa-recovery-secret")
            val recoverySecret = E2eeEnvelope.decode(secretFile.readText(), 32)
            secret = recoverySecret
            assertTrue(secretFile.delete())
            val kit = reference.getJSONObject("kit")
            val taskId = reference.getString("taskId")
            assertNull(app.database.dao().task(scope, taskId))
            val controller = AuthController.get(app)
            auth = controller
            controller.onTrialForeground()
            controller.checkSession()
            withTimeout(120_000) {
                controller.state.first { it.user?.uid == owner && it.user?.privateVault == true && !it.busy && !it.requiresSignIn }
            }
            val guard = controller.privateUiOwnerGuard(owner)
            fun assertLocked() {
                assertFalse(controller.state.value.ready)
                assertFalse(NativePrivateProducts.isOpen(scope))
                assertFalse(vault.exists())
            }
            assertLocked()
            val missing = runCatching { controller.unlockPrivateVaultMaterial(null, kit, false, false, guard) }.exceptionOrNull()
            assertEquals("E2EE_RECOVERY_KIT_REQUIRED", missing?.message)
            assertLocked()
            val wrong = recoverySecret.copyOf().also { it[0] = (it[0].toInt() xor 1).toByte() }
            try {
                val error = runCatching { controller.unlockPrivateVaultMaterial(wrong, kit, false, false, guard) }
                    .exceptionOrNull()
                assertEquals("E2EE_UNLOCK_REQUIRED", error?.message)
                assertLocked()
            } finally {
                wrong.fill(0)
            }
            val damaged = JSONObject(kit.toString())
            damaged.getJSONObject("protectedKeys").put("ciphertext", "")
            val other = E2eeKeys.createRecoveryKit("synthetic-other-owner")
            try {
                for (invalid in listOf(damaged, other.kit)) {
                    assertTrue(runCatching { controller.unlockPrivateVaultMaterial(recoverySecret, invalid, false, false, guard) }.isFailure)
                    assertLocked()
                }
            } finally { other.secret.fill(0) }
            controller.unlockPrivateVaultMaterial(recoverySecret, kit, false, false, guard)
            assertRecoveredPersonalTask(controller, scope, reference)
            val restored = if (args.getString("genesisArchiveRestore") == "true" && args.getString("genesisArchiveInColdProcess") != "true")
                restorePendingPersonalTask(controller, scope, owner) else null
            controller.onTrialBackground()
            assertFalse(NativePrivateProducts.isOpen(scope))
            controller.onTrialForeground()
            controller.unlockPrivateVaultMaterial(null, null, false, false, controller.privateUiOwnerGuard(owner))
            assertRecoveredPersonalTask(controller, scope, reference)
            restored?.let { (id, title) -> assertEquals(title, app.repository.get(id)?.title) }
        } finally {
            auth?.onTrialBackground()
            secret?.fill(0)
            HttpsURLConnection.setDefaultSSLSocketFactory(previous)
        }
    }

    private suspend fun assertRecoveredPersonalTask(controller: AuthController, scope: String, reference: JSONObject) {
        assertTrue(controller.state.value.ready)
        val account = NativePrivateProducts.currentAccount(scope)
        assertTrue(E2eeDeviceVault(app, account.ownerId).exists())
        assertNotEquals(reference.getString("originalDevice"), account.device.deviceId)
        val task = requireNotNull(app.repository.get(reference.getString("taskId")))
        assertEquals(reference.getString("title"), task.title)
        assertEquals(reference.getString("description"), task.description)
        assertTrue(task.done)
        val attachment = withContext(Dispatchers.IO) {
            requireNotNull(account.client.read("attachment", reference.getString("attachmentId")))
        }
        assertEquals("sample.bin", attachment.filename)
        assertEquals("application/octet-stream", attachment.mediaType)
        assertArrayEquals(recoveryAttachmentBytes(), attachment.bytes)
    }

    @Test fun recoveredTaskAndAttachmentSurviveProcessDeath() = runBlocking {
        withSharedDeviceFixture(fresh = false) { controller, scope, reference ->
            assertFalse(File(app.filesDir, "qa-recovery-secret").exists())
            assertRecoveredPersonalTask(controller, scope, reference)
        }
    }

    @Test fun restoredDeviceImportsPendingTaskFromSystemPicker() = runBlocking {
        withSharedDeviceFixture(fresh = false) { controller, scope, reference ->
            val (id, title) = restorePendingPersonalTask(controller, scope, reference.getJSONObject("kit").getString("ownerId"))
            assertEquals(title, app.repository.get(id)?.title)
            assertRecoveredPersonalTask(controller, scope, reference)
        }
    }

    private fun exportPendingPersonalTask(scope: String, owner: String, originalId: String) {
        val account = NativePrivateProducts.account(scope, owner)
        val product = E2eePersonalProduct(account)
        val snapshot = product.load()
        val tasks = snapshot.getJSONArray("tasks")
        val original = (0 until tasks.length()).map(tasks::getJSONObject).single { it.getString("id") == originalId }
        val archivedId = UUID.randomUUID().toString()
        val archivedTitle = "Synthetic task restored from archive"
        tasks.put(JSONObject(original.toString()).put("id", archivedId).put("title", archivedTitle))
        product.stageSnapshot(snapshot)
        assertTrue(product.hasPendingChanges())

        val payload = E2eeContentArchive(account).capture()
        val sections = payload.getJSONArray("sections")
        val workspace = (0 until sections.length()).map(sections::getJSONObject)
            .single { it.getString("id") == "workspace" }.getJSONObject("data").getJSONArray("entries")
        val pending = (0 until workspace.length()).map(workspace::getJSONObject)
            .single { it.getString("objectId") == "personal-product-live-v1" }
        assertTrue(pending.getBoolean("pending"))
        val key = GenesisBackupContainer.newRecoveryKey()
        File(app.filesDir, "qa-content-archive").writeText(GenesisBackupContainer.seal(payload, key))
        File(app.filesDir, "qa-content-archive-reference").writeText(
            JSONObject().put("key", key).put("id", archivedId).put("title", archivedTitle).toString()
        )
    }

    private suspend fun restorePendingPersonalTask(auth: AuthController, scope: String, owner: String): Pair<String, String> {
        val referenceFile = File(app.filesDir, "qa-content-archive-reference")
        val reference = JSONObject(referenceFile.readText())
        assertTrue(referenceFile.delete())
        val id = reference.getString("id")
        val title = reference.getString("title")
        assertNull("Only the archive should contain the unsent task", app.repository.get(id))

        val account = NativePrivateProducts.account(scope, owner)
        val retained = retainArchiveFromPicker(auth, account, reference.getString("key"))

        val sections = retained.getJSONArray("sections")
        val sectionIndex = (0 until sections.length()).single { sections.getJSONObject(it).getString("id") == "workspace" }
        val entries = sections.getJSONObject(sectionIndex).getJSONObject("data").getJSONArray("entries")
        val entryIndex = (0 until entries.length()).single { entries.getJSONObject(it).getString("objectId") == "personal-product-live-v1" }
        val restore = E2eeNativePersonalContentRestore(app, account, auth.privateUiOwnerGuard(owner))
        suspend fun execute(action: String, input: JSONObject): JSONObject =
            withTimeout(120_000) { restore.execute(action, input).getJSONObject("state") }

        val state = execute("create", JSONObject().put("payload", retained).put("sectionIndex", sectionIndex)
            .put("entryIndex", entryIndex).put("versionId", "current"))
        val intent = JSONObject().put("id", state.getString("intentId"))
        val proposal = execute("preview", intent).getJSONObject("proposal")
        assertEquals(1, proposal.getInt("added"))
        assertTrue(proposal.getInt("skipped") >= 1)
        val unconfirmed = runCatching { execute("apply", intent) }.exceptionOrNull()
        assertTrue(unconfirmed?.message.orEmpty().contains("E2EE_RESTORE_REVIEW_REQUIRED"))
        assertNull(app.repository.get(id))

        execute("confirm", JSONObject(intent.toString()).put("fingerprint", proposal.getString("fingerprint")))
        val visibleRevision = NativePrivateProducts.revision.value
        assertTrue(execute("apply", intent).getBoolean("complete"))
        assertTrue(execute("apply", intent).getBoolean("complete"))
        assertTrue("The normal task list must refresh after restore", NativePrivateProducts.revision.value > visibleRevision)
        val task = requireNotNull(app.repository.get(id))
        assertEquals(title, task.title)
        assertFalse(JSONObject(task.sourceFieldsJson).getBoolean("syncToGoogle"))
        return id to title
    }

    private suspend fun retainArchiveFromPicker(auth: AuthController, account: E2eeProductAccount, key: String): JSONObject {
        check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
        val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        val documents = By.pkg(Pattern.compile("com\\.(google\\.)?android\\.documentsui"))
        fun clickObserved(selector: BySelector) {
            repeat(4) {
                val control = device.wait(Until.findObject(selector), 3_000) ?: return@repeat
                try {
                    val target = generateSequence(control) { it.parent }.firstOrNull { it.isClickable && it.isEnabled }
                        ?: control.takeIf { it.isEnabled }
                        ?: return@repeat
                    target.click()
                    device.waitForIdle()
                    return
                } catch (_: StaleObjectException) {
                    device.waitForIdle()
                }
            }
            error("Expected a visible archive picker control")
        }

        val resolver = app.contentResolver
        val filename = "Genesis-QA-${UUID.randomUUID()}.genesisbackup"
        val metadata = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
            put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream")
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        }
        val uri = requireNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, metadata))
        try {
            val archiveFile = File(app.filesDir, "qa-content-archive")
            requireNotNull(resolver.openOutputStream(uri, "w")).use { output ->
                archiveFile.inputStream().use { it.copyTo(output) }
            }
            assertTrue(archiveFile.delete())
            host.scenario.onActivity { activity ->
                activity.startActivity(Intent(activity, PagerTestActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
            }
            assertTrue("The QA activity must be visible before opening the archive dialog; foreground=${device.currentPackageName}",
                device.wait(Until.hasObject(By.pkg(app.packageName)), 15_000))
            compose.setContent {
                CompositionLocalProvider(LocalGenesisLanguage provides "en") {
                    MaterialTheme {
                        PrivateBackupHandoffHost(account.ownerId)
                        PrivateBackupDialog(account.ownerId, "Archive acceptance") {}
                    }
                }
            }
            compose.onNodeWithText("Keep imported content as history")
                .performScrollTo().assertIsEnabled().performClick()
            compose.waitUntil(20_000) {
                PrivateBackupHandoff.state.value?.phase in setOf("picking", "failed")
            }
            assertEquals("The archive handoff must launch the document picker", "picking", PrivateBackupHandoff.state.value?.phase)
            val pickerOpened = device.wait(Until.hasObject(documents), 30_000)
            assertTrue(
                "The system picker must open after the archive action. Foreground: ${device.currentPackageName}, " +
                    "handoff: ${PrivateBackupHandoff.state.value?.phase ?: "none"}",
                pickerOpened
            )
            if (!device.wait(Until.hasObject(By.text(filename)), 5_000)) {
                val roots = By.desc("Show roots")
                if (device.wait(Until.hasObject(roots), 3_000)) clickObserved(roots)
                clickObserved(By.text("Downloads"))
            }
            clickObserved(By.text(filename))
            assertTrue("The system picker must return the selected archive", device.wait(Until.gone(documents), 15_000))
            compose.waitUntil(20_000) {
                PrivateBackupHandoff.state.value?.phase in setOf("ready", "failed")
            }
            val job = requireNotNull(PrivateBackupHandoff.state.value)
            assertEquals("ready", job.phase)

            val guard = auth.privateUiOwnerGuard(account.ownerId)
            return withContext(Dispatchers.IO) {
                NativeBackupFileAccess(job) {
                    guard()
                    PrivateBackupHandoff.requireImport(job, account)
                }.use { access ->
                    val retained = access.read(app, GenesisBackupContainer.MAX_FILE) { bytes, size ->
                        val sealed = String(bytes, 0, size, Charsets.UTF_8)
                        val wrongKey = GenesisBackupContainer.newRecoveryKey()
                        assertTrue(runCatching { GenesisBackupContainer.open(sealed, wrongKey) }.isFailure)
                        val recovered = GenesisBackupContainer.open(sealed, key)
                        E2eeContentArchive(account).retain(E2eeContentArchive.contentOnlyInput(recovered))
                    }
                    access.current()
                    PrivateBackupHandoff.imported(app, job, account)
                    assertEquals("complete", PrivateBackupHandoff.state.value?.phase)
                    retained
                }
            }
        } finally {
            resolver.delete(uri, null, null)
        }
    }

    private fun seedSharedAutomationRun(projectId: String, statusId: String, canary: String): Triple<String, String, String> {
        val path = "/api/shared/projects/$projectId/automations"
        val calendar = JSONObject().put("version", 2).put("timeZone", "UTC").put("gregorianYearStart", "march")
        val definition = JSONObject().put("schemaVersion", 1).put("trigger", JSONObject().put("type", "created"))
            .put("conditions", JSONArray()).put("actions", JSONArray().put(JSONObject().put("type", "priority").put("value", 2)))
            .put("calendarMode", "profane").put("calendarContext", calendar)
        val rule = request(path, "POST", JSONObject().put("title", "RULE $canary").put("enabled", true)
            .put("operationId", UUID.randomUUID().toString()).put("definition", definition), expected = 201).getJSONObject("rule")
        val task = request("/api/shared/projects/$projectId/tasks", "POST", JSONObject().put("title", "HISTORIC RUN TASK $canary")
            .put("statusId", statusId).put("requestId", UUID.randomUUID().toString()), expected = 201).getJSONObject("task")
        val ruleId = rule.getString("id")
        val runs = request("$path/$ruleId/runs").getJSONArray("runs")
        assertEquals(1, runs.length())
        val run = runs.getJSONObject(0)
        assertEquals(task.getString("id"), run.getString("taskId"))
        assertEquals("pending", run.getString("state"))
        assertTrue(rule.getBoolean("enabled"))
        return Triple(ruleId, run.getString("id"), task.getString("id"))
    }

    private suspend fun verifySharedAutomationRun(
        auth: AuthController,
        accountScope: String,
        projectId: String,
        automation: Triple<String, String, String>,
        canary: String,
    ) {
        val (ruleId, runId, historicalTaskId) = automation
        suspend fun priority(taskId: String): Int =
            NativePrivateProducts.sharedRequest(accountScope, "GET", "/shared/projects/$projectId/tasks/$taskId", null)
                .getJSONObject("task").getInt("priority")

        auth.flushSharedOfflineTasks()
        val prior = auth.sharedAutomationRuns(projectId, ruleId, null).getJSONArray("runs")
        assertEquals(1, prior.length())
        val archived = prior.getJSONObject(0)
        assertEquals(runId, archived.getString("id"))
        assertEquals("pending", archived.getString("state"))
        assertTrue(archived.getBoolean("historyOnly"))
        assertEquals(0, priority(historicalTaskId))

        val task = auth.createSharedTask(projectId, JSONObject().put("title", "NEW $canary").put("statusId", "")).getJSONObject("task")
        val taskId = task.getString("id")
        delay(31_000)
        auth.flushSharedOfflineTasks()
        assertEquals(2, priority(taskId))
        val updated = auth.sharedAutomationRuns(projectId, ruleId, null).getJSONArray("runs")
        assertEquals(2, updated.length())
        val runs = (0 until updated.length()).map(updated::getJSONObject)
        assertEquals("succeeded", runs.single { it.getString("taskId") == taskId }.getString("state"))
        assertEquals("pending", runs.single { it.getString("id") == runId }.getString("state"))
        assertEquals(0, priority(historicalTaskId))
    }

    private fun seedSharedMaps(spaceId: String, projectId: String, canary: String): List<Pair<MindmapDocument, MindmapDocument>> =
        listOf(projectId, null).map { project ->
            val first = MindmapDocument.new("MAP ${if (project == null) "SPACE" else "PROJECT"} $canary", project)
            val second = first.copy(nodes = first.nodes.map { it.copy(text = "Edited ${it.text}") })
            for ((revision, map) in listOf(first, second).withIndex()) {
                val result = request("/api/shared/spaces/$spaceId/mindmaps/${map.id}", "PUT", JSONObject()
                    .put("expectedRevision", revision).put("schemaVersion", 1)
                    .put("operationId", UUID.randomUUID().toString()).put("document", map.json()))
                assertEquals(revision + 1, result.getInt("revision"))
            }
            first to second
        }

    private suspend fun verifyPrivateTaskEdits(scope: String): LocalTask {
        val tasks = app.repository
        assertEquals(scope, tasks.scope)
        assertEquals("active", app.database.dao().legacyScopeFence(scope)?.phase)
        val webId = "web:${UUID.randomUUID()}"
        NativePrivateProducts.mutate(scope) { snapshot ->
            snapshot.getJSONArray("tasks").put(JSONObject().put("id", webId).put("title", "Undated web task")
                .put("customLabel", "preserved"))
            snapshot to Unit
        }
        val webTask = requireNotNull(tasks.get(webId))
        assertEquals("", webTask.date)
        assertEquals(5, webTask.priority)
        val updatedWebTask = tasks.save(webTask.copy(description = "Edited on Android"))
        assertEquals("preserved", JSONObject(updatedWebTask.sourceFieldsJson).getString("customLabel"))
        tasks.delete(webId, updatedWebTask.revision)
        val series = tasks.save(LocalTask(title = "Private task series", date = "2026-11-26",
            recurrence = RecurrenceConfig(enabled = true, mode = "classic", pattern = "daily", rangeEnd = "2026-11-27")))
        val occurrence = tasks.saveOccurrence(TaskOccurrences.standaloneDraft(series, "2026-11-27"))
        assertTrue("Detached date is removed from the parent series",
            "2026-11-27" in requireNotNull(tasks.get(series.id)).recurrenceExcludedDates)
        val edited = tasks.save(occurrence.copy(title = "Updated private task"))
        tasks.complete(edited.id)
        assertTrue(requireNotNull(tasks.get(edited.id)).done)
        val currentSeries = requireNotNull(tasks.get(series.id))
        tasks.delete(currentSeries.id, currentSeries.revision)
        assertNull(tasks.get(series.id))
        assertNull("Private edits never write to the retired task table", app.database.dao().task(scope, edited.id))
        assertNull(app.database.dao().task(scope, series.id))
        return edited
    }

    private suspend fun verifyPrivateTaskSync(auth: AuthController, scope: String, task: LocalTask,timeoutMillis:Long=120_000L) {
        val pending = ru.genesis.calendar.data.PrivatePersonalDocuments.observePendingWrites(
            scope, app.database.dao().observePendingOutbox(scope)
        )
        assertTrue("The drawer observes the encrypted edit before acknowledgement", pending.first())
        withContext(Dispatchers.Main) { auth.syncPending() }
        withTimeout(timeoutMillis) { pending.first { !it } }
        val remoteDescription = "Confirmed in a second product view"
        withContext(Dispatchers.IO) {
            val other = E2eePersonalProduct(NativePrivateProducts.currentAccount(scope))
            val confirmed = other.load()
            val rows = confirmed.getJSONArray("tasks")
            val row = (0 until rows.length()).map(rows::getJSONObject).single { it.getString("id") == task.id }
            assertTrue(row.getBoolean("done"))
            row.put("description", remoteDescription)
            other.stageSnapshot(confirmed)
            other.flush()
            assertFalse(other.hasPendingChanges())
        }
        assertNotEquals(remoteDescription, app.repository.get(task.id)?.description)
        // Use the ordinary foreground refresh. A previous flush can still be returning from IO
        // after its acknowledgement has become visible in the pending flow.
        withTimeout(timeoutMillis) {
            while (app.repository.get(task.id)?.description != remoteDescription) {
                withContext(Dispatchers.Main) { auth.refreshIfReady() }
                delay(250)
            }
            auth.taskSync.first { it.scope == scope && it.confirmed && !it.loading }
        }
        assertFalse(pending.first())
        assertNull(auth.state.value.outgoingSyncIssue)
    }

    private suspend fun verifySharedMaps(
        auth: AuthController,
        accountScope: String,
        owner: String,
        spaceId: String,
        expected: List<Pair<MindmapDocument, MindmapDocument>>,
    ) {
        val maps = MindmapRepository(app.database, SharedMindmapProtocol.scope(accountScope, spaceId),
            SharedMindmapProtocol.uid(owner, spaceId), SharedMindmapTransport(auth, owner, spaceId),
            privateShared = PrivateSharedMapBinding(accountScope, owner, spaceId))
        maps.refresh()
        for ((first, second) in expected) {
            val opened = maps.records.value.single { it.document.id == second.id }
            assertTrue(E2eeProductJson.same(second.json(), opened.document.json()))
            val history = maps.history(second.id).associateBy { it.revision }
            assertEquals(setOf(1L, 2L), history.keys)
            assertTrue(E2eeProductJson.same(first.json(), history.getValue(1L).document.json()))
            assertTrue(E2eeProductJson.same(second.json(), history.getValue(2L).document.json()))
            val edited = second.copy(nodes = second.nodes.map { it.copy(note = "Edited after migration") })
            maps.save(edited)
            assertTrue(E2eeProductJson.same(edited.json(), maps.serverVersion(edited.id).document.json()))
        }
    }

    private fun assertRetainedDrafts(
        archive: JSONObject,
        owner: String,
        resources: Map<String, String>,
        savedDrafts: Map<String, JSONObject>,
        templateLibraryId: String?,
    ) {
        fun rows(array: JSONArray) = (0 until array.length()).map(array::getJSONObject)
        val section = rows(archive.getJSONArray("sections")).single { it.getString("id") == "shared-drafts" }
        val data = section.getJSONObject("data")
        assertEquals("history-only", data.getString("execution"))
        val appearances = mutableListOf<Pair<String, String>>()
        for (entry in rows(data.getJSONArray("entries"))) {
            val scope = entry.optJSONObject("scope") ?: continue
            val snapshot = entry.getJSONObject("current")
            if (snapshot.getString("mediaType") != "application/json" || snapshot.getInt("size") == 0) continue
            val bytes = E2eeEnvelope.decode(snapshot.getString("bytes"), snapshot.getInt("size"))
            try {
                val document = org.json.JSONTokener(bytes.toString(Charsets.UTF_8)).nextValue() as? JSONObject ?: continue
                if (document.optString("format") != "genesis-private-local-work-v1") continue
                val path = document.getString("pathId")
                assertEquals("history-only", document.getString("execution"))
                val kind = path.substringBefore('.')
                assertEquals(owner, scope.getString("ownerId"))
                assertEquals(kind, scope.getString("kind"))
                val resourceId = scope.getString("resourceId")
                assertTrue(
                    "Each archived draft must belong to a migrated scope",
                    resourceId == resources.getValue(kind) || kind == "project" && resourceId == templateLibraryId,
                )
                for (row in rows(document.getJSONArray("entries"))) {
                    val value = row.getJSONObject("content")
                    assertEquals("history-only", value.getString("execution"))
                    val record = org.json.JSONTokener(value.getString("rawDocument")).nextValue() as? JSONObject ?: continue
                    for ((expectedPath, expectedRecord) in savedDrafts) {
                        if (E2eeProductJson.same(expectedRecord, record)) {
                            assertEquals(resources.getValue(expectedPath.substringBefore('.')), resourceId)
                            appearances.add(expectedPath to path)
                        }
                    }
                }
            } finally {
                bytes.fill(0)
            }
        }
        assertEquals(savedDrafts.keys.map { it to it }.toSet(), appearances.toSet())
        assertEquals("Each unsent record must occur exactly once in its own scope", savedDrafts.size, appearances.size)
    }
}
