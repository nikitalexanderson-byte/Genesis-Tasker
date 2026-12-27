import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
}

val genesisUrl = providers.gradleProperty("genesisUrl")
    .orElse("https://genesiscalendar.com/")
    .get()
val genesisUri = URI(genesisUrl)
require(genesisUri.scheme == "https" && !genesisUri.host.isNullOrBlank()) {
    "-PgenesisUrl must be an absolute HTTPS URL"
}
require(genesisUri.rawPath in listOf("", "/") && genesisUri.rawQuery == null && genesisUri.rawFragment == null && genesisUri.userInfo == null) {
    "-PgenesisUrl must be an HTTPS origin without a path, query, or credentials"
}
val genesisOrigin = "https://${genesisUri.authority}"
val genesisEdition = providers.gradleProperty("genesisEdition").orElse("aurora").get()
require(genesisEdition in setOf("aurora", "tasker", "sunna", "orthodox")) { "Unknown GENESIS edition: $genesisEdition" }
val auroraEdition = genesisEdition == "aurora"
val sunnaEdition = genesisEdition == "sunna"
val orthodoxEdition = genesisEdition == "orthodox"
val entryPath = when (genesisEdition) {
    "sunna" -> "/sunna"
    "orthodox" -> "/orthodox/app"
    "tasker" -> "/tasker"
    else -> "/android"
}
val downloadDirectory = when (genesisEdition) {
    "sunna" -> "/downloads/sunna"
    "orthodox" -> "/downloads/orthodox"
    "tasker" -> "/downloads/tasker"
    else -> ""
}
val apkBaseName = when (genesisEdition) {
    "sunna" -> "GENESIS-Sunna-Android"
    "orthodox" -> "GENESIS-Orthodox-Android"
    "tasker" -> "GENESIS-Tasker-Android"
    else -> "GENESIS-Android-Native"
}
val editionName = when (genesisEdition) {
    "sunna" -> "GENESIS.Sunna"
    "orthodox" -> "Genesis.Orthodox"
    "tasker" -> "Genesis Tasker"
    else -> "Genesis.Aurora"
}
val signingPrefix = when (genesisEdition) {
    "sunna" -> "GENESIS_SUNNA_ANDROID_SIGNING_"
    "orthodox" -> "GENESIS_ORTHODOX_ANDROID_SIGNING_"
    "tasker" -> "GENESIS_TASKER_ANDROID_SIGNING_"
    else -> "GENESIS_ANDROID_SIGNING_"
}
val releaseStore = providers.environmentVariable(signingPrefix + "STORE").orNull
val releaseStorePassword = providers.environmentVariable(signingPrefix + "STORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable(signingPrefix + "KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable(signingPrefix + "KEY_PASSWORD").orNull
val releaseSigningReady = listOf(releaseStore, releaseStorePassword, releaseKeyAlias, releaseKeyPassword)
    .all { !it.isNullOrBlank() }
val debugApplicationSuffix = providers.gradleProperty("genesisDebugApplicationIdSuffix").orElse(".debug").get()
require(debugApplicationSuffix.matches(Regex("(?:\\.[a-z][a-z0-9]*)*\\.debug"))) {
    "Debug application ID must end in .debug and remain separate from production"
}

android {
    namespace = "ru.genesis.calendar"
    compileSdk {
        version = release(37) {
            minorApiLevel = 2
        }
    }

    defaultConfig {
        applicationId = when (genesisEdition) {
            "sunna" -> "ru.genesis.sunna"
            "orthodox" -> "ru.genesis.orthodox"
            "tasker" -> "ru.genesis.tasker"
            else -> "ru.genesis.calendar"
        }
        minSdk = 26
        targetSdk = 37
        versionCode = 164
        versionName = "3.5.0"
        if (sunnaEdition) {
            versionCode = 161
            versionName = "1.0.0"
        } else if (!auroraEdition) {
            versionCode = if (orthodoxEdition) 163 else 165
            versionName = "1.0.0"
        }
        buildConfigField("boolean", "SUNNA_EDITION", sunnaEdition.toString())
        buildConfigField("boolean", "ORTHODOX_EDITION", orthodoxEdition.toString())
        buildConfigField("String", "GENESIS_APP_EDITION", "\"$genesisEdition\"")
        buildConfigField("String", "GENESIS_EDITION_ENTRY", "\"$entryPath\"")
        buildConfigField("String", "GENESIS_DOWNLOAD_DIRECTORY", "\"$downloadDirectory\"")
        buildConfigField("String", "GENESIS_APK_BASENAME", "\"$apkBaseName\"")
        buildConfigField("boolean", "PLAY_DISTRIBUTION", "false")
        buildConfigField("boolean", "PLAY_BILLING_ENABLED", "false")
        buildConfigField("boolean", "TRIAL_BUILD", "false")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        manifestPlaceholders["genesisHost"] = genesisUri.host
        buildConfigField("String", "GENESIS_ORIGIN", "\"$genesisOrigin\"")
        buildConfigField("String", "GENESIS_HOST", "\"${genesisUri.host}\"")
        resValue("string", "launch_url", genesisUrl)
        resValue("string", "app_name", editionName)
        val launcherIcons = listOf("ic_launcher") + listOf("green", "blue", "burgundy", "violet").flatMap { color ->
            listOf("light", "dark").map { scheme -> "ic_launcher_${color}_${scheme}" }
        }
        launcherIcons.forEach { icon ->
            manifestPlaceholders[icon] = when (genesisEdition) {
                "sunna" -> "@drawable/genesis_sunna_mark"
                "orthodox" -> "@drawable/genesis_orthodox_mark"
                else -> "@mipmap/$icon"
            }
        }
    }

    signingConfigs {
        if (releaseSigningReady) create("genesisRelease") {
            storeFile = file(requireNotNull(releaseStore))
            storePassword = releaseStorePassword
            keyAlias = releaseKeyAlias
            keyPassword = releaseKeyPassword
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = debugApplicationSuffix
            resValue("string", "app_name", "$editionName · Проверка")
        }
        release {
            if (releaseSigningReady) signingConfig = signingConfigs.getByName("genesisRelease")
            isMinifyEnabled = true
            ndk { debugSymbolLevel = "SYMBOL_TABLE" }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
        create("play") {
            initWith(getByName("release"))
            buildConfigField("boolean", "PLAY_DISTRIBUTION", "true")
            buildConfigField("boolean", "PLAY_BILLING_ENABLED", auroraEdition.toString())
        }
        // Local QA uses release R8/resource packaging under its own package and
        // a disposable debug certificate, so it cannot replace a user's release.
        create("qaRelease") {
            initWith(getByName("release"))
            applicationIdSuffix = ".qa1103.release"
            signingConfig = signingConfigs.getByName("debug")
            resValue("string", "app_name", if (auroraEdition) "$editionName · QA release" else "$editionName · QA")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
        compose = true
        resValues = true
    }
    sourceSets.getByName("androidTest").assets.srcDir("src/test/resources")
    // The same public path inventory is consumed by web and native migration.
    sourceSets.getByName("main").assets.srcDir("../../contracts/e2ee")
    sourceSets.getByName("androidTest").assets.srcDir(rootProject.file("../tests/fixtures"))
    sourceSets.getByName("test").resources.directories.add(rootProject.file("../tests/fixtures").absolutePath)
}

// Original byte copies in generated assets; no tracked duplicate or image conversion.
abstract class GenesisAssetsTask : Sync() {
    @get:OutputDirectory abstract val assetsDirectory: DirectoryProperty
}
val genesisAssets = tasks.register<GenesisAssetsTask>("genesisAssets") {
    assetsDirectory.set(layout.buildDirectory.dir("generated/genesisAssets"))
    from(rootProject.file("../public")) {
        include("feedback-audio/**", "mindmap-icons/**", "icons/**", "weekday-art/**", "day-art-v1/**", "month-art-v4/**", "lunar-month-art-v1/**",
            "theokyklos-art/**", "theokyklos-symbols/**", "stoicheion-cards/**",
            "achievement-art/**", "habit-ranks/**", "habit-reward-art/**", "hero-path/**",
            "calendar-art/**", "gregorian-months-v1/**", "solar-landscapes-v1/**", "tracker-art/**", "fonts/**", "genesis-hero.png", "month-frieze-v2.png")
    }
    if (!auroraEdition) from(rootProject.file("../app/sunna-copy.json")) { into("sunna") }
    if (sunnaEdition) {
        from(rootProject.file("../app")) {
            include("sunna-reader-copy.json", "sunna-terms.json",
                "sunna-quran.json", "sunna-quran-index.json")
            into("sunna")
        }
        from(rootProject.file("../public/sunna-quran")) { into("sunna/quran") }
        from(rootProject.file("../public/sunna-art")) { into("sunna/art") }
        from(rootProject.file("../public/sunna-sources.txt")) { into("sunna") }
    }
    if (orthodoxEdition) {
        from(rootProject.file("../app")) {
            include("orthodox-calendar-data.json", "orthodox-prayers.json", "orthodox-ui-copy.json", "orthodox-icons.json", "orthodox-reader-copy.json")
            into("orthodox")
        }
        from(rootProject.file("../public/orthodox/media")) { into("orthodox/media") }
    }
    from(rootProject.file("third-party-licenses")) { into("third-party-licenses") }
    from(rootProject.file("../app/translations.en.json")) { into("i18n") }
    if (auroraEdition) from(rootProject.file("../releases/android-3.5.0-notes.json")) { into("i18n") }
    from(rootProject.file("../app")) { include("solar-model-localization.js", "solar-model-labels.json", "ui-refinement-copy.json"); into("i18n") }
    from(rootProject.file("../app")) {
        include("translations.el.a.json", "translations.el.b.json", "translations.de.json", "translations.de.b.json", "translations.fr.json", "translations.fr.b.json",
            "translations.es.json", "translations.es.b.json", "translations.it.json", "translations.it.b.json", "translations.pt.json",
            "translations.pl.json", "translations.pl.b.json", "translations.sr.a.json", "translations.sr.b.json",
            "translations.uk.a.json", "translations.uk.b.json",
            "translations.zh.json", "translations.tr.json", "translations.ja.json", "translations.ja.b.json",
            "translations.he.json", "translations.ar.json", "translations.ko.json", "translations.nl.json")
        into("i18n")
    }
    from(rootProject.file("../app/curated-translations.en.json")) { into("i18n") }
    from(rootProject.file("../app/native-affairs-translations.json")) { into("i18n") }
    from(rootProject.file("../app/native-data-export-translations.json")) { into("i18n") }
    from(rootProject.file("../app/native-data-import-translations.json")) { into("i18n") }
    from(rootProject.file("../app/native-bulk-translations.json")) { into("i18n") }
    from(rootProject.file("../app/native-template-translations.json")) { into("i18n") }
    from(rootProject.file("../app/native-template-labels.json")) { into("i18n") }
    from(rootProject.file("../app/native-automations-translations.json")) { into("i18n") }
    from(rootProject.file("../app/native-saved-views-translations.json")) { into("i18n") }
    from(rootProject.file("../app/custom-field-recovery-translations.json")) { into("i18n") }
    from(rootProject.file("../app/planning-translations.json")) { into("i18n") }
    from(rootProject.file("../app/daily-advice-copy.json")) { into("i18n") }
    from(rootProject.file("../app/native-web-runtime-copy.json")) { into("i18n") }
    from(rootProject.file("../contracts/native-web-runtime-v1.json")) { into("i18n") }
    from(rootProject.file("../app/messenger-copy.json")) { into("i18n") }
    from(rootProject.file("../app/diary-copy.json")) { into("i18n") }
    from(rootProject.file("../app/dream-journal-copy.json")) { into("i18n") }
    from(rootProject.file("../app/release-319-copy.json")) { into("i18n") }
    from(rootProject.file("../app/dark-palette-copy.json")) { into("i18n") }
    from(rootProject.file("../app/lunar-triad-copy.json")) { into("i18n") }
    from(rootProject.file("../app/email-verification-copy.json")) { into("i18n") }
    from(rootProject.file("../app/support-notice-copy.json")) { into("i18n") }
    from(rootProject.file("../app/aurora/availability.json")) { into("i18n");rename{ "aurora-availability.json" } }
    from(rootProject.file("../app/habit-feedback-copy.json")) { into("i18n") }
    from(rootProject.file("../app/native-mobile-design-translations.json")) { into("i18n") }
    from(rootProject.file("../app/native-calendar-month-copy.json")) { into("i18n") }
    from(rootProject.file("../app/stoicheion-alphabet-copy.json")) { into("i18n") }
    from(rootProject.file("../app")) { include("mindmap-icon-catalog.json", "mindmap-icon-names.json", "mindmap-feature-copy.json"); into("catalogs") }
    from(rootProject.file("../app/daily-advice-affinity.json")) { into("catalogs") }
    from(rootProject.file("../app/daily-advice-topics.json")) { into("catalogs") }
    from(rootProject.file("../app/solar-landscape-palette.json")) { into("catalogs") }
    from(rootProject.file("../app/solar-night-stars.json")) { into("catalogs") }
    from(rootProject.file("../app/weather-visuals-v1.json")) { into("catalogs") }
    from(rootProject.file("../app/weather-copy.json")) { into("i18n") }
    from(rootProject.file("../app/plan-guidance-copy.json")) { into("i18n") }
    from(rootProject.file("../app/sprint-report-translations.json")) { into("i18n") }
    from(rootProject.file("../app/workflow-draft-translations.json")) { into("i18n") }
    from(rootProject.file("../app/workflow-translations.json")) { into("i18n") }
    from(rootProject.file("../app/habit-report-translations.json")) { into("i18n") }
    from(rootProject.file("../app/habit-practice-copy.json")) { into("i18n") }
    from(rootProject.file("../app/habit-auto-delete-copy.json")) { into("i18n") }
    from(rootProject.file("../app/advice-collections-copy.json")) { into("i18n") }
    from(rootProject.file("../app/advice-notification-copy.json")) { into("i18n") }
    from(rootProject.file("../app/advice-psychopompia-copy.json")) { into("i18n") }
    from(rootProject.file("../app/billing-safety-copy.json")) { into("i18n") }
    from(rootProject.file("../app/billing-feature-copy.json")) { into("i18n") }
    from(rootProject.file("../app/billing-trial-copy.json")) { into("i18n") }
    from(rootProject.file("../app/donation-method-copy.json")) { into("i18n") }
    from(rootProject.file("../server/resources/feature-access-policy.json")) { into("catalogs") }
    from(rootProject.file("../server/resources/billing-catalog.json")) { into("catalogs") }
    from(rootProject.file("../server/resources/advice-age-access-policy.json")) { into("catalogs") }
    from(rootProject.file("../app/habit-timer-preferences-copy.json")) { into("i18n") }
    from(rootProject.file("../app/emoji-catalog.json")) { into("i18n") }
    from(rootProject.file("../app/emoji-full-catalog.json")) { into("i18n") }
    from(rootProject.file("../app/emoji-variant-copy.json")) { into("i18n") }
    from(rootProject.file("../app")) { include("calendar-days.*.json"); into("i18n") }
    from(rootProject.file("../app/stoicheion.en.json")) { into("i18n") }
    from(rootProject.file("../app/stoicheion-restoration-content.json")) { into("catalogs") }
    from(rootProject.file("../app/stoicheion-restoration-ui.json")) { into("catalogs") }
    from(rootProject.file("../app/stoicheion-reading-layout.json")) { into("catalogs") }
    from(rootProject.file("../app/stoicheion-timeline.json")) { into("catalogs") }
    from(rootProject.file("../app/stoicheion-timeline-web.json")) { into("catalogs") }
    from(rootProject.file("../app/olympian-isopsephy.json")) { into("catalogs") }
    from(rootProject.file("../app/future-modeling.json")) { into("catalogs") }
    from(rootProject.file("../server/resources/modeling-service.json")) { into("catalogs") }
    from(rootProject.file("../app/modeling-service-copy.json")) { into("i18n") }
    from(rootProject.file("../app/draw-access-copy.json")) { into("i18n") }
    from(rootProject.file("../app/referral-copy.json")) { into("i18n") }
    from(rootProject.file("../app/future-modeling-locales")) { include("*.json"); into("catalogs/future-modeling-locales") }
    from(rootProject.file("../app/stoicheion-restoration-locales")) { into("catalogs/stoicheion-restoration-locales") }
    from(rootProject.file("../app/catalog-translations")) {
        include("*.json")
        into("i18n/catalog-translations")
    }
    from(rootProject.file("../app/ui-translations")) { include("*.json"); into("i18n/ui-translations") }
    from(rootProject.file("../app/backup-locales")) { include("*.json"); into("i18n/backup-locales") }
    from(rootProject.file("../app/shared-work-translations")) { include("*.json"); into("i18n/shared-work-translations") }
    from(rootProject.file("../app/year-translations")) {
        include("*.json")
        into("i18n/year-translations")
    }
    // Only public edition pins are bundled; large catalogue bodies stay lazy.
    from(rootProject.file("../contracts/public-advice-editions-v2.json")) { into("catalogs") }
    from(rootProject.file("../contracts/public-advice-metadata-v1.json")) { into("catalogs") }
    into(assetsDirectory.dir("originals"))
}
abstract class GenesisAuroraAssetsTask : DefaultTask() {
    @get:Input abstract val edition: Property<String>
    @get:OutputDirectory abstract val assetsDirectory: DirectoryProperty
    @TaskAction fun bundle() {
        project.providers.exec {
            workingDir(project.rootProject.file(".."))
            commandLine("node", project.rootProject.file("../scripts/aurora/build-native.mjs").absolutePath,
                "--out", assetsDirectory.get().asFile.absolutePath, "--edition", edition.get())
        }.result.get().assertNormalExitValue()
    }
}
val genesisAuroraAssets = tasks.register<GenesisAuroraAssetsTask>("genesisAuroraAssets") {
    edition.set(genesisEdition)
    assetsDirectory.set(layout.buildDirectory.dir("generated/auroraAssets"))
    // The native web entry points also import shared dictionaries and style sheets transitively.
    inputs.files(rootProject.fileTree("../app") {
        include("**/*.ts", "**/*.tsx", "**/*.js", "**/*.json", "**/*.css", "**/*.html")
    })
    inputs.file(rootProject.file("../scripts/aurora/build-native.mjs"))
    inputs.files(rootProject.fileTree("../contracts") { include("*.json", "e2ee/**/*.json") })
    inputs.file(rootProject.file("../pnpm-lock.yaml"))
}
androidComponents.onVariants { variant ->
    // Sunna's website channel advances independently of its Google Play bundle.
    if (sunnaEdition && variant.buildType == "release") {
        variant.outputs.forEach { output ->
            output.versionCode.set(162)
            output.versionName.set("1.0.1")
        }
    }
    variant.sources.assets?.addGeneratedSourceDirectory(genesisAssets, GenesisAssetsTask::assetsDirectory)
    variant.sources.assets?.addGeneratedSourceDirectory(genesisAuroraAssets, GenesisAuroraAssetsTask::assetsDirectory)
}
ksp { arg("room.schemaLocation", "$projectDir/schemas") }
tasks.withType<JavaCompile>().configureEach { options.encoding = "UTF-8" }

dependencies {
    implementation("com.batoulapps.adhan:adhan:1.2.1")
    val composeBom = platform(libs.compose.bom)

    // RFC 9180 HPKE and RFC 5869 HKDF; no application implementation of either primitive.
    implementation("org.bouncycastle:bcprov-jdk18on:1.87")

    implementation(composeBom)
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.biometric:biometric-compose:1.4.0-rc01")
    implementation("androidx.core:core:1.18.0")
    implementation("androidx.browser:browser:1.10.0")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")
    implementation(libs.room.runtime)
    ksp(libs.room.compiler)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.work.runtime)
    implementation("androidx.datastore:datastore-preferences:1.2.1")
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
    // 1.2.1 carries Kotlin 2.4 metadata; 1.1.1 retains compatibility with AGP's Kotlin 2.2.
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("com.google.android.gms:play-services-auth:21.6.0")
    implementation("com.google.android.play:app-update-ktx:2.1.0")
    implementation("com.android.billingclient:billing:9.1.0")
    implementation("com.google.android.play:integrity:1.6.0")
    implementation("org.jetbrains.kotlin:kotlin-parcelize-runtime:2.2.10")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    // Android 17 removed InputManager.getInstance; current Espresso uses the supported service.
    androidTestImplementation("androidx.test:runner:1.8.0-alpha03")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.8.0-alpha03")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4-accessibility")
}
