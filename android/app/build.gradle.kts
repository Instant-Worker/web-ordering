plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

/*
 * The Epson ePOS SDK is proprietary and not in the repository (README.md, "Epson ePOS SDK"). The build
 * stops with instructions when it is missing, unless -Pservana.withoutEpson=true builds an app that
 * reports the epson driver as unavailable.
 */
val epsonJar = file("libs/ePOS2.jar")
val epsonNative = file("src/main/jniLibs/arm64-v8a/libepos2.so")
val withoutEpson = providers.gradleProperty("servana.withoutEpson").map { it.toBoolean() }.getOrElse(false)
val hasEpson = epsonJar.exists() && epsonNative.exists()
if (!hasEpson && !withoutEpson) {
    throw GradleException(
        """
        |Epson ePOS SDK for Android is missing.
        |  Expected: ${epsonJar.relativeTo(rootDir)} and ${epsonNative.relativeTo(rootDir)}
        |  1. Download "Epson ePOS SDK for Android" (Ver.2.30.0a or later) from Epson and accept its licence.
        |  2. Run: android/scripts/install-epson-sdk.sh ~/Downloads/<the downloaded zip>
        |  Or build without Epson support: ./gradlew assembleDebug -Pservana.withoutEpson=true
        """.trimMargin(),
    )
}

/** Sentry DSN for native crashes and driver errors; empty leaves Sentry off (local and CI builds). */
val sentryDsn: String = providers.gradleProperty("servana.sentryDsn").getOrElse("")

/** Where the WebView loads Counter from: Servana's production server unless a build names another. */
val serverUrl: String = providers.gradleProperty("servana.serverUrl").getOrElse("https://servana.jamalullail.id")

android {
    namespace = "id.servana.counter"
    compileSdk = 36

    defaultConfig {
        applicationId = "id.servana.counter"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
        buildConfigField("String", "SENTRY_DSN", "\"$sentryDsn\"")
    }

    // Upload key for Play App Signing. Unset, release builds stay unsigned (local and CI builds).
    val uploadStore = providers.gradleProperty("servana.uploadStoreFile").orNull
    if (uploadStore != null) {
        signingConfigs.create("upload") {
            storeFile = file(uploadStore)
            fun required(name: String) = providers.gradleProperty(name).orNull
                ?: throw GradleException("Set -Pservana.uploadStorePassword, -Pservana.uploadKeyAlias and -Pservana.uploadKeyPassword with -Pservana.uploadStoreFile")
            storePassword = required("servana.uploadStorePassword")
            keyAlias = required("servana.uploadKeyAlias")
            keyPassword = required("servana.uploadKeyPassword")
        }
    }

    buildTypes {
        debug {
            buildConfigField("String", "SERVER_URL", "\"$serverUrl\"")
        }
        release {
            buildConfigField("String", "SERVER_URL", "\"$serverUrl\"")
            isMinifyEnabled = true
            signingConfigs.findByName("upload")?.let { signingConfig = it }
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    sourceSets {
        getByName("main").java.srcDir(if (hasEpson) "src/epson/java" else "src/noEpson/java")
        if (hasEpson) getByName("test").java.srcDir("src/testEpson/java")
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions { unitTests.isReturnDefaultValues = true }
}

kotlin { jvmToolchain(17) }

// A release build without a server URL would open a blank screen on every till.
tasks.matching { it.name.startsWith("assembleRelease") || it.name.startsWith("bundleRelease") }.configureEach {
    doFirst {
        if (serverUrl.isEmpty()) throw GradleException("Set the Counter server for release builds: -Pservana.serverUrl=https://<server>")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.activity:activity-ktx:1.11.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    // Sentry core plus NDK (crashes in native printer SDKs such as libepos2.so). Not io.sentry:sentry-android,
    // which also bundles session replay.
    implementation("io.sentry:sentry-android-core:8.58.0")
    implementation("io.sentry:sentry-android-ndk:8.58.0")
    implementation("com.sunmi:printerx:1.0.20")
    implementation("com.starmicronics:stario10:1.12.1")
    implementation("com.github.iminsoftware:IminPrinterLibrary:V2.0.0.19")
    if (hasEpson) implementation(files(epsonJar))

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
}
