import groovy.json.JsonSlurper

plugins { id("com.android.application") version "8.13.1"; id("org.jetbrains.kotlin.android") version "2.1.20" }

val root = rootDir.parentFile
// -Pas=9.9.9: pretends to be another version, to try the updating.
val program = providers.gradleProperty("as").orNull ?: (JsonSlurper().parse(File(root, "native/tauri.conf.json")) as Map<*, *>)["version"] as String
val page = layout.buildDirectory.dir("page")
// The page is the very same as on Windows and on the site. -Pserver=address builds in the backend of one group of friends.
val makePage by tasks.registering(Exec::class) {
    inputs.dir(File(root, "native/ui")); inputs.dir(File(root, "web")); inputs.file(File(root, "scripts/site.mjs")); inputs.property("server", providers.gradleProperty("server").orElse("none")); outputs.dir(page)
    val testing = gradle.startParameter.taskNames.any { "Debug" in it || "Tried" in it }; inputs.property("testing", testing); if (testing) environment("TESTING", "1")
    workingDir = root; environment("ANDROID", "1"); commandLine("node", "scripts/site.mjs", page.get().dir("page").asFile.path, providers.gradleProperty("server").getOrElse("none"))
}

android {
    namespace = "app.funcord"; compileSdk = 36
    defaultConfig {
        applicationId = "app.funcord"; minSdk = 26; targetSdk = 36; versionName = program
        versionCode = program.split(".").map(String::toInt).let { (a, b, c) -> a * 10000 + b * 100 + c }
        buildConfigField("boolean", "TESTING", "false")
    }
    signingConfigs { create("own") {
        System.getenv("FUNCORD_KEYSTORE")?.let { storeFile = file(it); storePassword = System.getenv("FUNCORD_KEYSTORE_PASSWORD"); keyAlias = "funcord"; keyPassword = storePassword }
    } }
    buildTypes {
        release { isMinifyEnabled = true; isShrinkResources = true; proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "rules.pro"); if (System.getenv("FUNCORD_KEYSTORE") != null) signingConfig = signingConfigs["own"]; ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") } }
        debug { applicationIdSuffix = ".test"; ndk { abiFilters += listOf("arm64-v8a", "x86_64") }; buildConfigField("boolean", "TESTING", "true") }
        // Made small like a release, but open to test/android.cjs
        create("tried") { initWith(getByName("release")); applicationIdSuffix = ".test"; signingConfig = signingConfigs["debug"]; ndk { abiFilters += "x86_64" }; buildConfigField("boolean", "TESTING", "true"); matchingFallbacks += "release" }
    }
    sourceSets["tried"].res.srcDir("src/debug/res")
    sourceSets["main"].assets.srcDir(page)
    buildFeatures { buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    packaging { jniLibs.useLegacyPackaging = true } // a smaller download
    dependenciesInfo { includeInApk = false }
}
tasks.named("preBuild") { dependsOn(makePage) }

dependencies {
    implementation("androidx.core:core-ktx:1.16.0"); implementation("androidx.activity:activity-ktx:1.10.1"); implementation("androidx.webkit:webkit:1.13.0")
    implementation("io.github.webrtc-sdk:android:150.7871.10")
}
