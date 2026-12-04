plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.handshake.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.handshake.android"
        minSdk = 26
        // 35 would force edge-to-edge, and the WebView does not report system bar insets to CSS
        targetSdk = 34
        versionCode = 3
        versionName = "0.3.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    // "Quét mã QR" on the connect page: Google's scanner UI from Play services, no camera permission needed
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
}
