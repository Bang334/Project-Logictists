package com.smarttms.dv5cleanup

import android.content.ComponentName
import android.content.Intent
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class Dv5GpsCleanupModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Dv5GpsCleanup")

    AsyncFunction("stopOrphanedLocationServiceAsync") {
      val context = checkNotNull(appContext.reactContext).applicationContext
      check(context.packageName in setOf(
        "com.smarttms.driver.dv5qa",
        "com.smarttms.driver.releaseqa",
        "com.smarttms.driver.v6qa",
        "com.smarttms.driver"
      )) {
        "GPS cleanup requires a Driver application"
      }
      val component = ComponentName(context.packageName, "expo.modules.location.services.LocationTaskService")
      context.stopService(Intent().setComponent(component))
    }.runOnQueue(Queues.MAIN)
  }
}
