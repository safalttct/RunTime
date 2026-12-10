plugins {
    kotlin("jvm") version "2.1.0" apply false
    id("org.jetbrains.intellij.platform") version "2.2.1" apply false
}

allprojects {
    group = "app.myruntime"
    version = "0.1.3"

    repositories {
        mavenCentral()
    }
}
